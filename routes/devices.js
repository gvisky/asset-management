/* Devices (Intune + Entra) and the 3-file directory import (Azure users, Intune devices,
   Entra devices). See lib/directory-import.js for how the files are linked. */
const express = require('express');
const router = express.Router();
const { get, all, run, batch, errorText, audit, notify, setMeta, getMeta } = require('../db/database');
const { requireAuth, requireRole, isITAdmin } = require('../middleware/auth');
const { normalizeAssetType } = require('../lib/asset-columns');
const { normCountry } = require('../lib/countries');
const { learnModels, proposeAsset, assetMissing, personMissing } = require('../lib/device-to-asset');
const { countrySql, inScope, scopeList } = require('../lib/scope');
const { resetCountryCache } = require('../lib/country-list');
const { parseCsv, detectKind, buildDirectory } = require('../lib/directory-import');
const { checkDevices, serialKey } = require('../lib/device-check');
const { recheckDevices } = require('../lib/device-recheck');

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const lcKey = (v) => String(v || '').trim().toLowerCase();
// Stable references of a device across imports (device rows are replaced on every import).
const deviceRefs = (d) => [d.intune_id && `intune:${lcKey(d.intune_id)}`, d.entra_object_id && `entra:${lcKey(d.entra_object_id)}`].filter(Boolean);
const refString = (d) => deviceRefs(d).join('|');
// Remember device → asset links (device_links), so they survive future imports.
// pairs: [[assetId, device], …] (device needs intune_id / entra_object_id).
async function rememberLinks(pairs) {
  const rows = [];
  for (const [aid, d] of pairs) for (const ref of deviceRefs(d)) rows.push([ref, aid]);
  const stmts = [];
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    stmts.push({ sql: `INSERT OR REPLACE INTO device_links (ref, asset_id) VALUES ${chunk.map(() => '(?, ?)').join(', ')}`, args: chunk.flat() });
  }
  await batch(stmts, 50);
}
router.use(requireAuth);
// Same audience as the Asset Inventory (HR-only members have no access).
router.use((req, res, next) => {
  if (req.user && req.user.asset_access === 0) return res.status(403).json({ error: 'No access to Devices' });
  next();
});

const STALE_DAYS = 90;
// Uploads / undo that replace data of every country: global IT admins only.
const globalITAdmin = (req) => isITAdmin(req.user) && !scopeList(req);
// A country-scoped user may only act on devices / assets of their own countries.
const outOfScope = (req, ...countries) => !!scopeList(req) && countries.some(c => !c || !inScope(req, c));
const notYours = (res) => res.status(403).json({ error: 'Not in your region' });
// Bulk data features (Import exports, Upload Azure users CSV, Add all, Fill assets from Intune) are
// OFF unless Render sets IMPORTS_ENABLED=1 — turned off after the first import mixed up data.
const IMPORTS_ENABLED = process.env.IMPORTS_ENABLED === '1';
const importsOff = (res) => res.status(403).json({ error: 'Imports are turned off for now (IMPORTS_ENABLED is not set).' });
const DEVICE_COLS = ['name', 'country', 'user_upn', 'user_name', 'os', 'os_version', 'model', 'manufacturer',
  'serial_no', 'managed_by', 'ownership', 'category', 'join_type', 'is_managed', 'is_compliant', 'account_enabled',
  'last_sign_in', 'intune_id', 'entra_device_id', 'entra_object_id', 'in_intune', 'in_entra'];

// Compliance as shown in the list: Intune's status when the device is in Intune (Compliant /
// Noncompliant / InGracePeriod), else Entra's isCompliant. 1 = compliant, 0 = not, NULL = unknown.
// (Entra often still says "not compliant" for devices Intune reports as compliant.)
const COMPLIANT_SQL = `(CASE WHEN COALESCE(d.compliance, '') <> '' THEN
    CASE LOWER(d.compliance) WHEN 'compliant' THEN 1 WHEN 'noncompliant' THEN 0 WHEN 'ingraceperiod' THEN 0 ELSE NULL END
  ELSE d.is_compliant END)`;

// Shared WHERE for list/stats/export: scope + filters from the query string.
function deviceWhere(req) {
  const q = req.query;
  const cond = [], params = [];
  const cs = countrySql(req, 'd.country', q.country === '__none' ? '' : q.country);
  if (q.country === '__none') { if (scopeList(req)) cond.push('1 = 0'); else cond.push("d.country = ''"); }
  else if (cs.clause) { cond.push(cs.clause); params.push(...cs.params); }
  if (q.search) {
    const like = `%${q.search}%`;
    cond.push('(d.name LIKE ? OR d.user_upn LIKE ? OR d.user_name LIKE ? OR d.serial_no LIKE ? OR d.model LIKE ?)');
    params.push(like, like, like, like, like);
  }
  if (q.os)        { cond.push('d.os = ?'); params.push(q.os); }
  if (q.source === 'intune') cond.push('d.in_intune = 1');
  if (q.source === 'entra')  cond.push('d.in_intune = 0');
  if (q.compliant === '1') cond.push(`${COMPLIANT_SQL} = 1`);
  if (q.compliant === '0') cond.push(`${COMPLIANT_SQL} = 0`);
  if (q.enabled === '0')   cond.push('d.account_enabled = 0');
  if (q.user === 'none')   cond.push("d.user_upn = ''");
  if (q.user === 'notin')  cond.push("d.user_upn <> '' AND d.person_id IS NULL");   // owner not in User Inventory
  if (q.ownership)         { cond.push('d.ownership = ?'); params.push(q.ownership); }
  if (q.asset === 'linked')   cond.push('d.asset_id IS NOT NULL');
  if (q.asset === 'unlinked') cond.push('d.asset_id IS NULL');
  if (q.stale === '1') cond.push(`(d.last_sign_in = '' OR julianday(d.last_sign_in) < julianday('now', '-${STALE_DAYS} days'))`);
  if (q.person_id) { cond.push('d.person_id = ?'); params.push(Number(q.person_id)); }
  // Device Check: devices with differences from Asset Inventory still to check.
  if (q.view === 'check') cond.push("d.issues <> ''");
  if (q.issue) { cond.push("d.issues LIKE ?"); params.push(`%"code":"${String(q.issue).replace(/[^a-z_]/g, '')}"%`); }
  // Default view: only devices still to add — not in Asset Inventory, or their user not in User Inventory.
  if (q.view === 'pending') cond.push("(d.asset_id IS NULL OR (d.user_upn <> '' AND d.person_id IS NULL))");
  if (q.fresh === '1') cond.push("d.first_seen_at > COALESCE((SELECT value FROM app_meta WHERE key = 'baseline_devices'), '')");
  return { where: cond.length ? 'WHERE ' + cond.join(' AND ') : '', params };
}

// Everything that needs a check, whatever the list filters say (only the user's country scope applies):
// devices per difference type and per country — for the summary chart on the Devices page.
async function checkSummary(req) {
  const cs = countrySql(req, 'd.country', '');
  const rows = await all(`SELECT d.country, d.issues FROM devices d WHERE d.issues <> ''${cs.clause ? ' AND ' + cs.clause : ''}`, cs.params);
  const byCode = {}, byCountry = {};
  for (const r of rows) {
    let list = [];
    try { list = JSON.parse(r.issues); } catch { list = []; }
    if (!list.length) continue;
    for (const code of new Set(list.map(i => i.code))) byCode[code] = (byCode[code] || 0) + 1;
    const c = r.country || 'Unknown';
    byCountry[c] = (byCountry[c] || 0) + 1;
  }
  return { devices: rows.length, byCode, byCountry };
}

