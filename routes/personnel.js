const express = require('express');
const DIFF = require('../lib/diff');   // what changed, for the audit log
const XLSX = require('xlsx');
const router = express.Router();
const { get, all, run, batch, audit, notify, getMeta, setMeta, errorText } = require('../db/database');
const { requireAuth, isITAdmin } = require('../middleware/auth');
const { PERSONNEL_COLUMNS } = require('../lib/personnel-columns');

const { normCountry } = require('../lib/countries');
const { knownCountries, resetCountryCache } = require('../lib/country-list');
const { parseAdFile, planAdImport } = require('../lib/ad-import');
const { scopeList, inScope, countrySql, resolveScopedCountry } = require('../lib/scope');
const { parseCsv } = require('../lib/directory-import');

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

const USER_TYPES = ['', 'Hayat Member', 'No Hayat Member'];
const STATUSES   = ['Active', 'to be delete', 'pending delete', 'jira ticket', 'deleted'];   // 'jira ticket' = shown as "Deleted Jira ticket"
// A status as typed in a spreadsheet / the page: the stored value or its label, any case ("Confirmed Delete" → 'pending delete').
const STATUS_ALIAS = { 'confirmed delete': 'pending delete', 'deleted jira ticket': 'jira ticket' };
const normStatus = (v) => { const t = String(v == null ? '' : v).trim().toLowerCase(); return STATUS_ALIAS[t] || STATUSES.find(x => x.toLowerCase() === t) || ''; };

// "Needs check" rules for people (table alias p). Resource accounts (shared mailboxes / groups) are never flagged.
const AD_MISSING_SQL = `((SELECT value FROM app_meta WHERE key = 'ad_last_import') IS NOT NULL
      AND instr(COALESCE((SELECT value FROM app_meta WHERE key = 'ad_import_countries'), ''), '"' || p.country || '"') > 0
      AND (p.ad_seen_at IS NULL OR p.ad_seen_at < (SELECT value FROM app_meta WHERE key = 'ad_last_import')) AND p.status <> 'deleted')`;
const NOT_RESOURCE_SQL = 'COALESCE(p.ad_resource, 0) = 0';
const AD_STALE_SQL = `(p.ad_last_logon IS NOT NULL AND p.ad_last_logon < datetime('now', '-90 days') AND ${NOT_RESOURCE_SQL})`;
const AD_NEVER_SQL = `(p.ad_seen_at IS NOT NULL AND p.ad_never_logon = 1 AND ${NOT_RESOURCE_SQL})`;
// Latest Intune check-in / Entra sign-in over the person's devices ('' when none).
const INTUNE_LAST_SQL = "(SELECT COALESCE(MAX(d.last_checkin), '') FROM devices d WHERE d.person_id = p.id)";
const ENTRA_LAST_SQL = "(SELECT COALESCE(MAX(d.last_sign_in), '') FROM devices d WHERE d.person_id = p.id)";
// No sign of life anywhere for 90+ days: AD logon, Intune check-in and Entra sign-in all older (or none).
const INACTIVE_SQL = `(p.ad_seen_at IS NOT NULL AND ${NOT_RESOURCE_SQL} AND p.status <> 'deleted'
      AND MAX(COALESCE(p.ad_last_logon, ''), ${INTUNE_LAST_SQL}, ${ENTRA_LAST_SQL}) < datetime('now', '-90 days'))`;
// Holds an Active asset (asset AD Name = the part of the email before @) but has never confirmed on My devices.
const UNCONFIRMED_SQL = `(p.status <> 'deleted' AND instr(p.email, '@') > 0
      AND EXISTS (SELECT 1 FROM assets a WHERE a.deleted_at IS NULL AND a.status = 'Active' AND a.ad_name <> ''
                  AND LOWER(a.ad_name) = LOWER(substr(p.email, 1, instr(p.email, '@') - 1)))
      AND NOT EXISTS (SELECT 1 FROM confirm_links c WHERE c.person_id = p.id AND c.confirmed_at IS NOT NULL))`;
