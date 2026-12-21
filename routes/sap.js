/* SAP mapping (IT admins) — the accounting file against the IT assets. lib/sap-accounting.js does the matching.
   GET  /api/sap/mapping            the stored accounting file (table sap_assets) vs the app now → { last, counts, rows }
   GET  /api/sap/mapping.xlsx       the same as Excel (one sheet per kind)
   POST /api/sap/preview  { xlsx_base64, name }                 a new file vs the app — nothing saved
   POST /api/sap/apply    { xlsx_base64, name, fillDates, useSapDates, links: [{ asset_id, s4 }] }
        stores the file as the current SAP list, writes the SAP fields (SAP Description, SAP Cost Center, SAP purchase
        date, currency, quantity) on every matched asset, fills / replaces purchase dates as chosen, links the
        ticked suggestions (Asset S4 set). Audit-logged. */
const express = require('express');
const ExcelJS = require('exceljs');
const { all, get, run, batch, audit, getMeta, setMeta } = require('../db/database');
const { requireAuth, isITAdmin } = require('../middleware/auth');
const { countrySql, inScope, scopeList } = require('../lib/scope');
const Sap = require('../lib/sap-accounting');

const router = express.Router();
router.use(requireAuth);
router.use((req, res, next) => (isITAdmin(req.user) ? next() : res.status(403).json({ error: 'IT admin only' })));
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const LAST_KEY = 'sap_accounting_last';
const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

async function appRecords(req) {
  const cs = countrySql(req, 'country');
  const w = cs.clause ? ` AND ${cs.clause}` : '';
  const assets = await all(`SELECT * FROM assets WHERE deleted_at IS NULL${w} ORDER BY id`, cs.params);
  const servers = await all(`SELECT id, hostname, brand_model, category, serial_no, asset_code, country FROM servers WHERE deleted_at IS NULL${w}`, cs.params);
  return { assets, servers };
}
// Country scope: an IT admin limited to some countries sees, imports and changes only those countries' SAP rows;
// an upload replaces only those countries (the other countries' rows stay as they are).
async function storedSap(req) {
  return (await all('SELECT * FROM sap_assets ORDER BY s4')).filter(r => inScope(req, r.country)).map(r => {
    let lines = []; try { lines = JSON.parse(r.lines || '[]'); } catch { /* ignore */ }
    return { s4: r.s4, description: r.description, lines, purchase_date: r.purchase_date, currency: r.currency, cost_center: r.cost_center,
      quantity: Number(r.quantity) || 1, country: r.country };
  });
}
async function ignoredMap() {
  const k = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();
  return new Map((await all('SELECT * FROM sap_ignored')).map(r => [k(r.s4), r]));
}
async function lastImport() { try { const v = await getMeta(LAST_KEY); return v ? JSON.parse(v) : null; } catch { return null; } }
function readBody(req) {
  const b64 = req.body && req.body.xlsx_base64;
  if (!b64) { const e = new Error('No file'); e.status = 400; throw e; }
  let f;
  try { f = Sap.readFile(Buffer.from(b64, 'base64')); } catch { const e = new Error('Could not read the Excel file'); e.status = 400; throw e; }
  if (!f || !f.records.length) { const e = new Error('No rows found — the file needs a header "Asset S4 (main code)"'); e.status = 400; throw e; }
  if (scopeList(req)) {
    f.records = f.records.filter(r => r.country && inScope(req, r.country));
    if (!f.records.length) { const e = new Error('No rows of your countries in this file'); e.status = 400; throw e; }
  }
  return f;
}
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });

router.get('/mapping', wrap(async (req, res) => {
  const sap = await storedSap(req);
  const { assets, servers } = await appRecords(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ last: await lastImport(), ...(sap.length ? Sap.compare(sap, assets, servers, await ignoredMap()) : { rows: [], counts: null, countries: [] }) });
}));