// ── GET /api/devices — list ───────────────────────────────────────────────────
router.get('/', wrap(async (req, res) => {
  await recheckDevices();            // differences follow Asset Inventory changes made after the upload
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 50));
  const { where, params } = deviceWhere(req);
  const total = Number((await get(`SELECT COUNT(*) AS c FROM devices d ${where}`, params)).c);
  const data = await all(
    `SELECT d.*, a.asset_code AS asset_code, a.asset_s4 AS asset_s4, a.computer_no AS asset_computer_no
       FROM devices d LEFT JOIN assets a ON a.id = d.asset_id AND a.deleted_at IS NULL
       ${where} ORDER BY CASE WHEN d.name GLOB '[A-Za-z0-9]*' THEN 0 ELSE 1 END, d.name COLLATE NOCASE LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit]);
  res.json({ total, page, limit, data, baseline: await getMeta('baseline_devices') });
}));

// ── GET /api/devices/stats — tiles + filter options (same filters as the list) ─
router.get('/stats', wrap(async (req, res) => {
  await recheckDevices();
  const { where, params } = deviceWhere(req);
  const and = where ? where + ' AND' : 'WHERE';
  const one = async (extra) => Number((await get(`SELECT COUNT(*) AS c FROM devices d ${and} ${extra}`, params)).c);
  const total = Number((await get(`SELECT COUNT(*) AS c FROM devices d ${where}`, params)).c);
  const byOs = await all(`SELECT d.os AS v, COUNT(*) AS c FROM devices d ${where} GROUP BY d.os ORDER BY c DESC`, params);
  const byCountry = await all(`SELECT d.country AS v, COUNT(*) AS c FROM devices d ${where} GROUP BY d.country ORDER BY c DESC`, params);
  res.json({
    total,
    intune: await one('d.in_intune = 1'),
    compliant: await one(`${COMPLIANT_SQL} = 1`),
    notCompliant: await one(`${COMPLIANT_SQL} = 0`),
    disabled: await one('d.account_enabled = 0'),
    noUser: await one("d.user_upn = ''"),
    linkedAsset: await one('d.asset_id IS NOT NULL'),
    corpNotInAssets: await one("d.ownership = 'Corporate' AND d.asset_id IS NULL"),
    // For "Add all": devices of a known country not yet in Asset Inventory (all / company only).
    addableAll: await one("d.asset_id IS NULL AND d.country <> '' AND (d.intune_id <> '' OR d.entra_object_id <> '')"),
    addableCorporate: await one("d.asset_id IS NULL AND d.country <> '' AND (d.intune_id <> '' OR d.entra_object_id <> '') AND d.ownership <> 'Personal'"),
    freshDevices: await one("d.first_seen_at > COALESCE((SELECT value FROM app_meta WHERE key = 'baseline_devices'), '')"),
    ownersNotInPeople: Number((await get(`SELECT COUNT(DISTINCT LOWER(d.user_upn)) AS c FROM devices d ${and} d.user_upn <> '' AND d.person_id IS NULL`, params)).c),
    stale: await one(`(d.last_sign_in = '' OR julianday(d.last_sign_in) < julianday('now', '-${STALE_DAYS} days'))`),
    staleDays: STALE_DAYS,
    byOs: byOs.map(r => ({ os: r.v || '', count: Number(r.c) })),
    byCountry: byCountry.map(r => ({ country: r.v || '', count: Number(r.c) })),
    lastImport: await getMeta('directory_last_import'),
    needsCheck: await one("d.issues <> ''"),
    checkSummary: await checkSummary(req),
    deviceCheckLast: await getMeta('device_check_last'),
    canCheck: globalITAdmin(req),
    canImport: IMPORTS_ENABLED && isITAdmin(req.user),
    importsEnabled: IMPORTS_ENABLED,
    // The one-off "Undo Microsoft import" (Oct 2026) is done; it would now also remove assets added from
    // devices, so it is only available when Render sets UNDO_IMPORT_ENABLED=1.
    canUndo: process.env.UNDO_IMPORT_ENABLED === '1' && isITAdmin(req.user),
  });
}));

// ── POST /api/devices/import — IT admin uploads 1–3 export CSVs ───────────────
// Body: { files: [csvText, …] } (any order — each file is recognised by its headers).
router.post('/import', wrap(async (req, res) => {
  if (!IMPORTS_ENABLED) return importsOff(res);
  if (!globalITAdmin(req)) return res.status(403).json({ error: 'Only a global IT admin can import (the files cover every country)' });
  const texts = (req.body && Array.isArray(req.body.files)) ? req.body.files : [];
  if (!texts.length) return res.status(400).json({ error: 'No files received' });

  const parsed = {};
  for (const t of texts) {
    let rows;
    try { rows = parseCsv(t); } catch (e) { return res.status(400).json({ error: 'Could not read one of the CSV files' }); }
    const kind = detectKind(rows);
    if (!kind) return res.status(400).json({ error: 'Unrecognised file — upload the Azure users, Intune devices or Entra devices export' });
    parsed[kind] = rows;
  }
  try {
    res.json(await applyDirectoryImport(parsed, req.user));
  } catch (e) {
    // Show the real reason to the IT admin (e.g. a database limit) instead of "Server error".
    console.error('[import]', e);
    res.status(500).json({ error: `Import failed${e.stage ? ` while ${e.stage}` : ''}: ${errorText(e)}` });
  }
}));

// Shared by POST /api/devices/import and the User Inventory "Upload Azure CSV" button.
// Multi-row INSERT statements (50 rows each) — far fewer round trips to Turso.
function multiInsert(table, cols, rows, per = 50) {
  const stmts = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    stmts.push({
      sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES ${chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}`,
      args: chunk.flat(),
    });
  }
  return stmts;
}
// UPDATE … WHERE id IN (…) in chunks.
function updateIds(sqlPrefix, prefixArgs, ids, per = 500) {
  const stmts = [];
  for (let i = 0; i < ids.length; i += per) {
    const chunk = ids.slice(i, i + per);
    stmts.push({ sql: `${sqlPrefix} WHERE id IN (${chunk.map(() => '?').join(', ')})`, args: [...prefixArgs, ...chunk] });
  }
  return stmts;
}