// App status vs AD (lib/ad-check.js): "Deleted" here but the AD account is still in the latest AD list, and the other way
// round — a deletion step here while the account is already gone from AD (the app should be set to Deleted).
const ADX = require('../lib/ad-check');
const AD_COND = {
  missing: AD_MISSING_SQL, stale: AD_STALE_SQL, never: AD_NEVER_SQL, inactive: INACTIVE_SQL, resource: 'p.ad_resource = 1',
  unconfirmed: UNCONFIRMED_SQL, deleted_in_ad: ADX.SQL.deletedStillInAd, ad_gone: ADX.SQL.goneNotDeleted,
  attention: `(${AD_MISSING_SQL} OR ${AD_STALE_SQL} OR ${AD_NEVER_SQL} OR ${INACTIVE_SQL} OR ${UNCONFIRMED_SQL} OR ${ADX.SQL.deletedStillInAd} OR ${ADX.SQL.goneNotDeleted})`,
};

router.use(requireAuth);

const isHR = (req) => req.user && req.user.team === 'HR';
const isIT = (req) => req.user && req.user.team === 'IT';

// Only HR and IT members may use the User Inventory at all.
router.use((req, res, next) => {
  if (!isHR(req) && !isIT(req)) {
    return res.status(403).json({ error: 'User Inventory is for HR and IT members only' });
  }
  next();
});

// ── GET /api/personnel — list (country-scoped) ────────────────────────────────
router.get('/', wrap(async (req, res) => {
  const { search = '', country = '', status = '', user_type = '', page = 1, limit = 50, sort = 'updated' } = req.query;
  // List order: last updated first (default) — just-added / just-edited people on top.
  const ORDER = {
    updated: 'COALESCE(p.updated_at, p.created_at) DESC, p.display_name COLLATE NOCASE',
    created: 'p.id DESC',
    name: 'p.display_name COLLATE NOCASE',
    // Longest since the last AD logon first: never logged on → oldest logon → no AD data.
    logon: `COALESCE(p.ad_resource, 0), CASE WHEN p.ad_seen_at IS NOT NULL AND p.ad_never_logon = 1 THEN 0 WHEN p.ad_last_logon IS NULL THEN 2 ELSE 1 END,
            p.ad_last_logon ASC, p.display_name COLLATE NOCASE`,
  };
  const conditions = [];
  const params = [];

  const cs = countrySql(req, 'country', country);
  if (cs.clause) { conditions.push(cs.clause); params.push(...cs.params); }

  if (search) {
    conditions.push("(display_name LIKE ? OR email LIKE ? OR company_name LIKE ? OR position LIKE ? OR COALESCE(employee_id, '') LIKE ? OR COALESCE(ad_department, '') LIKE ? OR COALESCE(ad_email, '') LIKE ? OR COALESCE(department, '') LIKE ? OR COALESCE(cost_center, '') LIKE ?)");
    const like = `%${search}%`;
    params.push(like, like, like, like, like, like, like, like, like);
  }
  if (status)    { conditions.push('status = ?');    params.push(status); }
  if (user_type) { conditions.push('user_type = ?'); params.push(user_type); }
  // Active Directory / activity filters (same rules as the summary chart).
  if (AD_COND[req.query.ad]) conditions.push(AD_COND[req.query.ad]);
  // Not found in the latest Azure user export (left / disabled / renamed?).
  if (req.query.azure === 'missing') {
    conditions.push("azure_seen_at IS NOT NULL AND azure_seen_at < (SELECT value FROM app_meta WHERE key = 'personnel_last_import')");
  }

  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const offset = (Number(page) - 1) * Number(limit);

  const total = Number((await get(`SELECT COUNT(*) AS c FROM personnel p ${where}`, params)).c);
  // asset_count links a person to the Asset Inventory by AD Name:
  // asset.ad_name == the local-part of the person's email (before @hayat.com.tr).
  // Department & Cost Center are stored on the person (editable by HR/IT, seeded
  // from their assets). asset_count links to the Asset Inventory by AD Name.
  const adMatch = `a.deleted_at IS NULL AND a.ad_name <> '' AND instr(p.email,'@') > 0
        AND LOWER(a.ad_name) = LOWER(substr(p.email, 1, instr(p.email,'@') - 1))`;
  const data = await all(
    `SELECT p.*, (SELECT COUNT(*) FROM assets a WHERE ${adMatch}) AS asset_count,
            (SELECT COUNT(*) FROM assets a WHERE ${adMatch} AND a.status = 'Active') AS active_count,
            (SELECT COUNT(*) FROM devices d WHERE d.person_id = p.id) AS device_count,
            ${INTUNE_LAST_SQL} AS intune_last, ${ENTRA_LAST_SQL} AS entra_last,
            (SELECT MAX(c.confirmed_at) FROM confirm_links c WHERE c.person_id = p.id) AS devices_confirmed_at,
            (SELECT c.campaign_id IS NOT NULL FROM confirm_links c WHERE c.person_id = p.id AND c.confirmed_at IS NOT NULL ORDER BY c.confirmed_at DESC LIMIT 1) AS devices_confirmed_shared,
            (SELECT MAX(c.created_at) FROM confirm_links c WHERE c.person_id = p.id) AS confirm_sent_at,
            (SELECT COUNT(*) FROM asset_confirmations ac WHERE ac.person_id = p.id AND ac.result = 'not_have'
               AND ac.link_id = (SELECT MAX(c2.id) FROM confirm_links c2 WHERE c2.person_id = p.id AND c2.confirmed_at IS NOT NULL)) AS devices_not_have
     FROM personnel p ${where} ORDER BY ${ORDER[sort] || ORDER.updated} LIMIT ? OFFSET ?`,
    [...params, Number(limit), offset]
  );
  const adCtx = await ADX.adContext();
  for (const r of data) r.ad_check = ADX.adCheck(r, adCtx);
  const lastImport = await getMeta('personnel_last_import');
  let adCountries = [];
  try { adCountries = JSON.parse(await getMeta('ad_import_countries') || '[]'); } catch { adCountries = []; }
  res.json({ total, page: Number(page), limit: Number(limit), data, last_import: lastImport, baseline: await getMeta('baseline_personnel'),
             ad_last_import: await getMeta('ad_last_import'), ad_countries: adCountries,
             can: { edit: isITAdmin(req.user), adUpload: isITAdmin(req.user) && !scopeList(req) } });
}));