router.post('/preview', wrap(async (req, res) => {
  let f; try { f = readBody(req); } catch (e) { return fail(res, e); }
  const { assets, servers } = await appRecords(req);
  res.json({ file: { name: String(req.body.name || ''), sheet: f.sheet, lines: f.lines, records: f.records.length }, last: await lastImport(),
    ...Sap.compare(f.records, assets, servers, await ignoredMap()) });
}));

router.post('/apply', wrap(async (req, res) => {
  let f; try { f = readBody(req); } catch (e) { return fail(res, e); }
  const { assets, servers } = await appRecords(req);
  const at = nowSql(), by = req.user.full_name || req.user.username;
  const sapBy = new Map(f.records.map(r => [r.s4.toUpperCase(), r]));
  const stmts = [];
  // 1) The file becomes the current SAP list.
  const list = scopeList(req);
  stmts.push(list ? { sql: `DELETE FROM sap_assets WHERE country IN (${list.map(() => '?').join(', ')})`, args: list }
    : { sql: 'DELETE FROM sap_assets', args: [] });
  for (const r of f.records) stmts.push({ sql: `INSERT INTO sap_assets (s4, description, lines, purchase_date, currency, cost_center, quantity, country, imported_at, imported_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, args: [r.s4, r.description, JSON.stringify(r.lines), r.purchase_date, r.currency, r.cost_center, r.quantity, r.country, at, by] });
  // 2) Links ticked in the preview: the app asset gets the S4 code (only free assets, only codes of the file).
  const assetById = new Map(assets.map(a => [a.id, a]));
  let linked = 0;
  for (const l of Array.isArray(req.body.links) ? req.body.links.slice(0, 2000) : []) {
    const a = assetById.get(Number(l.asset_id)), r = sapBy.get(String(l.s4 || '').trim().toUpperCase());
    if (!a || !r) continue;
    a.asset_s4 = r.s4; linked++;
    stmts.push({ sql: `UPDATE assets SET asset_s4 = ?, history_usage = TRIM(COALESCE(history_usage, '') || ?, char(10) || ' ') WHERE id = ?`,
      args: [r.s4, `\n${at.slice(0, 10)}: Asset S4 ${r.s4} linked from the SAP accounting file (${by})`, a.id] });
  }
  // 3) SAP fields on every asset whose S4 is in the file; purchase dates as chosen.
  let written = 0, datesFilled = 0, datesReplaced = 0;
  for (const a of assets) {
    const r = sapBy.get(String(a.asset_s4 || '').trim().toUpperCase());
    if (!r) continue;
    let date = a.purchase_date || '';
    if (r.purchase_date && !String(date).trim() && req.body.fillDates) { date = r.purchase_date; datesFilled++; }
    else if (r.purchase_date && String(date).trim() && String(date).trim() !== r.purchase_date && req.body.useSapDates) { date = r.purchase_date; datesReplaced++; }
    stmts.push({ sql: `UPDATE assets SET sap_description = ?, sap_cost_center = ?, sap_purchase_date = ?, sap_currency = ?, sap_quantity = ?, sap_synced_at = ?,
        purchase_date = ? WHERE id = ?`, args: [r.description, r.cost_center, r.purchase_date, r.currency, r.quantity, at, date, a.id] });
    written++;
  }
  // Assets whose S4 is no longer in SAP: the SAP fields are cleared (they would show an old SAP state).
  for (const a of assets) {
    if (a.sap_synced_at && !sapBy.has(String(a.asset_s4 || '').trim().toUpperCase())) {
      stmts.push({ sql: `UPDATE assets SET sap_description = '', sap_cost_center = '', sap_purchase_date = '', sap_currency = '', sap_quantity = NULL, sap_synced_at = '' WHERE id = ?`, args: [a.id] });
    }
  }
  await batch(stmts);
  const fresh = await appRecords(req);
  const result = Sap.compare(f.records, fresh.assets, fresh.servers, await ignoredMap());
  const last = { at, by, name: String(req.body.name || '').slice(0, 120), sheet: f.sheet, lines: f.lines, records: f.records.length,
    written, linked, datesFilled, datesReplaced, counts: result.counts };
  await setMeta(LAST_KEY, JSON.stringify(last));
  await audit(req.user, 'IMPORT', null, `SAP accounting file ${last.name || ''}: ${f.records.length} SAP assets · SAP fields on ${written} app assets · ${linked} linked · purchase dates ${datesFilled} filled, ${datesReplaced} replaced · ${result.counts.sapOnly} only in SAP · ${result.counts.notInSap} not in SAP`);
  res.json({ ok: true, last });
}));

// POST /api/sap/merge { drop, keep } — a record the first accounting import made (no serial / user) next to the real
// asset with the same S4: the real one gets the empty fields filled from it, the import-made one goes to the Recycle Bin.
router.post('/merge', wrap(async (req, res) => {
  const drop = await get('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL', [Number(req.body && req.body.drop)]);
  const keep = await get('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL', [Number(req.body && req.body.keep)]);
  if (!drop || !keep || drop.id === keep.id) return res.status(404).json({ error: 'Asset not found' });
  const cs = countrySql(req, 'country');
  if (cs.clause && Number((await get(`SELECT COUNT(*) AS n FROM assets WHERE id IN (?, ?) AND ${cs.clause}`, [drop.id, keep.id, ...cs.params])).n) !== 2) return res.status(403).json({ error: 'Not in your countries' });
  if (!drop.asset_s4 || String(drop.asset_s4).trim() !== String(keep.asset_s4 || '').trim()) return res.status(400).json({ error: 'The two assets do not have the same Asset S4' });
  if (!/Imported from Accounting/i.test(drop.history_usage || '') || drop.serial_no || drop.user_name) return res.status(400).json({ error: `#${drop.id} is not a record of the accounting import — merge by hand` });
  const FILL = ['asset_code', 'asset_description', 'cost_center', 'ecc_cc', 'cost_center_desc', 'purchase_date', 'cost', 'vendor', 'po_number', 'department',
    'sap_description', 'sap_cost_center', 'sap_purchase_date', 'sap_currency', 'sap_quantity', 'sap_synced_at'];
  const sets = FILL.filter(f => (keep[f] == null || String(keep[f]).trim() === '') && drop[f] != null && String(drop[f]).trim() !== '');
  const day = nowSql().slice(0, 10), by = req.user.full_name || req.user.username;
  const line = `${day}: merged with #${drop.id} (duplicate made by the accounting import, same S4 ${keep.asset_s4})${sets.length ? ' — filled ' + sets.join(', ') : ''} (${by})`;
  await batch([
    { sql: `UPDATE assets SET ${sets.map(f => `${f} = ?`).concat(["history_usage = TRIM(COALESCE(history_usage, '') || ?, char(10) || ' ')"]).join(', ')} WHERE id = ?`,
      args: [...sets.map(f => drop[f]), '\n' + line, keep.id] },
    { sql: "UPDATE assets SET deleted_at = datetime('now'), deleted_by = ?, history_usage = TRIM(COALESCE(history_usage, '') || ?, char(10) || ' ') WHERE id = ?",
      args: [req.user.username, `\n${day}: merged into #${keep.id} (duplicate of the same S4) (${by})`, drop.id] },
  ]);
  await audit(req.user, 'UPDATE', keep.id, `SAP mapping: asset #${drop.id} merged into #${keep.id} (same S4 ${keep.asset_s4}; #${drop.id} to the Recycle Bin)`);
  res.json({ ok: true, keep: keep.id, drop: drop.id, filled: sets });
}));


// ── "Only in SAP" rows: add to the app, link to an app asset, or remove from the mapping ──
async function sapRecord(req, s4) {
  const r = await get('SELECT * FROM sap_assets WHERE s4 = ?', [String(s4 || '').trim()]);
  if (!r) { const e = new Error('This S4 code is not in the current SAP list'); e.status = 404; throw e; }
  if (!inScope(req, r.country)) { const e = new Error('Not in your region'); e.status = 403; throw e; }
  return r;
}
// The S4 codes of a selection the user may change (scoped users: only SAP rows of their countries).
async function s4sInScope(req, s4s) {
  if (!scopeList(req)) return s4s;
  const out = [];
  for (const s4 of s4s) { const r = await get('SELECT country FROM sap_assets WHERE s4 = ?', [s4]); if (r && inScope(req, r.country)) out.push(s4); }
  return out;
}
const sapFields = (r, at) => [r.description, r.cost_center, r.purchase_date, r.currency, Number(r.quantity) || 1, at];
const SAP_SET = 'sap_description = ?, sap_cost_center = ?, sap_purchase_date = ?, sap_currency = ?, sap_quantity = ?, sap_synced_at = ?';

// POST /api/sap/add { s4, asset_type, brand_model, serial_no, computer_no, location, department, user_name, ad_name, status }
// → a new asset made through the normal Add (POST /api/assets as this user), with the S4 code and SAP's values.
router.post('/add', wrap(async (req, res) => {
  let r; try { r = await sapRecord(req, req.body && req.body.s4); } catch (e) { return fail(res, e); }
  if (await get("SELECT id FROM assets WHERE asset_s4 = ? AND deleted_at IS NULL", [r.s4])) return res.status(409).json({ error: `An asset with S4 ${r.s4} is already in the app` });
  const b = req.body || {}, s = (v) => String(v == null ? '' : v).trim().slice(0, 200);
  const at = nowSql(), by = req.user.full_name || req.user.username;
  const body = { country: r.country || 'Vietnam', asset_s4: r.s4, asset_description: r.description, cost_center: r.cost_center, purchase_date: r.purchase_date,
    asset_type: s(b.asset_type), brand_model: s(b.brand_model) || r.description, serial_no: s(b.serial_no), computer_no: s(b.computer_no),
    location: s(b.location), department: s(b.department), user_name: s(b.user_name), ad_name: s(b.ad_name),
    status: ['Active', 'Stock', 'Broken'].includes(b.status) ? b.status : 'Active' };
  const port = req.socket && req.socket.localPort ? req.socket.localPort : (process.env.PORT || 3000);
  const resp = await fetch(`http://127.0.0.1:${port}/api/assets`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: req.headers.cookie || '' }, body: JSON.stringify(body) });
  const j = await resp.json().catch(() => ({}));
  if (!resp.ok) return res.status(resp.status).json({ error: j.error || `Could not add (${resp.status})` });
  await run(`UPDATE assets SET ${SAP_SET}, history_usage = TRIM(COALESCE(history_usage, '') || ?, char(10) || ' ') WHERE id = ?`,
    [...sapFields(r, at), `\n${at.slice(0, 10)}: added from the SAP accounting file (S4 ${r.s4}) by ${by}`, j.id]);
  await audit(req.user, 'CREATE', j.id, `SAP mapping: asset #${j.id} added from the SAP accounting file (S4 ${r.s4} ${r.description})`);
  res.json({ ok: true, id: j.id });
}));