async function applyDirectoryImport(parsed, user) {
  let stage = 'starting';
  try {
    // Let the event loop catch up after parsing the CSVs (see db/database.js: dropped connections).
    await new Promise(r => setTimeout(r, 50));
    stage = 'reading User Inventory';
    const known = new Map((await all('SELECT email, country FROM personnel')).map(r => [String(r.email).toLowerCase(), r.country]));
    const { people, devices, stats } = buildDirectory(parsed, known);
    await new Promise(r => setTimeout(r, 50));
    const now = (await get("SELECT datetime('now') AS n")).n;
    const out = { files: Object.keys(parsed), ...stats, added: 0, updated: 0, preserved: 0 };
  
    // ── People → User Inventory (upsert by email; HR/IT-edited rows keep their edits) ──
    // Only rows whose details changed are rewritten; the rest just get "seen in this export".
    stage = 'updating User Inventory';
    if (parsed.azure) {
      const existing = new Map((await all(
        'SELECT id, email, touched, display_name, company_name, position, country, entra_id, employee_id, ad_department FROM personnel'))
        .map(r => [String(r.email).toLowerCase(), r]));
      const same = (a, b) => String(a || '') === String(b || '');
      const seen = new Set();
      const stmts = [], seenIds = [], inserts = [];
      for (const p of people) {
        const key = p.email.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const found = existing.get(key);
        if (found && found.touched) {
          // Edited by HR/IT: only refresh the Azure reference fields, fill blanks.
          const blanks = (!found.display_name && p.display_name) || (!found.company_name && p.company_name) || (!found.position && p.position);
          if (blanks || !same(found.entra_id, p.entra_id) || !same(found.employee_id, p.employee_id) || !same(found.ad_department, p.ad_department)) {
            stmts.push({ sql: `UPDATE personnel SET entra_id = ?, employee_id = ?, ad_department = ?,
                  display_name = CASE WHEN display_name = '' THEN ? ELSE display_name END,
                  company_name = CASE WHEN company_name = '' THEN ? ELSE company_name END,
                  position     = CASE WHEN position = '' THEN ? ELSE position END
                WHERE id = ?`,
              args: [p.entra_id, p.employee_id, p.ad_department, p.display_name, p.company_name, p.position, found.id] });
          }
          seenIds.push(found.id);
          out.preserved++;
        } else if (found) {
          const changed = !same(found.display_name, p.display_name) || !same(found.company_name, p.company_name)
            || !same(found.position, p.position) || !same(found.country, p.country) || !same(found.entra_id, p.entra_id)
            || !same(found.employee_id, p.employee_id) || !same(found.ad_department, p.ad_department);
          if (changed) {
            stmts.push({ sql: `UPDATE personnel SET display_name = ?, company_name = ?, position = ?, country = ?,
                  entra_id = ?, employee_id = ?, ad_department = ?, updated_at = datetime('now') WHERE id = ?`,
              args: [p.display_name, p.company_name, p.position, p.country, p.entra_id, p.employee_id, p.ad_department, found.id] });
            out.updated++;
          } else out.unchanged = (out.unchanged || 0) + 1;
          seenIds.push(found.id);
        } else {
          inserts.push([p.country, p.display_name, p.email, '', 'Active', p.company_name, p.position, '', p.entra_id, p.employee_id, p.ad_department, now]);
          out.added++;
        }
      }
      await batch([
        ...stmts,
        ...updateIds('UPDATE personnel SET azure_seen_at = ?', [now], seenIds),
        // One statement per new person, skipped if the email already exists — safe to retry.
        ...inserts.map(v => ({
          sql: `INSERT INTO personnel (country, display_name, email, user_type, status, company_name, position,
                  leaving_date, entra_id, employee_id, ad_department, azure_seen_at)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                 WHERE NOT EXISTS (SELECT 1 FROM personnel WHERE email = ?)`,   // exact match → uses idx_personnel_email
          args: [...v, v[2]] })),
      ], 100);
      out.notInExport = Number((await get(
        'SELECT COUNT(*) AS c FROM personnel WHERE azure_seen_at IS NULL OR azure_seen_at < ?', [now])).c);
      await setMeta('personnel_last_import', now);
    }
  
    // Lookups for the links: device → person (email), device → asset (Computer No, else serial).
    stage = 'linking people and assets';
    const personByEmail = new Map((await all('SELECT id, email FROM personnel')).map(r => [String(r.email).toLowerCase(), r.id]));
    const assetRows = await all("SELECT id, computer_no, serial_no, device_ref FROM assets WHERE deleted_at IS NULL");
    const assetByName = new Map(), assetBySerial = new Map(), assetByRef = new Map();
    const liveIds = new Set(assetRows.map(a => a.id));
    for (const l of await all('SELECT ref, asset_id FROM device_links')) if (liveIds.has(l.asset_id)) assetByRef.set(l.ref, l.asset_id);
    for (const a of assetRows) {
      String(a.device_ref || '').split('|').filter(Boolean).forEach(r => assetByRef.set(r, a.id));
      if (a.computer_no && !assetByName.has(lcKey(a.computer_no))) assetByName.set(lcKey(a.computer_no), a.id);
      if (a.serial_no && !assetBySerial.has(lcKey(a.serial_no))) assetBySerial.set(lcKey(a.serial_no), a.id);
    }
    const personOf = (upn) => (upn ? personByEmail.get(lcKey(upn)) || null : null);
    // Asset of a device: the asset created from it (device_ref), else same Computer No, else same serial.
    const assetOf = (d) => deviceRefs(d).map(r => assetByRef.get(r)).find(Boolean)
      || (d.name && assetByName.get(lcKey(d.name))) || (d.serial_no && assetBySerial.get(lcKey(d.serial_no))) || null;
  
    if (parsed.intune || parsed.entra) {
      // ── Devices (replaced by the new snapshot, links set on insert) ───────────────
      const defaults = (c) => (['is_managed', 'is_compliant', 'account_enabled'].includes(c) ? null : (c.startsWith('in_') ? 0 : ''));
      // Keep each device's first-seen date from earlier imports (new devices: now).
      const firstSeen = new Map();
      for (const r of await all('SELECT ref, first_seen_at FROM device_seen')) firstSeen.set(r.ref, r.first_seen_at);
      for (const o of await all('SELECT intune_id, entra_object_id, name, first_seen_at FROM devices')) {
        const keys = deviceRefs(o); if (!keys.length && o.name) keys.push(`name:${lcKey(o.name)}`);
        keys.forEach(k => { if (o.first_seen_at && !firstSeen.has(k)) firstSeen.set(k, o.first_seen_at); });
      }
      const seenOf = (d) => { const keys = deviceRefs(d); if (!keys.length && d.name) keys.push(`name:${lcKey(d.name)}`);
        return keys.map(k => firstSeen.get(k)).find(Boolean) || now; };
      const cols = [...DEVICE_COLS, 'person_id', 'asset_id', 'imported_at', 'first_seen_at'];
      const rows = devices.map(d => [...DEVICE_COLS.map(c => (d[c] === undefined ? defaults(c) : d[c])), personOf(d.user_upn), assetOf(d), now, seenOf(d)]);
      out.newDevices = rows.filter(r => r[r.length - 1] === now).length;
      // Remember first-seen dates permanently (a device missing from one import keeps its date).
      const seenRows = [];
      devices.forEach((d, i) => {
        const keys = deviceRefs(d); if (!keys.length && d.name) keys.push(`name:${lcKey(d.name)}`);
        keys.forEach(k => { if (!firstSeen.has(k)) seenRows.push([k, rows[i][rows[i].length - 1]]); });
      });
      const seenStmts = [];
      for (let i = 0; i < seenRows.length; i += 100) {
        const ch = seenRows.slice(i, i + 100);
        seenStmts.push({ sql: `INSERT OR IGNORE INTO device_seen (ref, first_seen_at) VALUES ${ch.map(() => '(?, ?)').join(', ')}`, args: ch.flat() });
      }
      await batch(seenStmts, 50);
      // Remember every device ⇄ asset link found (by Computer No / serial too) for the next imports.
      const assetCol = cols.indexOf('asset_id');
      await rememberLinks(devices.map((d, i) => [rows[i][assetCol], d]).filter(([aid, d]) => aid && deviceRefs(d).length));
      // DELETE + inserts in one transaction per request chunk; 50 statements ≈ 2,000 rows per request.
    stage = 'saving devices';
      // Insert the new snapshot first, then drop the old one — if any request fails, the
      // previous devices are kept (and the half-written new rows removed).
      try {
        await batch(multiInsert('devices', cols, rows, 25), 50);
      } catch (e) {
        await run('DELETE FROM devices WHERE imported_at = ?', [now]).catch(() => {});
        throw e;
      }
    stage = 'removing the old device list';
      // A retried request may have been applied twice — keep one row per device of this snapshot.
      await run(`DELETE FROM devices WHERE imported_at = ? AND id NOT IN (
          SELECT MIN(id) FROM devices WHERE imported_at = ?
          GROUP BY COALESCE(NULLIF(intune_id, ''), ''), COALESCE(NULLIF(entra_object_id, ''), ''), name)`, [now, now]);
      await run('DELETE FROM devices WHERE imported_at IS NULL OR imported_at <> ?', [now]);
      await setMeta('directory_last_import', now);
    } else {
      // People only: re-link existing devices to (new) people / assets where it changed.
      const devRows = await all('SELECT id, name, serial_no, user_upn, person_id, asset_id FROM devices');
      await batch(devRows
        .map(d => ({ d, pid: personOf(d.user_upn), aid: assetOf(d) }))
        .filter(x => x.pid !== x.d.person_id || x.aid !== x.d.asset_id)
        .map(x => ({ sql: 'UPDATE devices SET person_id = ?, asset_id = ? WHERE id = ?', args: [x.pid, x.aid, x.d.id] })), 800);
    }
    stage = 'counting links';
    out.linkedPeople = Number((await get('SELECT COUNT(*) AS c FROM devices WHERE person_id IS NOT NULL')).c);
    out.linkedAssets = Number((await get('SELECT COUNT(*) AS c FROM devices WHERE asset_id IS NOT NULL')).c);
    out.last_import = now;
    resetCountryCache();
  
    stage = 'writing the audit log';
    const msg = `${user.full_name} imported the Microsoft exports (${out.files.join(', ')}): `
      + (parsed.azure ? `people +${out.added} new, ${out.updated} refreshed, ${out.preserved} kept (edited); ` : '')
      + ((parsed.intune || parsed.entra) ? `${out.devices} devices, ${out.linkedAssets} linked to assets.` : '');
    await audit(user, 'IMPORT', null, msg);
    await notify({ audience: 'IT', scope: 'system', message: msg });
    return out;
  } catch (e) {
    e.stage = stage;
    throw e;
  }
}

// ── GET /api/devices/asset-fill — what Intune can fill on linked assets ───────
// Only EMPTY asset fields are filled: Serial, AD Name, User Name, Computer No.
// ?apply=1 (IT admin) writes them and logs each change in History Usage.
router.get('/asset-fill', wrap(async (req, res) => fillAssets(req, res, false)));
router.post('/asset-fill', wrap(async (req, res) => {
  if (!IMPORTS_ENABLED) return importsOff(res);
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can fill assets from Intune' });
  return fillAssets(req, res, true);
}));

async function fillAssets(req, res, apply) {
  const cs = countrySql(req, 'a.country');
  const rows = await all(
    `SELECT a.id, a.country, a.asset_code, a.brand_model, a.computer_no, a.serial_no, a.ad_name, a.user_name, a.history_usage,
            d.name AS d_name, d.serial_no AS d_serial, d.user_upn AS d_upn, d.user_name AS d_user
       FROM devices d JOIN assets a ON a.id = d.asset_id AND a.deleted_at IS NULL
      ${cs.clause ? 'WHERE ' + cs.clause : ''} ORDER BY a.id`, cs.params);
  const empty = (v) => !String(v || '').trim();
  const changes = [];
  const done = new Set();
  for (const r of rows) {
    if (done.has(r.id)) continue;
    const set = {};
    if (empty(r.serial_no) && r.d_serial) set.serial_no = r.d_serial;
    if (empty(r.computer_no) && r.d_name) set.computer_no = r.d_name;
    const upnLocal = String(r.d_upn || '').split('@')[0];
    if (empty(r.ad_name) && upnLocal) set.ad_name = upnLocal;
    if (empty(r.user_name) && r.d_user) set.user_name = r.d_user;
    if (!Object.keys(set).length) continue;
    done.add(r.id);
    changes.push({ id: r.id, country: r.country, label: r.asset_code || r.brand_model || `#${r.id}`, device: r.d_name, set, history: r.history_usage });
  }
  if (apply) {
    const ts = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const LABEL = { serial_no: 'Serial', computer_no: 'Computer No', ad_name: 'AD Name', user_name: 'User' };
    await batch(changes.map(c => {
      const keys = Object.keys(c.set);
      const line = `${ts} UTC: filled from Intune (${c.device}) — ${keys.map(k => `${LABEL[k]}: "${c.set[k]}"`).join('; ')} by ${req.user.username}`;
      return { sql: `UPDATE assets SET ${keys.map(k => `${k} = CASE WHEN ${k} IS NULL OR ${k} = '' THEN ? ELSE ${k} END`).join(', ')},
                     history_usage = ?, sap_confirmed = 0 WHERE id = ?`,
               args: [...keys.map(k => c.set[k]), c.history ? `${c.history}\n${line}` : line, c.id] };
    }));
    await audit(req.user, 'IMPORT', null, `Filled ${changes.length} assets from Intune / Entra`);
  }
  const count = (k) => changes.filter(c => c.set[k]).length;
  res.json({ applied: apply, assets: changes.length,
    fields: { serial_no: count('serial_no'), computer_no: count('computer_no'), ad_name: count('ad_name'), user_name: count('user_name') },
    sample: changes.slice(0, 50).map(({ history, ...c }) => c) });
}