// ── GET /api/personnel/filters — country list for the filter dropdown ─────────
router.get('/filters', wrap(async (req, res) => {
  const countries = scopeList(req) || await knownCountries();
  res.json({ countries });
}));

// ── GET /api/personnel/cost-centers — the Cost Center ⇄ Department map ─────────
// Country-scoped: Thailand/Malaysia use a different scheme, so they get only
// their own cost centers (currently none → blank). Available to HR & IT.
router.get('/cost-centers', wrap(async (req, res) => {
  const cond = ['deleted_at IS NULL', "cost_center <> ''"];
  const params = [];
  const cs = countrySql(req, 'country');
  if (cs.clause) { cond.push(cs.clause); params.push(...cs.params); }
  const rows = await all(
    `SELECT cost_center AS code, MAX(cost_center_desc) AS descr
       FROM assets WHERE ${cond.join(' AND ')}
       GROUP BY cost_center ORDER BY cost_center COLLATE NOCASE`, params);
  res.json(rows.map(r => ({ code: r.code, descr: r.descr || '' })));
}));

// ── POST /api/personnel — add a new user (IT admin only) ──────────────────────
router.post('/', wrap(async (req, res) => {
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can add users' });
  const b = req.body || {};
  const display_name = (b.display_name || '').trim();
  const email = (b.email || '').trim();
  if (!display_name || !email) return res.status(400).json({ error: 'Display name and email are required' });
  const country = resolveScopedCountry(req, normCountry(b.country), 'Vietnam');
  const user_type = USER_TYPES.includes(b.user_type) ? b.user_type : '';
  const status = normStatus(b.status) || 'Active';
  // TH/MY use a different scheme — don't store VN cost centers for them.
  const department  = country === 'Vietnam' ? (b.department || '')  : '';
  const cost_center = country === 'Vietnam' ? (b.cost_center || '') : '';

  const dup = await get('SELECT id FROM personnel WHERE LOWER(email) = LOWER(?)', [email]);
  if (dup) return res.status(409).json({ error: 'A user with that email already exists' });

  const result = await run(
    `INSERT INTO personnel (country, display_name, email, user_type, status, company_name, position,
        department, cost_center, touched)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [country, display_name, email, user_type, status, (b.company_name || '').trim(), (b.position || '').trim(),
     department, cost_center]);
  const created = await get('SELECT * FROM personnel WHERE id = ?', [result.lastInsertRowid]);
  await audit(req.user, 'PERSONNEL', created.id, `Added user "${display_name}" (${country})`);
  res.status(201).json(created);
}));

// ── POST /api/personnel/import-sync — re-upload the User Inventory report ──────
// IT admin uploads the .xlsx exported from /api/reports/users.xlsx (base64).
// Rows with an ID update that person; blank-ID rows are inserted.
const PERS_WRITABLE = PERSONNEL_COLUMNS.filter(c => c.writable);
router.post('/import-sync', wrap(async (req, res) => {
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can import the User Inventory' });
  const b64 = req.body && req.body.xlsx_base64;
  if (!b64) return res.status(400).json({ error: 'No file provided' });

  let rows;
  try {
    const wb = XLSX.read(Buffer.from(b64, 'base64'), { type: 'buffer' });
    // The data sheet: "Users" (report files open with a Dashboard sheet), else the first non-dashboard sheet.
    const dataSheet = wb.SheetNames.find(n => n.toLowerCase() === 'users') || wb.SheetNames.find(n => n.toLowerCase() !== 'dashboard') || wb.SheetNames[0];
    rows = XLSX.utils.sheet_to_json(wb.Sheets[dataSheet], { defval: '' });
  } catch (e) { return res.status(400).json({ error: 'Could not read the Excel file' }); }

  let updated = 0, inserted = 0, skipped = 0;
  for (const row of rows) {
    const byHeader = {};
    for (const k of Object.keys(row)) byHeader[k.trim().toLowerCase()] = row[k];
    const data = {};
    for (const c of PERS_WRITABLE) {
      const key = c.header.trim().toLowerCase();
      if (key in byHeader) data[c.field] = String(byHeader[key] == null ? '' : byHeader[key]).trim();
    }
    data.country = resolveScopedCountry(req, normCountry(data.country), 'Vietnam');
    // Thailand/Malaysia don't carry Vietnam's cost-center/department scheme.
    if (data.country !== 'Vietnam') { data.department = ''; data.cost_center = ''; }

    const idRaw = byHeader['id'];
    const id = (idRaw === '' || idRaw == null) ? null : Number(idRaw);
    if (id && Number.isFinite(id)) {
      const existing = await get('SELECT * FROM personnel WHERE id = ?', [id]);
      if (!existing || !inScope(req, existing.country)) { skipped++; continue; }
      const ut = USER_TYPES.includes(data.user_type) ? data.user_type : existing.user_type;
      const st = normStatus(data.status) || existing.status;
      const fields = PERS_WRITABLE.map(c => c.field);
      const vals = fields.map(f => f === 'user_type' ? ut : f === 'status' ? st
        : (data[f] !== undefined ? data[f] : existing[f]));
      await run(`UPDATE personnel SET ${fields.map(f => f + ' = ?').join(', ')}, touched = 1, updated_at = datetime('now') WHERE id = ?`,
        [...vals, id]);
      updated++;
    } else {
      if (!data.display_name && !data.email) { skipped++; continue; }
      if (!USER_TYPES.includes(data.user_type)) data.user_type = '';
      data.status = normStatus(data.status) || 'Active';
      const fields = PERS_WRITABLE.map(c => c.field);
      const cols = [...fields, 'touched'];
      const vals = [...fields.map(f => data[f] || ''), 1];
      await run(`INSERT INTO personnel (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals);
      inserted++;
    }
  }
  await audit(req.user, 'PERSONNEL', null, `Synced User Inventory: ${updated} updated, ${inserted} inserted, ${skipped} skipped`);
  res.json({ updated, inserted, skipped, total: rows.length });
}));