// POST /api/sap/link { s4, asset_id } — the app asset that is this SAP record gets the S4 code (and SAP's values).
router.post('/link', wrap(async (req, res) => {
  let r; try { r = await sapRecord(req, req.body && req.body.s4); } catch (e) { return fail(res, e); }
  const a = await get('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL', [Number(req.body && req.body.asset_id)]);
  if (!a) return res.status(404).json({ error: 'Asset not found' });
  const cs = countrySql(req, 'country');
  if (cs.clause && !(await get(`SELECT id FROM assets WHERE id = ? AND ${cs.clause}`, [a.id, ...cs.params]))) return res.status(403).json({ error: 'Not in your countries' });
  const old = String(a.asset_s4 || '').trim();
  if (old && old !== r.s4 && await get('SELECT s4 FROM sap_assets WHERE s4 = ?', [old])) {
    return res.status(409).json({ error: `Asset #${a.id} already has S4 ${old}, which SAP also has — check which one is right and change it by hand` });
  }
  const at = nowSql(), by = req.user.full_name || req.user.username;
  const line = `${at.slice(0, 10)}: Asset S4 ${old ? old + ' → ' : ''}${r.s4} linked from the SAP accounting file (${by})`;
  // Empty Purchase Date / Cost Center / Asset Description are filled from SAP; filled ones are kept.
  const fill = (col) => `${col} = CASE WHEN TRIM(COALESCE(${col}, '')) = '' THEN ? ELSE ${col} END`;
  await run(`UPDATE assets SET asset_s4 = ?, ${SAP_SET}, ${fill('purchase_date')}, ${fill('cost_center')}, ${fill('asset_description')},
      history_usage = TRIM(COALESCE(history_usage, '') || ?, char(10) || ' ') WHERE id = ?`,
    [r.s4, ...sapFields(r, at), r.purchase_date, r.cost_center, r.description, '\n' + line, a.id]);
  await audit(req.user, 'UPDATE', a.id, `SAP mapping: asset #${a.id} linked to S4 ${r.s4}${old ? ` (was ${old})` : ''}`);
  res.json({ ok: true, id: a.id });
}));