// ── Add devices to Asset Inventory / their users to User Inventory ────────────
const MAX_ADD = 300;
const idList = (v) => [...new Set(String(v || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, MAX_ADD);

async function loadDevicesInScope(req, ids) {
  if (!ids.length) return [];
  const rows = await all(`SELECT * FROM devices WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
  return rows.filter(d => (scopeList(req) ? d.country && inScope(req, d.country) : true));
}

// GET /api/devices/proposals?ids=1,2,3 — what each device would become as an asset
// (+ what would still be missing). Devices already in Asset Inventory are reported, not proposed.
router.get('/proposals', wrap(async (req, res) => {
  const devices = await loadDevicesInScope(req, idList(req.query.ids));
  const learned = learnModels(await all(
    `SELECT d.manufacturer, d.model, a.brand_model, a.asset_type FROM devices d
       JOIN assets a ON a.id = d.asset_id AND a.deleted_at IS NULL WHERE d.model <> ''`));
  const assets = await all("SELECT id, computer_no, serial_no, asset_code, asset_s4 FROM assets WHERE deleted_at IS NULL");
  const byName = new Map(), bySerial = new Map();
  for (const a of assets) {
    if (a.computer_no) byName.set(lcKey(a.computer_no), a);
    if (a.serial_no) bySerial.set(lcKey(a.serial_no), a);
  }
  const proposals = [], existing = [];
  for (const d of devices) {
    const hit = d.asset_id ? { id: d.asset_id } : (byName.get(lcKey(d.name)) || (d.serial_no && bySerial.get(lcKey(d.serial_no))));
    if (hit) { existing.push({ device_id: d.id, name: d.name, asset_id: hit.id }); continue; }
    const p = proposeAsset(d, learned);
    proposals.push({ ...p, missing: assetMissing(p) });
  }
  res.json({ proposals, existing });
}));

// POST /api/devices/to-assets — { items: [{ device_id, asset_type, brand_model, … }] }
// Creates the assets (same rules as Add Asset: country scope, Office/Factory only in
// Vietnam, History Usage line) and links each device to its new asset.
router.post('/to-assets', requireRole('admin', 'editor'), wrap(async (req, res) => {
  const items = (req.body && Array.isArray(req.body.items) ? req.body.items : []).slice(0, MAX_ADD);
  const devices = new Map((await loadDevicesInScope(req, items.map(i => Number(i.device_id)))).map(d => [d.id, d]));
  const ts = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const created = [], skipped = [];
  for (const it of items) {
    const d = devices.get(Number(it.device_id));
    if (!d) { skipped.push({ device_id: it.device_id, reason: 'Device not found or outside your countries' }); continue; }
    if (d.asset_id) { skipped.push({ device_id: d.id, reason: 'Already in Asset Inventory' }); continue; }
    const str = (k) => String(it[k] == null ? '' : it[k]).trim();
    const country = normCountry(str('country')) || d.country;
    if (!country) { skipped.push({ device_id: d.id, reason: 'Pick a country' }); continue; }
    if (!inScope(req, country)) { skipped.push({ device_id: d.id, reason: 'Country outside your scope' }); continue; }
    const computerNo = str('computer_no'), serial = str('serial_no');
    // Don't create a duplicate of an asset that already has this Computer No / Serial.
    const dup = await get(`SELECT id FROM assets WHERE deleted_at IS NULL AND (
        (? <> '' AND LOWER(computer_no) = LOWER(?)) OR (? <> '' AND LOWER(serial_no) = LOWER(?))) LIMIT 1`,
      [computerNo, computerNo, serial, serial]);
    if (dup) {
      await run('UPDATE devices SET asset_id = ? WHERE id = ?', [dup.id, d.id]);
      await rememberLinks([[dup.id, d]]);
      skipped.push({ device_id: d.id, reason: `Already in Asset Inventory (#${dup.id}) — linked`, asset_id: dup.id });
      continue;
    }
    const location = country === 'Vietnam' && ['Office', 'Factory'].includes(str('location')) ? str('location') : '';
    const status = ['Active', 'Broken', 'Stock'].includes(str('status')) ? str('status') : 'Active';
    const hist = `${ts} UTC: created from Intune / Entra device "${d.name}" by ${req.user.username}`;
    const r = await run(`INSERT INTO assets (location, country, department, computer_no, brand_model, serial_no,
        asset_code, asset_s4, user_name, ad_name, status, history_usage, sap_confirmed, asset_type, device_ref)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [location, country, str('department'), computerNo, str('brand_model'), serial, str('asset_code'), str('asset_s4'),
       str('user_name'), str('ad_name'), status, hist, normalizeAssetType(str('asset_type')), refString(d)]);
    const id = r.lastInsertRowid;
    await run('UPDATE devices SET asset_id = ? WHERE id = ?', [id, d.id]);
    await rememberLinks([[id, d]]);
    created.push({ device_id: d.id, asset_id: id, name: d.name, country });
  }
  if (created.length) {
    const byCountry = created.reduce((m, c) => { m[c.country] = (m[c.country] || 0) + 1; return m; }, {});
    const msg = `${req.user.full_name} added ${created.length} device(s) from Intune / Entra to Asset Inventory (${Object.entries(byCountry).map(([c, n]) => `${c} ${n}`).join(', ')}).`;
    await audit(req.user, 'CREATE', null, msg);
    await notify({ audience: 'IT', scope: 'asset', message: msg });
  }
  res.json({ created, skipped });
}));

// POST /api/devices/to-assets-all — add EVERY device of a known country that isn't in Asset Inventory
// yet (within the current filters), in chunks: { ...filters, limit, include_personal }.
// The page calls it repeatedly until `remaining` is 0. Values come from the proposals (learned
// Brand / Model, guessed Asset Type); Asset code, S/4, Location, Department stay to fill (Needs Attention).
router.post('/to-assets-all', requireRole('admin', 'editor'), wrap(async (req, res) => {
  if (!IMPORTS_ENABLED) return importsOff(res);
  const b = req.body || {};
  req.query = { ...b };                                   // reuse the list filters
  const limit = Math.min(1000, Math.max(1, Number(b.limit) || 500));
  const { where, params } = deviceWhere(req);
  const and = where ? where + ' AND' : 'WHERE';
  const personalCond = b.include_personal ? '' : " AND d.ownership <> 'Personal'";
  // Only devices with an Intune / Entra id (so the new asset can be linked back reliably).
  const pick = `${and} d.asset_id IS NULL AND d.country <> '' AND (d.intune_id <> '' OR d.entra_object_id <> '')${personalCond}`;
  const devices = (await all(`SELECT d.* FROM devices d ${pick} ORDER BY d.id LIMIT ?`, [...params, limit]))
    .filter(d => inScope(req, d.country));

  const learned = learnModels(await all(
    `SELECT d.manufacturer, d.model, a.brand_model, a.asset_type FROM devices d
       JOIN assets a ON a.id = d.asset_id AND a.deleted_at IS NULL WHERE d.model <> ''`));
  const assets = await all("SELECT id, computer_no, serial_no, device_ref FROM assets WHERE deleted_at IS NULL");
  const byName = new Map(), bySerial = new Map(), byRef = new Map();
  const live = new Set(assets.map(a => a.id));
  for (const l of await all('SELECT ref, asset_id FROM device_links')) if (live.has(l.asset_id)) byRef.set(l.ref, l.asset_id);
  for (const a of assets) {
    if (a.computer_no) byName.set(lcKey(a.computer_no), a.id);
    if (a.serial_no) bySerial.set(lcKey(a.serial_no), a.id);
    String(a.device_ref || '').split('|').filter(Boolean).forEach(r => byRef.set(r, a.id));
  }
  const ts = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const links = [], inserts = [], dupOf = [];
  const firstBySerial = new Map(), firstByName = new Map();
  const isPcName = (n) => /^[A-Z]{2,}[A-Z0-9-]*\d{3,}$/i.test(n || '');   // e.g. VNHCMC0273 — unique per machine
  for (const d of devices) {
    // Already an asset? → just link.
    const existing = deviceRefs(d).map(r => byRef.get(r)).find(Boolean)
      || (d.name && byName.get(lcKey(d.name))) || (d.serial_no && bySerial.get(lcKey(d.serial_no)));
    if (existing) { links.push([existing, d.id]); continue; }
    // Same machine twice in this run (same serial / PC name)? → link it to the first one's new asset.
    const first = (d.serial_no && firstBySerial.get(lcKey(d.serial_no))) || (isPcName(d.name) && firstByName.get(lcKey(d.name)));
    if (first) { dupOf.push([d, first]); continue; }
    if (d.serial_no) firstBySerial.set(lcKey(d.serial_no), d);
    if (isPcName(d.name)) firstByName.set(lcKey(d.name), d);
    inserts.push({ d, p: proposeAsset(d, learned) });
  }
  // Insert (one row per statement, idempotent on device_ref) then link the devices.
  await batch(inserts.map(({ d, p }) => ({
    sql: `INSERT INTO assets (location, country, department, computer_no, brand_model, serial_no, asset_code, asset_s4,
            user_name, ad_name, status, history_usage, sap_confirmed, asset_type, device_ref)
          SELECT '', ?, '', ?, ?, ?, '', '', ?, ?, 'Active', ?, 0, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM assets WHERE device_ref = ? AND device_ref <> '')`,
    args: [p.country, p.computer_no, p.brand_model, p.serial_no, p.user_name, p.ad_name,
      `${ts} UTC: created from Intune / Entra device "${d.name}" (Add all) by ${req.user.username}`,
      normalizeAssetType(p.asset_type), refString(d), refString(d)],
  })), 200);
  const refs = inserts.map(x => refString(x.d)).filter(Boolean);
  const idByRef = new Map();
  for (let i = 0; i < refs.length; i += 400) {
    const chunk = refs.slice(i, i + 400);
    (await all(`SELECT id, device_ref FROM assets WHERE device_ref IN (${chunk.map(() => '?').join(', ')})`, chunk))
      .forEach(r => idByRef.set(r.device_ref, r.id));
  }
  inserts.forEach(x => { const id = idByRef.get(refString(x.d)); if (id) links.push([id, x.d.id]); });
  dupOf.forEach(([d, first]) => { const id = idByRef.get(refString(first)); if (id) links.push([id, d.id]); });
  await batch(links.map(([aid, did]) => ({ sql: 'UPDATE devices SET asset_id = ? WHERE id = ?', args: [aid, did] })), 400);
  const devById = new Map(devices.map(d => [d.id, d]));
  await rememberLinks(links.map(([aid, did]) => [aid, devById.get(did)]).filter(([, d]) => d));

  const remaining = Number((await get(`SELECT COUNT(*) AS c FROM devices d ${pick}`, params)).c);
  const created = inserts.filter(x => idByRef.get(refString(x.d))).length;
  if (created) await audit(req.user, 'CREATE', null, `Added ${created} devices from Intune / Entra to Asset Inventory (Add all)`);
  // The first complete "Add all" is the asset baseline: those assets are not shown as "New".
  if (remaining === 0) await run("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('baseline_assets', datetime('now'))");
  res.json({ created, linked: links.length - created, processed: devices.length, remaining });
}));

// ── Undo the Microsoft import (IT admin) ──────────────────────────────────────
// GET  /api/devices/undo-import → what would be removed (preview)
// POST /api/devices/undo-import → remove it
// Removes what the Intune / Entra / Azure imports added since the feature went live:
//   • assets created from devices (Add / Add all) that nobody has edited since
//   • people added by the import that HR / IT never edited (touched = 0)
//   • the values "Fill assets from Intune" put into empty asset fields (if still unchanged)
//   • the Devices list, its remembered links / first-seen dates, and the Azure reference columns
// Assets or people someone edited by hand are kept and listed.
const UNDO_SINCE = '2026-10-30 03:20:00';   // UTC — the import feature went live after this
const FILL_LABEL = { Serial: 'serial_no', 'Computer No': 'computer_no', 'AD Name': 'ad_name', User: 'user_name' };

async function undoPlan() {
  const used = new Set([
    ...(await all("SELECT asset_id AS id FROM maintenance_log WHERE asset_type = 'asset'")).map(r => Number(r.id)),
    ...(await all("SELECT assignee_ref AS id FROM license_assignments WHERE assignee_type = 'asset'")).map(r => Number(r.id)),
  ]);
  const created = await all(`SELECT id, country, asset_type, brand_model, computer_no, serial_no, asset_code, asset_s4,
        created_at, updated_at FROM assets
      WHERE deleted_at IS NULL AND created_at >= ?
        AND (device_ref <> '' OR history_usage LIKE '%created from Intune / Entra device%')`, [UNDO_SINCE]);
  const edited = (a) => a.asset_code || a.asset_s4 || (a.updated_at && a.created_at && a.updated_at > a.created_at) || used.has(Number(a.id));
  const assetsRemove = created.filter(a => !edited(a));
  const assetsKept = created.filter(a => edited(a));

  // "Filled from Intune" lines in History Usage → put those fields back to empty.
  const removeIds = new Set(assetsRemove.map(a => a.id));
  const fills = [];
  for (const a of await all(`SELECT id, asset_code, brand_model, serial_no, computer_no, ad_name, user_name, history_usage
      FROM assets WHERE deleted_at IS NULL AND history_usage LIKE '%filled from Intune (%'`)) {
    if (removeIds.has(a.id)) continue;
    const lines = String(a.history_usage || '').split('\n');
    const set = {};
    const keep = lines.filter(line => {
      const m = line.match(/ UTC: filled from Intune \(.*?\) — (.*) by \S+$/);
      if (!m) return true;
      for (const part of m[1].split('; ')) {
        const f = part.match(/^(Serial|Computer No|AD Name|User): "(.*)"$/);
        if (f && String(a[FILL_LABEL[f[1]]] || '') === f[2]) set[FILL_LABEL[f[1]]] = '';
      }
      return false;
    });
    fills.push({ id: a.id, label: a.asset_code || a.brand_model || `#${a.id}`, set, history: keep.join('\n') });
  }

  const people = await all('SELECT id, display_name, email, country, touched FROM personnel WHERE created_at >= ?', [UNDO_SINCE]);
  const peopleRemove = people.filter(p => !p.touched);
  const peopleKept = people.filter(p => p.touched);
  const count = async (sql) => Number((await get(sql)).c);
  return {
    since: UNDO_SINCE, assetsRemove, assetsKept, fills, peopleRemove, peopleKept,
    devices: await count('SELECT COUNT(*) AS c FROM devices'),
    links: await count('SELECT COUNT(*) AS c FROM device_links'),
    azureRefs: await count("SELECT COUNT(*) AS c FROM personnel WHERE entra_id <> '' OR employee_id <> '' OR ad_department <> '' OR azure_seen_at IS NOT NULL"),
  };
}

function undoSummary(p) {
  const byCountry = (rows) => rows.reduce((m, r) => { const c = r.country || 'Unknown'; m[c] = (m[c] || 0) + 1; return m; }, {});
  return {
    since: p.since,
    assets: { remove: p.assetsRemove.length, byCountry: byCountry(p.assetsRemove),
              kept: p.assetsKept.slice(0, 50).map(a => ({ id: a.id, label: a.asset_code || a.brand_model || a.computer_no || `#${a.id}`, country: a.country })),
              keptCount: p.assetsKept.length },
    fills: { assets: p.fills.length, fields: p.fills.reduce((n, f) => n + Object.keys(f.set).length, 0) },
    people: { remove: p.peopleRemove.length, byCountry: byCountry(p.peopleRemove),
              kept: p.peopleKept.slice(0, 50).map(r => ({ id: r.id, name: r.display_name || r.email, country: r.country })),
              keptCount: p.peopleKept.length },
    devices: p.devices, links: p.links, azureRefs: p.azureRefs,
  };
}

router.get('/undo-import', wrap(async (req, res) => {
  if (!globalITAdmin(req)) return res.status(403).json({ error: 'Only an IT admin can undo the import' });
  res.json(undoSummary(await undoPlan()));
}));

router.post('/undo-import', wrap(async (req, res) => {
  if (!globalITAdmin(req)) return res.status(403).json({ error: 'Only an IT admin can undo the import' });
  if (process.env.UNDO_IMPORT_ENABLED !== '1') return res.status(403).json({ error: 'Undo import is switched off (it was a one-off for the October import).' });
  const plan = await undoPlan();
  const summary = undoSummary(plan);
  const chunked = (prefix, ids, per = 400) => updateIds(prefix, [], ids, per);
  const ts = new Date().toISOString().slice(0, 16).replace('T', ' ');
  try {
    await batch([
      ...chunked('DELETE FROM assets', plan.assetsRemove.map(a => a.id)),
      ...plan.fills.map(f => {
        const keys = Object.keys(f.set);
        const hist = `${f.history ? f.history + '\n' : ''}${ts} UTC: Intune fill undone by ${req.user.username}`;
        return { sql: `UPDATE assets SET ${keys.map(k => `${k} = ''`).concat('history_usage = ?').join(', ')} WHERE id = ?`, args: [hist, f.id] };
      }),
      ...chunked('DELETE FROM personnel', plan.peopleRemove.map(p => p.id)),
      { sql: "UPDATE personnel SET entra_id = '', employee_id = '', ad_department = '', azure_seen_at = NULL WHERE entra_id <> '' OR employee_id <> '' OR ad_department <> '' OR azure_seen_at IS NOT NULL", args: [] },
      { sql: 'DELETE FROM devices', args: [] },
      { sql: 'DELETE FROM device_links', args: [] },
      { sql: 'DELETE FROM device_seen', args: [] },
      { sql: "DELETE FROM app_meta WHERE key IN ('directory_last_import', 'baseline_assets', 'baseline_devices', 'baseline_personnel')", args: [] },
    ], 100);
  } catch (e) {
    console.error('[undo-import]', e);
    return res.status(500).json({ error: `Undo failed: ${errorText(e)} — nothing is lost; run it again.` });
  }
  resetCountryCache();
  const msg = `${req.user.full_name} undid the Microsoft import: removed ${summary.assets.remove} assets and ${summary.people.remove} people added by it, `
    + `reverted Intune fills on ${summary.fills.assets} assets, cleared ${summary.devices} devices`
    + (summary.assets.keptCount || summary.people.keptCount ? ` (kept ${summary.assets.keptCount} edited assets, ${summary.people.keptCount} edited people).` : '.');
  await audit(req.user, 'IMPORT', null, msg);
  await notify({ audience: 'IT', scope: 'system', message: msg });
  res.json({ done: true, ...summary });
}));

// GET /api/devices/owners?ids= — device owners not yet in User Inventory (one row per email).
router.get('/owners', wrap(async (req, res) => {
  const devices = await loadDevicesInScope(req, idList(req.query.ids));
  const seen = new Map();
  for (const d of devices) {
    if (!d.user_upn || d.person_id) continue;
    const k = lcKey(d.user_upn);
    if (!seen.has(k)) seen.set(k, { email: d.user_upn, display_name: d.user_name || d.user_upn.split('@')[0], country: d.country || '', devices: [] });
    seen.get(k).devices.push(d.name);
  }
  // Already in User Inventory under that email (e.g. added since the import)?
  const people = await all('SELECT id, email FROM personnel');
  const inPeople = new Set(people.map(p => lcKey(p.email)));
  const owners = [...seen.values()].filter(o => !inPeople.has(lcKey(o.email)))
    .map(o => ({ ...o, missing: personMissing(o) }));
  res.json({ owners });
}));

// POST /api/devices/to-people — { items: [{ email, display_name, country, company_name, position }] } (IT admin)
router.post('/to-people', wrap(async (req, res) => {
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can add users to User Inventory' });
  const items = (req.body && Array.isArray(req.body.items) ? req.body.items : []).slice(0, MAX_ADD);
  const created = [], skipped = [];
  for (const it of items) {
    const str = (k) => String(it[k] == null ? '' : it[k]).trim();
    const email = str('email');
    const country = normCountry(str('country'));
    if (!email || !email.includes('@')) { skipped.push({ email, reason: 'Missing email' }); continue; }
    if (!country) { skipped.push({ email, reason: 'Pick a country' }); continue; }
    if (!inScope(req, country)) { skipped.push({ email, reason: 'Country outside your scope' }); continue; }
    if (await get('SELECT id FROM personnel WHERE LOWER(email) = LOWER(?)', [email])) { skipped.push({ email, reason: 'Already in User Inventory' }); continue; }
    const r = await run(`INSERT INTO personnel (country, display_name, email, user_type, status, company_name, position, leaving_date)
      VALUES (?, ?, ?, '', 'Active', ?, ?, '')`, [country, str('display_name') || email.split('@')[0], email, str('company_name'), str('position')]);
    const id = r.lastInsertRowid;
    // Link this person's devices; devices without a country take the person's country.
    await run("UPDATE devices SET person_id = ?, country = CASE WHEN country = '' THEN ? ELSE country END WHERE LOWER(user_upn) = LOWER(?)", [id, country, email]);
    created.push({ email, person_id: id, country });
  }
  if (created.length) {
    resetCountryCache();
    const msg = `${req.user.full_name} added ${created.length} device owner(s) to User Inventory.`;
    await audit(req.user, 'PERSONNEL', null, msg);
    await notify({ audience: 'all', scope: 'personnel', message: msg });
  }
  res.json({ created, skipped });
}));

// ── Device Check (docs/DEVICE-CHECK.md) ─────────────────────────────────────────
// POST /api/devices/check-upload — IT admin uploads the Intune + Entra device exports.
// Body: { files: [csvText, …], apply: false → preview | true → replace the Devices list }.
// Keeps only devices of people in the AD list, compares them with Asset Inventory and stores the
// differences on each device. Never changes assets or people.
const CHECK_COLS = ['device_key', 'name', 'country', 'user_upn', 'user_name', 'person_id', 'asset_id', 'os', 'os_version', 'model',
  'manufacturer', 'serial_no', 'managed_by', 'ownership', 'compliance', 'category', 'join_type', 'is_managed', 'is_compliant',
  'account_enabled', 'last_sign_in', 'last_checkin', 'intune_id', 'entra_device_id', 'entra_object_id', 'in_intune', 'in_entra',
  'issues', 'asset_values'];
router.post('/check-upload', wrap(async (req, res) => {
  if (!globalITAdmin(req)) return res.status(403).json({ error: 'Only a global IT admin can upload the device exports (they cover every country)' });
  const texts = (req.body && Array.isArray(req.body.files)) ? req.body.files : [];
  if (!texts.length) return res.status(400).json({ error: 'No files received' });
  const files = {};
  for (const t of texts) {
    let rows;
    try { rows = parseCsv(t); } catch (e) { return res.status(400).json({ error: 'Could not read one of the CSV files' }); }
    const kind = detectKind(rows);
    if (kind !== 'intune' && kind !== 'entra') return res.status(400).json({ error: 'Unrecognised file — upload the Intune devices export and the Entra devices export (.csv)' });
    files[kind] = rows;
  }
  await new Promise(r => setImmediate(r));                         // let other requests through after parsing
  const people = await all('SELECT id, email, ad_sam, ad_seen_at, country, display_name FROM personnel');
  if (!people.some(p => p.ad_seen_at)) return res.status(400).json({ error: 'Upload the AD user list in User Inventory first — devices are kept only for people in the AD list.' });
  const assets = await all('SELECT id, computer_no, serial_no, brand_model, ad_name, user_name, asset_type, asset_code, asset_s4, asset_description FROM assets WHERE deleted_at IS NULL ORDER BY id');
  const acks = await all('SELECT device_key, code, value FROM device_ack');
  const { devices, stats } = checkDevices(files, people, assets, acks);
  const sample = devices.filter(d => d.issues).slice(0, 400).map(d => ({ name: d.name, user: d.user_name, upn: d.user_upn, country: d.country,
    serial: d.serial_no, model: [d.manufacturer, d.model].filter(Boolean).join(' '), issues: JSON.parse(d.issues) }));
  const summary = { files: Object.keys(files), stats, sample, acks: acks.length };
  if (!req.body.apply) return res.json({ preview: true, ...summary });

  if (checkUploadRunning) return res.status(409).json({ error: 'Another device upload is being applied right now — try again in a minute.' });
  checkUploadRunning = true;
  try {
  const now = (await get("SELECT datetime('now') AS n")).n;
  // Keep each device's first-seen date from the previous list ("New since the first import").
  const firstSeen = new Map((await all("SELECT device_key, first_seen_at FROM devices WHERE device_key <> ''")).map(r => [r.device_key, r.first_seen_at]));
  const cols = [...CHECK_COLS, 'imported_at', 'first_seen_at'];
  const rows = devices.map(d => [...CHECK_COLS.map(c => (d[c] === undefined ? null : d[c])), now, firstSeen.get(d.device_key) || now]);
  try {
    // New snapshot first, then drop the old one — if anything fails the previous list stays.
    await batch(multiInsert('devices', cols, rows, 25), 50);
    await run('DELETE FROM devices WHERE imported_at IS NULL OR imported_at <> ?', [now]);
  } catch (e) {
    await run('DELETE FROM devices WHERE imported_at = ?', [now]).catch(() => {});
    console.error('[device-check]', e);
    return res.status(500).json({ error: `Upload failed: ${errorText(e)} — the previous Devices list is kept; try again.` });
  }
  await setMeta('device_check_last', now);
  if (!firstSeen.size) await setMeta('baseline_devices', now);      // first upload = baseline, nothing is "New"
  await recheckDevices(true);
  const msg = `${req.user.full_name} uploaded Intune + Entra devices: ${stats.kept} devices of ${stats.users} AD users, `
    + `${stats.withIssues} with differences from Asset Inventory (${stats.notInAssets} not in Asset Inventory).`;
  await audit(req.user, 'IMPORT', null, msg);
  await notify({ audience: 'IT', scope: 'asset', message: msg });
  res.json({ applied: true, ...summary });
  } finally { checkUploadRunning = false; }
}));
let checkUploadRunning = false;

const issuesOf = (d) => { try { return d.issues ? JSON.parse(d.issues) : []; } catch { return []; } };
const ts16 = () => new Date().toISOString().slice(0, 16).replace('T', ' ');
const saveIssues = (id, list) => run('UPDATE devices SET issues = ? WHERE id = ?', [list.length ? JSON.stringify(list) : '', id]);

// POST /api/devices/:id/ack — { code } "Mark as checked": accept this difference (hidden on later
// uploads while the Intune value stays the same).
router.post('/:id/ack', wrap(async (req, res) => {
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can mark differences as checked' });
  const d = await get('SELECT * FROM devices WHERE id = ?', [req.params.id]);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  if (outOfScope(req, d.country)) return notYours(res);
  const body = req.body || {};
  const list = issuesOf(d);
  const other = body.other != null ? Number(body.other) : null;
  const it = list.find(i => i.code === body.code && (other == null || Number(i.other) === other));
  if (!it) return res.status(400).json({ error: 'That difference is no longer open' });
  // Duplicates are remembered per other asset ("duplicate:<id>"), the rest per Intune value.
  const perOther = it.code === 'duplicate' || it.code === 'sap_desc' || (it.code === 'conflict' && it.other);
  const ackCode = it.code === 'sap_desc' ? 'sap_desc' : perOther ? 'duplicate' : it.code;
  const ackValue = perOther ? String(it.other) : lcKey(it.intune);
  await run(`INSERT INTO device_ack (device_key, code, value, by_user) VALUES (?, ?, ?, ?)
             ON CONFLICT (device_key, code) DO UPDATE SET value = excluded.value, by_user = excluded.by_user, at = datetime('now')`,
    [(d.device_key || '') + (perOther ? `#${it.other}` : ''), ackCode, ackValue, req.user.username]);
  await saveIssues(d.id, list.filter(i => i !== it));
  await audit(req.user, 'UPDATE', d.asset_id || null, `Device check: marked "${it.text}" as checked for ${d.name} (asset "${it.asset}", Intune "${it.intune}")`);
  res.json({ ok: true });
}));

// POST /api/devices/:id/merge — { other } the device's asset and asset #other are the same machine
// (same serial). Keep the record with the asset code (else the older one), give it the Intune Computer
// No + Serial, fill its blanks from the other, move maintenance / license links, and put the other in
// the Recycle Bin (restorable).
// Taken from the newer record (the one created from Intune) when it has a value — the machine as it is today.
const MERGE_SYSTEM = ['brand_model', 'asset_type', 'location', 'country', 'status'];
const MERGE_FILL = ['location', 'country', 'department', 'cost_center', 'cost_center_desc', 'ecc_cc', 'asset_code', 'asset_s4',
  'asset_description', 'brand_model', 'asset_type', 'user_name', 'ad_name', 'purchase_date', 'warranty_expiry', 'vendor', 'cost',
  'po_number', 'remark', 'date_assigned', 'mk'];
router.post('/:id/merge', wrap(async (req, res) => {
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can merge assets' });
  const d = await get('SELECT * FROM devices WHERE id = ?', [req.params.id]);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  const otherId = Number(req.body && req.body.other);
  const list = issuesOf(d);
  const it = list.find(i => i.code === 'duplicate' && Number(i.other) === otherId);
  if (!it) return res.status(400).json({ error: 'That duplicate is no longer open' });
  const A = d.asset_id ? await get('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL', [d.asset_id]) : null;
  const B = await get('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL', [otherId]);
  if (!A || !B) return res.status(404).json({ error: 'One of the two assets no longer exists' });
  if (outOfScope(req, d.country, A.country, B.country)) return notYours(res);
  if (serialKey(A.serial_no) !== serialKey(d.serial_no) && serialKey(B.serial_no) !== serialKey(d.serial_no)) {
    return res.status(400).json({ error: 'The serials no longer match the Intune device — check by hand' });
  }
  const codeOf = (x) => [x.asset_s4, x.asset_code].map(v => String(v || '').trim()).find(v => v && !/^(missing|none|n\/?a|-+|—|0+|null|tbd|\?)$/i.test(v)) || '';
  if (codeOf(A) && codeOf(B) && codeOf(A) !== codeOf(B)) {
    return res.status(409).json({ error: `Assets #${A.id} (${codeOf(A)}) and #${B.id} (${codeOf(B)}) are two SAP assets — not merged. Check which serial is right and fix it by hand.` });
  }
  const hasCode = (x) => !!codeOf(x);
  const keep = hasCode(A) !== hasCode(B) ? (hasCode(A) ? A : B) : (A.id < B.id ? A : B);
  const drop = keep === A ? B : A;
  // Locks: the Intune Serial / user are taken even on a locked record (logged below); Brand/Model and other fields
  // from the other record still respect the locks.
  let lockedModels = [];
  try { lockedModels = JSON.parse(await getMeta('locked_models') || '[]'); } catch { lockedModels = []; }
  const modelLocked = !!keep.brand_model && lockedModels.some(m => lcKey(m) === lcKey(keep.brand_model));
  const PROTECTED = ['serial_no', 'brand_model', 'asset_code'];
  const sets = {};
  if (d.name && keep.computer_no !== d.name) sets.computer_no = d.name;
  // Intune's Serial and user win even over a lock (IT admin; the bypass is logged and the record locked again).
  const bypassed = [];
  if (d.serial_no && keep.serial_no !== d.serial_no) {
    if (keep.fields_locked) bypassed.push('Serial lock');
    if (modelLocked) bypassed.push(`model lock "${keep.brand_model}"`);
    sets.serial_no = d.serial_no;
  }
  // The system wins for who uses the machine: the device's user from the AD list
  // (User Name = AD display name, AD Name = the account before @).
  {
    const person = d.person_id ? await get('SELECT display_name FROM personnel WHERE id = ?', [d.person_id]) : null;
    const sysAd = String(d.user_upn || '').split('@')[0];
    const sysUser = (person && person.display_name) || d.user_name || '';
    if (sysAd && lcKey(keep.ad_name) !== lcKey(sysAd)) sets.ad_name = sysAd;
    if (sysUser && String(keep.user_name || '') !== sysUser) sets.user_name = sysUser;
    if (keep.user_locked && (sets.ad_name !== undefined || sets.user_name !== undefined) && String(keep.ad_name || keep.user_name || '').trim()) bypassed.push('User Name / AD Name lock');
  }
  // …and for what describes the machine today, the newer record (created from Intune) wins when it has a value.
  if (drop.id > keep.id) {
    for (const k of MERGE_SYSTEM) {
      if (k === 'brand_model' && (modelLocked || keep.fields_locked)) continue;
      if (k === 'country' && outOfScope(req, drop.country)) continue;
      if (String(drop[k] || '').trim() && String(drop[k]) !== String(keep[k] || '')) sets[k] = drop[k];
    }
  }
  // Accounting / IT details stay from the kept record; only its empty fields are filled from the other.
  for (const k of MERGE_FILL) {
    if (sets[k] !== undefined || String(keep[k] || '').trim() || !String(drop[k] || '').trim()) continue;
    if (PROTECTED.includes(k) && keep.fields_locked) continue;
    if (k === 'country' && outOfScope(req, drop.country)) continue;
    if ((k === 'user_name' || k === 'ad_name') && keep.user_locked) continue;
    sets[k] = drop[k];
  }
  // Office / Factory exist only in Vietnam.
  const finalCountry = sets.country !== undefined ? sets.country : keep.country;
  const finalLoc = sets.location !== undefined ? sets.location : keep.location;
  if (finalCountry !== 'Vietnam' && ['Office', 'Factory'].includes(finalLoc)) sets.location = '';
  // Locks, as for a manual edit: a protected field changed → fields locked; a holder that had a value changed → user locked.
  const protectedChanged = PROTECTED.some(k => sets[k] !== undefined);
  const holderChanged = ['ad_name', 'user_name'].some(k => sets[k] !== undefined && String(keep[k] || '').trim() !== '');
  const ts = ts16();
  const line = `${ts} UTC: merged with asset #${drop.id}${drop.asset_s4 || drop.asset_code ? ` (${drop.asset_s4 || drop.asset_code})` : ''} — same machine as Intune device ${d.name}`
    + `${Object.keys(sets).length ? `; set ${Object.entries(sets).map(([k, v]) => `${k}: "${keep[k] || '∅'}"→"${v}"`).join('; ')}` : ''} by ${req.user.username}`;
  const dropHist = drop.history_usage ? `\n— history of merged asset #${drop.id} —\n${drop.history_usage}` : '';
  const lockLine = (holderChanged ? `\n${ts} UTC: 🔒 locked — User Name & AD Name changed by ${req.user.username} (IT admin to unlock)` : '')
    + (protectedChanged ? `\n${ts} UTC: 🔒 locked ${PROTECTED.filter(k => sets[k] !== undefined).map(k => ({ serial_no: 'Serial', brand_model: 'Brand/Model', asset_code: 'Asset Code' })[k]).join(', ')} after merge by ${req.user.username}` : '');
  const bypassLine = bypassed.length ? `${ts} UTC: 🔓 ${bypassed.join(' & ')} bypassed — Intune value used from Devices (merge) by ${req.user.username}\n` : '';
  const hist = (keep.history_usage ? keep.history_usage + '\n' : '') + bypassLine + line + lockLine + dropHist;
  const cols = Object.keys(sets);
  await batch([
    { sql: `UPDATE assets SET ${cols.map(k => `${k} = ?`).concat(['history_usage = ?', 'sap_confirmed = 0',
             `user_locked = CASE WHEN ${holderChanged ? 1 : 0} = 1 THEN 1 ELSE user_locked END`,
             `fields_locked = CASE WHEN ${protectedChanged ? 1 : 0} = 1 THEN 1 ELSE fields_locked END`]).join(', ')} WHERE id = ?`,
      args: [...cols.map(k => sets[k]), hist, keep.id] },
    { sql: "UPDATE assets SET deleted_at = datetime('now'), deleted_by = ?, history_usage = ? WHERE id = ?",
      args: [`${req.user.username} (merged into #${keep.id})`, `${drop.history_usage ? drop.history_usage + '\n' : ''}${ts} UTC: merged into asset #${keep.id} (same serial) by ${req.user.username}`, drop.id] },
    { sql: "UPDATE maintenance_log SET asset_id = ? WHERE asset_id = ? AND asset_type = 'asset'", args: [keep.id, drop.id] },
    { sql: "UPDATE license_assignments SET assignee_ref = ? WHERE assignee_type = 'asset' AND assignee_ref = ?", args: [String(keep.id), String(drop.id)] },
    { sql: 'UPDATE devices SET asset_id = ? WHERE asset_id = ?', args: [keep.id, drop.id] },
    { sql: 'UPDATE device_links SET asset_id = ? WHERE asset_id = ?', args: [keep.id, drop.id] },
  ]);
  const fresh = await get('SELECT computer_no, serial_no, brand_model, ad_name, user_name FROM assets WHERE id = ?', [keep.id]);
  await run('UPDATE devices SET asset_values = ? WHERE id = ?', [JSON.stringify(fresh), d.id]);
  // Merged: the duplicate and the PC No / serial differences of this device are settled.
  await saveIssues(d.id, list.filter(i => !(i.code === 'duplicate' && Number(i.other) === otherId) && !['pc_no', 'serial'].includes(i.code)));
  await audit(req.user, 'UPDATE', keep.id, `Merged asset #${drop.id} into #${keep.id} (same machine as Intune device ${d.name}); #${drop.id} moved to the Recycle Bin${bypassed.length ? ` (🔓 ${bypassed.join(' & ')} bypassed)` : ''}`);
  res.json({ ok: true, keep: keep.id, drop: drop.id, set: sets });
}));

// POST /api/devices/:id/use-intune — { code: 'pc_no' | 'serial' | 'user' } copy that one Intune value
// to the linked asset, with the same history / SAP flag / re-lock as a manual edit. Locks do not stop it (IT admin, logged).
router.post('/:id/use-intune', wrap(async (req, res) => {
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can update assets from Intune' });
  const d = await get('SELECT * FROM devices WHERE id = ?', [req.params.id]);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  const code = req.body && req.body.code;
  const list = issuesOf(d);
  const it = list.find(i => i.code === code);
  if (!it || !['pc_no', 'serial', 'user'].includes(code)) return res.status(400).json({ error: 'Only Computer No, Serial and User can be taken from Intune' });
  const a = d.asset_id ? await get('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL', [d.asset_id]) : null;
  if (!a) return res.status(404).json({ error: 'The linked asset no longer exists' });
  if (outOfScope(req, d.country, a.country)) return notYours(res);
  const sets = {};
  if (code === 'pc_no') sets.computer_no = d.name;
  // Intune is the source of truth for the machine: an IT admin may take its value even when the record or its model is
  // locked. The bypass is written to History Usage and the audit log, and the record is locked again afterwards.
  const bypassed = [];
  if (code === 'serial') {
    let locked = [];
    try { locked = JSON.parse(await getMeta('locked_models') || '[]'); } catch { locked = []; }
    if (a.fields_locked) bypassed.push('Serial lock');
    if (a.brand_model && locked.some(m => lcKey(m) === lcKey(a.brand_model))) bypassed.push(`model lock "${a.brand_model}"`);
    sets.serial_no = d.serial_no;
  }
  if (code === 'user') {
    if (a.user_locked && (a.ad_name || a.user_name)) bypassed.push('User Name / AD Name lock');
    const p = d.person_id ? await get('SELECT display_name FROM personnel WHERE id = ?', [d.person_id]) : null;
    sets.ad_name = String(d.user_upn || '').split('@')[0];
    sets.user_name = (p && p.display_name) || d.user_name || '';
  }
  // Never create a duplicate: another asset already holding this Serial / Computer No must be sorted out first.
  for (const k of ['serial_no', 'computer_no']) {
    if (!sets[k]) continue;
    const other = await get(`SELECT id, asset_code, asset_s4 FROM assets WHERE deleted_at IS NULL AND id <> ? AND LOWER(${k}) = LOWER(?)`, [a.id, sets[k]]);
    if (other) return res.status(409).json({ error: `Asset #${other.id}${other.asset_s4 || other.asset_code ? ` (${other.asset_s4 || other.asset_code})` : ''} already has ${k === 'serial_no' ? 'Serial' : 'Computer No'} "${sets[k]}". Check which asset is right and fix it by hand.` });
  }
  const LABEL = { computer_no: 'Computer No', serial_no: 'Serial', ad_name: 'AD Name', user_name: 'User Name' };
  const changes = Object.entries(sets).filter(([k, v]) => String(a[k] || '') !== String(v || ''));
  let hist = a.history_usage || '';
  const add = (line) => { hist = hist ? `${hist}\n${line}` : line; };
  if (changes.length && bypassed.length) add(`${ts16()} UTC: 🔓 ${bypassed.join(' & ')} bypassed — Intune value used from Devices by ${req.user.username}`);
  if (changes.length) add(`${ts16()} UTC: edited ${changes.map(([k, v]) => `${LABEL[k]}: "${a[k] || '∅'}"→"${v || '∅'}"`).join('; ')} from Intune (${d.name}) by ${req.user.username}`);
  const holderChange = code === 'user' && (a.ad_name || a.user_name) && changes.length;
  const protectedChange = code === 'serial' && changes.length > 0;     // any Serial change locks, like a manual edit
  if (holderChange) add(`${ts16()} UTC: 🔒 locked — User Name & AD Name changed by ${req.user.username} (IT admin to unlock)`);
  if (protectedChange) add(`${ts16()} UTC: 🔒 locked Serial after edit by ${req.user.username}`);
  if (changes.length) {
    await run(`UPDATE assets SET ${changes.map(([k]) => `${k} = ?`).join(', ')}, history_usage = ?, sap_confirmed = 0,
                 user_locked = CASE WHEN ? THEN 1 ELSE user_locked END, fields_locked = CASE WHEN ? THEN 1 ELSE fields_locked END
               WHERE id = ?`, [...changes.map(([, v]) => v), hist, holderChange ? 1 : 0, protectedChange ? 1 : 0, a.id]);
    await audit(req.user, 'UPDATE', a.id, `Device check: ${changes.map(([k, v]) => `${LABEL[k]} → "${v}"`).join(', ')} from Intune device ${d.name}${bypassed.length ? ` (🔓 ${bypassed.join(' & ')} bypassed)` : ''}`);
  }
  // Refresh this device's remembered asset values and drop the fixed difference.
  const fresh = await get('SELECT computer_no, serial_no, brand_model, ad_name, user_name FROM assets WHERE id = ?', [a.id]);
  await run('UPDATE devices SET asset_values = ? WHERE id = ?', [JSON.stringify(fresh), d.id]);
  await saveIssues(d.id, list.filter(i => i.code !== code));
  res.json({ ok: true, changed: changes.length });
}));

// ── GET /api/devices/:id — one device (scope-checked) ─────────────────────────
router.get('/:id', wrap(async (req, res) => {
  const d = await get('SELECT * FROM devices WHERE id = ?', [req.params.id]);
  if (!d) return res.status(404).json({ error: 'Device not found' });
  if (!inScope(req, d.country) || (scopeList(req) && !d.country)) return res.status(403).json({ error: 'Not in your region' });
  res.json(d);
}));

module.exports = router;
module.exports.applyDirectoryImport = applyDirectoryImport;
module.exports.IMPORTS_ENABLED = IMPORTS_ENABLED;