// ── GET /api/personnel/summary — dashboard metrics (country-scoped) ───────────
router.get('/summary', wrap(async (req, res) => {
  const cs = countrySql(req, 'country', null);
  const cond = cs.clause ? 'WHERE ' + cs.clause : '';
  const params = cs.params;

  const total = Number((await get(`SELECT COUNT(*) AS c FROM personnel ${cond}`, params)).c);
  const byStatus = (await all(`SELECT status, COUNT(*) AS c FROM personnel ${cond} GROUP BY status`, params))
    .reduce((a, r) => { a[r.status] = Number(r.c); return a; }, {});
  const byCountry = (await all(`SELECT country, COUNT(*) AS c FROM personnel ${cond} GROUP BY country`, params))
    .reduce((a, r) => { a[r.country] = Number(r.c); return a; }, {});
  const noHayat = Number((await get(
    `SELECT COUNT(*) AS c FROM personnel ${cond ? cond + ' AND' : 'WHERE'} user_type = 'No Hayat Member'`, params)).c);
  const leaving = Number((await get(
    `SELECT COUNT(*) AS c FROM personnel ${cond ? cond + ' AND' : 'WHERE'} leaving_date <> ''`, params)).c);

  // Country × Status × User Type × Leaving counts — the Dashboard splits its tiles by country from this.
  const breakdown = (await all(
    `SELECT country, status, user_type, CASE WHEN leaving_date <> '' THEN 1 ELSE 0 END AS leaving, COUNT(*) AS c
       FROM personnel ${cond} GROUP BY 1, 2, 3, 4`, params
  )).map(r => ({ country: r.country || '', status: r.status || '', user_type: r.user_type || '', leaving: Number(r.leaving), cnt: Number(r.c) }));

  // "Needs check" chart: people per reason and per country (all people in scope, not the list filters).
  const and = cs.clause ? `WHERE p.${cs.clause} AND` : 'WHERE';
  const cnt = async (sql) => Number((await get(`SELECT COUNT(*) AS c FROM personnel p ${and} ${sql}`, params)).c);
  const attention = {
    total: await cnt(AD_COND.attention),
    missing: await cnt(AD_MISSING_SQL), stale: await cnt(AD_STALE_SQL), never: await cnt(AD_NEVER_SQL), inactive: await cnt(INACTIVE_SQL),
    unconfirmed: await cnt(UNCONFIRMED_SQL),
    deletedInAd: await cnt(ADX.SQL.deletedStillInAd), adGone: await cnt(ADX.SQL.goneNotDeleted),
    byCountry: (await all(`SELECT p.country AS country, COUNT(*) AS c FROM personnel p ${and} ${AD_COND.attention} GROUP BY p.country`, params))
      .reduce((a, r) => { a[r.country || 'Unknown'] = Number(r.c); return a; }, {}),
    adLoaded: !!(await getMeta('ad_last_import')),
  };
  res.json({ total, byStatus, byCountry, noHayat, leaving, breakdown, attention });
}));