// POST /api/sap/ignore { s4s: [], reason } / POST /api/sap/unignore { s4s: [] } — out of / back into "Only in SAP".
router.post('/ignore', wrap(async (req, res) => {
  const s4s = await s4sInScope(req, (Array.isArray(req.body && req.body.s4s) ? req.body.s4s : []).map(v => String(v).trim()).filter(Boolean).slice(0, 2000));
  if (!s4s.length) return res.status(400).json({ error: 'Nothing selected' });
  const reason = String(req.body.reason || '').trim().slice(0, 200), at = nowSql(), by = req.user.full_name || req.user.username;
  const stmts = [];
  for (const s4 of s4s) {
    const r = await get('SELECT description FROM sap_assets WHERE s4 = ?', [s4]);
    stmts.push({ sql: `INSERT INTO sap_ignored (s4, description, reason, at, by_user) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(s4) DO UPDATE SET description = excluded.description, reason = excluded.reason, at = excluded.at, by_user = excluded.by_user`,
      args: [s4, r ? r.description : '', reason, at, by] });
  }
  await batch(stmts);
  await audit(req.user, 'UPDATE', null, `SAP mapping: removed from "Only in SAP" (SAP not changed): ${s4s.slice(0, 20).join(', ')}${s4s.length > 20 ? ` … (${s4s.length})` : ''}${reason ? ' — ' + reason : ''}`);
  res.json({ ok: true, removed: s4s.length });
}));
router.post('/unignore', wrap(async (req, res) => {
  const s4s = await s4sInScope(req, (Array.isArray(req.body && req.body.s4s) ? req.body.s4s : []).map(v => String(v).trim()).filter(Boolean).slice(0, 2000));
  if (!s4s.length) return res.status(400).json({ error: 'Nothing selected' });
  await batch(s4s.map(s4 => ({ sql: 'DELETE FROM sap_ignored WHERE s4 = ?', args: [s4] })));
  await audit(req.user, 'UPDATE', null, `SAP mapping: back in "Only in SAP": ${s4s.slice(0, 20).join(', ')}`);
  res.json({ ok: true });
}));