// ── GET /api/personnel/meta — last import + monthly reminder (for IT) ──────────
router.get('/meta', wrap(async (req, res) => {
  const last = await getMeta('personnel_last_import');
  let days = null, due = true;
  if (last) {
    const r = await get("SELECT (julianday('now') - julianday(?)) AS d", [last]);
    days = Math.floor(Number(r.d));
    due = days >= 30;
  }
  const importsOn = process.env.IMPORTS_ENABLED === '1';   // see routes/devices.js
  res.json({ last_import: last, days_since: days, due: importsOn && due, canImport: importsOn && isITAdmin(req.user) });
}));

// ── POST /api/personnel/import — IT uploads the Azure users CSV ──────────────
// All countries. Same importer as Devices → Import (routes/devices.js): upserts
// people by email, keeping HR/IT workflow fields and rows they have edited.
router.post('/import', wrap(async (req, res) => {
  if (process.env.IMPORTS_ENABLED !== '1') return res.status(403).json({ error: 'Imports are turned off for now.' });
  if (!isITAdmin(req.user) || scopeList(req)) return res.status(403).json({ error: 'Only a global IT admin can upload (the file covers every country)' });
  const csv = req.body && req.body.csv;
  if (!csv || typeof csv !== 'string') return res.status(400).json({ error: 'No CSV content received' });
  let rows;
  try { rows = parseCsv(csv); } catch (e) { return res.status(400).json({ error: 'Could not parse the CSV file' }); }
  const { applyDirectoryImport } = require('./devices');
  try {
    const out = await applyDirectoryImport({ azure: rows }, req.user);
    res.json({ ...out, skipped: out.skippedGuests + out.skippedNoCountry });
  } catch (e) {
    console.error('[import]', e);
    res.status(500).json({ error: `Import failed${e.stage ? ` while ${e.stage}` : ''}: ${errorText(e)}` });
  }
}));

// ── POST /api/personnel/ad-import — upload the Active Directory user list (IT admin) ──
// Body: { file: base64 xlsx/csv, apply: false → preview only | true → write,
//         skipAdd: [sam] people not to add, addShared: [sam] shared accounts to add anyway,
//         skipMerge: [person id] doubles not to merge }
// Matches AD accounts to people (remembered account → email before @ → same name), refreshes
// AD account / manager / OU / last logon, adds new people, merges doubles. Resource accounts
// (shared mailboxes / email groups, OU …/Resources) are added too, marked ad_resource = 1.
router.post('/ad-import', wrap(async (req, res) => {
  if (!isITAdmin(req.user) || scopeList(req)) return res.status(403).json({ error: 'Only a global IT admin can upload the AD list (it covers every country)' });
  const b = req.body || {};
  if (!b.file || typeof b.file !== 'string') return res.status(400).json({ error: 'No file received' });
  let adRows;
  try { adRows = parseAdFile(Buffer.from(b.file, 'base64')); }
  catch (e) { return res.status(400).json({ error: /SAM Account Name/.test(e.message) ? e.message : 'Could not read the file — upload the AD export (.xlsx or .csv)' }); }
  if (!adRows.length) {
    return res.status(400).json({ error: 'No user accounts found. Expected columns: SAM Account Name, Display Name, Manager, OU Name, Last Logon Time (and Email Address).' });
  }
  const people = await all('SELECT * FROM personnel');
  const plan = planAdImport(adRows, people);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const skipAdd = new Set(arr(b.skipAdd).map(s => String(s).toLowerCase()));
  const addShared = new Set(arr(b.addShared).map(s => String(s).toLowerCase()));
  const skipMerge = new Set(arr(b.skipMerge).map(Number));
  const toAdd = plan.fresh.filter(f => (f.shared ? addShared.has(f.sam.toLowerCase()) : !skipAdd.has(f.sam.toLowerCase())));
  const toMerge = plan.merges.filter(m => !skipMerge.has(Number(m.drop.id)));
  const brief = (p) => ({ id: p.id, name: p.display_name, email: p.email, country: p.country, status: p.status, user_type: p.user_type });
  const adBrief = (r) => ({ sam: r.sam, name: r.name, country: r.country, manager: r.manager, ou: r.ou, lastLogon: r.lastLogon, never: r.never });
  const daysAgo = (d) => (d ? Math.floor((Date.now() - new Date(d.replace(' ', 'T') + 'Z').getTime()) / 86400000) : null);
  const summary = {
    accounts: adRows.length, users: plan.users.filter(r => !r.resource).length, resources: plan.resources.length,
    withEmail: adRows.filter(r => r.email).length,
    withDept: adRows.filter(r => r.department).length, withEmpId: adRows.filter(r => r.employeeId).length,
    matched: plan.matched.length,
    matchedByName: plan.byNameMatch.map(m => ({ ad: adBrief(m.r), person: brief(m.p) })),
    fresh: plan.fresh.map(f => ({ ...adBrief(f), shared: f.shared, resource: !!f.resource })),
    // A double HR / IT already worked on (User Type set, or not Active) is not ticked by default.
    merges: plan.merges.map(m => ({ keep: brief(m.keep), drop: brief(m.drop), sam: m.sam, careful: !!(m.drop.user_type || (m.drop.status && m.drop.status !== 'Active')) })),
    countryDiffs: plan.countryDiffs,
    notInAd: plan.notInAd.map(brief),
    // App status vs AD after this file (lib/ad-check.js): "Deleted" here but the account is in the file, and a deletion
    // step here while the account is no longer in the file.
    deletedInAd: plan.matched.filter(m => m.p.status === 'deleted' && !m.r.resource).map(m => ({ ...brief(m.p), sam: m.r.sam })),
    goneNotDeleted: plan.notInAd.filter(p => ['to be delete', 'pending delete', 'jira ticket'].includes(p.status)).map(p => ({ ...brief(p), jira: p.jira_link || '' })),
    staleUsers: plan.users.filter(r => !r.resource && r.lastLogon && daysAgo(r.lastLogon) > 90).length,
    neverUsers: plan.users.filter(r => !r.resource && r.never).length,
    countries: plan.covered,
  };
  if (!b.apply) return res.json({ preview: true, ...summary });

  // ── Apply ──
  const now = (await get("SELECT datetime('now') AS n")).n;
  const domainVotes = people.reduce((m, p) => { const d = String(p.email || '').split('@')[1]; if (d) m[d.toLowerCase()] = (m[d.toLowerCase()] || 0) + 1; return m; }, {});
  const domain = Object.entries(domainVotes).sort((x, y) => y[1] - x[1])[0]?.[0] || 'hayat.com.tr';
  const adSet = (r) => [r.sam, r.manager, r.ou, r.lastLogon, r.never ? 1 : 0, now, r.resource ? 1 : 0, r.email || ''];
  const stmts = [];
  for (const m of plan.matched) {
    // Department / Employee ID of the AD list (an empty cell keeps what is there, e.g. from the Entra export).
    stmts.push({ sql: `UPDATE personnel SET ad_sam = ?, ad_manager = ?, ad_ou = ?, ad_last_logon = ?, ad_never_logon = ?, ad_seen_at = ?, ad_resource = ?, ad_email = ?,
                         ad_department = CASE WHEN ? <> '' THEN ? ELSE COALESCE(ad_department, '') END,
                         employee_id   = CASE WHEN ? <> '' THEN ? ELSE COALESCE(employee_id, '') END,
                         display_name = CASE WHEN COALESCE(display_name, '') = '' THEN ? ELSE display_name END WHERE id = ?`,
                 args: [...adSet(m.r), m.r.department || '', m.r.department || '', m.r.employeeId || '', m.r.employeeId || '', m.r.name, m.p.id] });
  }
  for (const m of toMerge) {
    // Keep the row that matches AD; take over what HR / IT filled on the double, then remove the double.
    const d = m.drop;
    stmts.push({ sql: `UPDATE personnel SET
          user_type    = CASE WHEN COALESCE(user_type, '') = '' THEN ? ELSE user_type END,
          leaving_date = CASE WHEN COALESCE(leaving_date, '') = '' THEN ? ELSE leaving_date END,
          department   = CASE WHEN COALESCE(department, '') = '' THEN ? ELSE department END,
          cost_center  = CASE WHEN COALESCE(cost_center, '') = '' THEN ? ELSE cost_center END,
          company_name = CASE WHEN COALESCE(company_name, '') = '' THEN ? ELSE company_name END,
          position     = CASE WHEN COALESCE(position, '') = '' THEN ? ELSE position END,
          touched = CASE WHEN touched = 1 OR ? = 1 THEN 1 ELSE 0 END, updated_at = datetime('now')
        WHERE id = ?`,
      args: [d.user_type || '', d.leaving_date || '', d.department || '', d.cost_center || '', d.company_name || '', d.position || '', d.touched ? 1 : 0, m.keep.id] });
    // The double's links follow the kept row: assets using its AD Name, devices pointing at it.
    const dropLocal = String(d.email || '').split('@')[0], keepLocal = String(m.keep.email || '').split('@')[0];
    if (dropLocal && keepLocal && dropLocal.toLowerCase() !== keepLocal.toLowerCase()) {
      stmts.push({ sql: 'UPDATE assets SET ad_name = ? WHERE deleted_at IS NULL AND LOWER(ad_name) = LOWER(?)', args: [keepLocal, dropLocal] });
    }
    stmts.push({ sql: 'UPDATE devices SET person_id = ? WHERE person_id = ?', args: [m.keep.id, d.id] });
    stmts.push({ sql: 'DELETE FROM personnel WHERE id = ?', args: [d.id] });
  }
  for (const f of toAdd) {
    const email = `${f.sam}@${domain}`;
    stmts.push({ sql: `INSERT INTO personnel (country, display_name, email, user_type, status, company_name, position, leaving_date,
                         ad_sam, ad_manager, ad_ou, ad_last_logon, ad_never_logon, ad_seen_at, ad_resource, ad_email, ad_department, employee_id)
                       SELECT ?, ?, ?, '', 'Active', '', '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                        WHERE NOT EXISTS (SELECT 1 FROM personnel WHERE LOWER(email) = LOWER(?))`,
                 args: [f.country || 'Unknown', f.name, email, ...adSet(f), f.department || '', f.employeeId || '', email] });
  }
  try { await batch(stmts, 100); }
  catch (e) { console.error('[ad-import]', e); return res.status(500).json({ error: `AD upload failed: ${errorText(e)} — run it again, it is safe to repeat.` }); }
  await setMeta('ad_last_import', now);
  await setMeta('ad_import_countries', JSON.stringify(plan.covered));
  resetCountryCache();
  const msg = `${req.user.full_name} uploaded the AD user list: ${plan.matched.length} matched, ${toAdd.length} added, `
    + `${toMerge.length} doubles merged (${plan.resources.length} resource accounts in the file), ${plan.notInAd.length} people not in AD.`;
  await audit(req.user, 'PERSONNEL', null, msg);
  await notify({ audience: 'all', scope: 'personnel', message: msg });
  if (summary.deletedInAd.length || summary.goneNotDeleted.length) {
    await notify({ audience: 'IT', scope: 'personnel', level: 'warning',
      message: `App vs AD after the AD upload: ${summary.deletedInAd.length} "Deleted" here but the AD account is still there`
        + `${summary.deletedInAd.length ? ` (${summary.deletedInAd.slice(0, 8).map(p => p.name).join(', ')}${summary.deletedInAd.length > 8 ? ' …' : ''})` : ''}; `
        + `${summary.goneNotDeleted.length} already removed from AD but not "Deleted" here yet. Users → Status filter shows them.` });
  }
  res.json({ applied: true, ...summary, added: toAdd.length, merged: toMerge.length });
}));