// ── Excel ───────────────────────────────────────────────────────────────────
const KINDS = [
  ['sapOnly', 'Only in SAP', 'In the accounting file, not in the app — add the asset or put the S4 code on it'],
  ['ignored', 'Removed (not IT)', '"Only in SAP" rows IT removed from the mapping — SAP is not changed'],
  ['suggest', 'Suggested links', 'Not in the app by S4, but the SAP description names an app asset (serial / PC no.)'],
  ['notInSap', 'Not in SAP', 'App asset with an S4 code SAP does not have — disposed in SAP, or a wrong code'],
  ['noS4', 'No S4 code', 'App asset without an S4 code'],
  ['matchDiff', 'Matched - differences', 'Same S4 — quantity, purchase date or cost center differ'],
  ['match', 'Matched', 'Same S4 in SAP and in the app'],
  ['server', 'Servers & network', 'S4 code is on a server / network device'],
];
router.get('/mapping.xlsx', wrap(async (req, res) => {
  const sap = await storedSap(req);
  if (!sap.length) return res.status(400).json({ error: 'No accounting file imported yet' });
  const { assets, servers } = await appRecords(req);
  const r = Sap.compare(sap, assets, servers, await ignoredMap()), last = await lastImport();
  const wb = new ExcelJS.Workbook(); wb.creator = 'Hayat IT Asset Management';
  const sum = wb.addWorksheet('Summary');
  sum.addRow(['SAP mapping — accounting file vs IT assets']).font = { bold: true, size: 14 };
  if (last) sum.addRow([`Accounting file: ${last.name || ''} · imported ${last.at} UTC by ${last.by} · ${last.records} SAP assets`]);
  sum.addRow([`Generated ${nowSql()} UTC by ${req.user.full_name || req.user.username}`]); sum.addRow([]);
  for (const [k, label, desc] of KINDS) sum.addRow([label, k === 'matchDiff' ? r.counts.matchDiff : r.counts[k], desc]);
  sum.getColumn(1).width = 26; sum.getColumn(2).width = 10; sum.getColumn(3).width = 90;
  const HEAD = ['Asset S4', 'Description SAP', 'SAP parts', 'Purchase Date SAP', 'Currency', 'Cost Center SAP', 'Quantity SAP', 'App #', 'Asset Code (ECC)',
    'App S4', 'Type', 'Brand / Model', 'Serial', 'PC No', 'User', 'Status', 'Country', 'Site', 'Purchase Date app', 'Cost Center app', 'Asset Description app', 'Note'];
  for (const [k, label] of KINDS) {
    const list = r.rows.filter(x => (k === 'matchDiff' ? x.kind === 'match' && x.diffs.length : k === 'match' ? x.kind === 'match' && !x.diffs.length : x.kind === k));
    const ws = wb.addWorksheet(label.slice(0, 31));
    ws.addRow(HEAD).font = { bold: true };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    for (const x of list) {
      const s = x.sap || {}, apps = (x.app && x.app.length) ? x.app : [null];
      const note = [x.ignored && `Removed ${x.ignored.at} by ${x.ignored.by}${x.ignored.reason ? ': ' + x.ignored.reason : ''}`, x.how, ...x.diffs.map(d => d.text), ...(x.servers || []).map(v => `Server #${v.id} ${v.hostname || v.model}`)].filter(Boolean).join('; ');
      for (const a of apps) ws.addRow([s.s4 || '', s.description || '', s.parts || '', s.purchase_date || '', s.currency || '', s.cost_center || '', s.quantity || '',
        a ? a.id : '', a ? a.asset_code : '', a ? a.asset_s4 : '', a ? a.type : '', a ? a.model : '', a ? a.serial : '', a ? a.pc : '', a ? a.user : '',
        a ? a.status : '', a ? a.country : '', a ? a.location : '', a ? a.purchase_date : '', a ? a.cost_center : '', a ? a.asset_description : '', note]);
    }
    ws.columns.forEach((c, i) => { c.width = [15, 44, 8, 13, 9, 14, 9, 7, 13, 15, 12, 24, 16, 13, 22, 9, 10, 9, 13, 13, 36, 60][i] || 12; });
    ws.views = [{ state: 'frozen', ySplit: 1 }]; ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: HEAD.length } };
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="sap-mapping-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}));

module.exports = router;