// ── PUT /api/personnel/:id — edit a record (IT admin only) ────────────────────
router.put('/:id', wrap(async (req, res) => {
  if (!isITAdmin(req.user)) return res.status(403).json({ error: 'Only an IT admin can edit User Inventory records' });
  const row = await get('SELECT * FROM personnel WHERE id = ?', [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Person not found' });
  if (!inScope(req, row.country)) return res.status(403).json({ error: 'Not in your region' });

  const sets = [];
  const params = [];
  const effectiveType = ('user_type' in req.body) ? (req.body.user_type || '') : row.user_type;

  if ('user_type' in req.body) {
    const ut = req.body.user_type || '';
    if (!USER_TYPES.includes(ut)) return res.status(400).json({ error: 'Invalid user type' });
    sets.push('user_type = ?'); params.push(ut);
  }
  if ('leaving_date' in req.body) {
    const ld = req.body.leaving_date || '';
    if (ld && !effectiveType) return res.status(400).json({ error: 'Set User Type before the leaving date' });
    sets.push('leaving_date = ?'); params.push(ld);
  }
  if ('status' in req.body) {
    const st = normStatus(req.body.status);
    if (!st) return res.status(400).json({ error: 'Invalid status' });
    // Status is set manually only — no preconditions, no auto-transition.
    sets.push('status = ?'); params.push(st);
    sets.push("status_changed_at = datetime('now')");
  }
  if ('jira_link' in req.body) {
    // The Jira ticket of a "Deleted Jira ticket" person: a web link only (never javascript: or other schemes).
    const link = String(req.body.jira_link || '').trim().slice(0, 500);
    if (link && !/^https?:\/\/[^\s"'<>]+$/i.test(link)) return res.status(400).json({ error: 'Paste the full ticket link (https://…)' });
    sets.push('jira_link = ?'); params.push(link);
  }
  if ('department' in req.body)  { sets.push('department = ?');  params.push(req.body.department || ''); }
  if ('cost_center' in req.body) { sets.push('cost_center = ?'); params.push(req.body.cost_center || ''); }

  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });

  sets.push('touched = 1');                 // mark edited → import won't overwrite it
  sets.push("updated_at = datetime('now')");
  await run(`UPDATE personnel SET ${sets.join(', ')} WHERE id = ?`, [...params, req.params.id]);

  const updated = await get('SELECT * FROM personnel WHERE id = ?', [req.params.id]);
  const what = DIFF.line(row, updated, { labels: DIFF.PERSON_LABELS, skip: ['touched'] });
  await audit(req.user, 'PERSONNEL', updated.id, `Updated personnel "${updated.display_name}" (${updated.country})${what ? ` — ${what}` : ''}`);
  await notify({ audience: 'all', country: updated.country, scope: 'personnel', level: 'info',
    message: `${req.user.full_name} updated ${updated.display_name} [${updated.country}] in User Inventory.` });
  res.json(updated);
}));

module.exports = router;
// Shared with Reports (User activity report): the same "Needs check" rules.
module.exports.peopleChecks = { AD_COND, INTUNE_LAST_SQL, ENTRA_LAST_SQL };
