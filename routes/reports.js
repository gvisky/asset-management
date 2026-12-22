const express = require('express');
const router = express.Router();
const { all, get, batch, getMeta, setMeta, audit } = require('../db/database');
const { buildExcelReport } = require('../lib/report-excel');
const { buildPdfReport } = require('../lib/report-pdf');
const D = require('../lib/report-dashboards');
const { buildHtmlReport } = require('../lib/report-html');
const { extraReports, ReportForbidden } = require('../lib/report-extra');
const { requireAuth, isITAdmin } = require('../middleware/auth');
const { ASSET_COLUMNS } = require('../lib/asset-columns');
const { PERSONNEL_COLUMNS } = require('../lib/personnel-columns');
const { PARTS, PART_WORD, CONDITION_LABEL, MODEL_PARTS, SHARED_PARTS, parseParts, conditionOf, computeSpares } = require('../lib/parts');
const { inScope } = require('../lib/scope');
const SnipeExport = require('../lib/snipeit-export');
const SnipeSync = require('../lib/snipeit-sync');
const SnipeApply = require('../lib/snipeit-apply');

router.use(requireAuth);
// HR-only users (no Asset Inventory access) can't use the asset reports/export.
router.use((req, res, next) => {
  if (req.user && req.user.asset_access === 0) return res.status(403).json({ error: 'No access' });
  next();
});
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const { scopeList, countrySql } = require('../lib/scope');

// Country clause for assets/personnel/maintenance (which all carry `country`).
function scoped(req, col = 'country') {
  const cs = countrySql(req, col);
  return cs.clause ? { clause: ` AND ${cs.clause}`, params: cs.params } : { clause: '', params: [] };
}

// Days since a date ('YYYY-MM-DD HH:MM' / ISO) → number, '' when none.
function daysSince(v) {
  const t = Date.parse(String(v || '').trim().replace(' ', 'T'));
  return Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : '';
}
const ISSUE_LABEL = { duplicate: 'Duplicate (same serial)', conflict: 'Two SAP assets, same serial', sap_desc: 'SAP description names another serial' };
const issuesOf = (v) => { try { const a = v ? JSON.parse(v) : []; return Array.isArray(a) ? a : []; } catch { return []; } };
const isTeam = (req, ...teams) => !!(req.user && teams.includes(req.user.team));
class Forbidden extends Error {}

// Each report returns { sheets: [{ name, rows }] }.
const REPORTS = {
  // Full Asset Inventory — every field we hold, keyed by ID so the file can be
  // edited and re-uploaded (POST /api/assets/import) to sync the database.
  async assets(req) {
    const sc = scoped(req);
    const raw = await all(
      `SELECT * FROM assets WHERE deleted_at IS NULL${sc.clause} ORDER BY country, cost_center, id`, sc.params);
    const rows = raw.map(r => {
      const o = {};
      for (const c of ASSET_COLUMNS) o[c.header] = r[c.field] == null ? '' : r[c.field];
      return o;
    });
    return { sheets: [{ name: 'Assets', rows }], dashboard: D.assets(raw, 'Asset Inventory') };
  },

  // Locked items — assets locked by a User Name / AD Name change (holder lock,
  // surfaced via 🕓 History Usage), with the key identifying info.
  async locked(req) {
    const sc = scoped(req);
    const rows = await all(
      `SELECT cost_center AS "Cost Center", department AS "Department", brand_model AS "Brand/Model",
              serial_no AS "Serial", asset_code AS "Asset Code (ECC)", asset_s4 AS "Asset S4",
              user_name AS "User Name", ad_name AS "AD Name", country AS "Country", status AS "Status"
         FROM assets WHERE deleted_at IS NULL AND user_locked = 1${sc.clause}
        ORDER BY cost_center, brand_model`, sc.params);
    return { sheets: [{ name: 'Locked Items', rows }], dashboard: D.locked(rows) };
  },

  // Full User Inventory — keyed by ID so it can be edited and re-uploaded
  // (POST /api/personnel/import-sync) to sync the personnel database.
  async users(req) {
    // Same rule as the User Inventory page / API: HR and IT members only (names, emails, employee IDs).
    if (!isTeam(req, 'IT', 'HR')) throw new Forbidden('The User Inventory report is for HR and IT members only');
    const sc = scoped(req);
    const raw = await all(
      `SELECT * FROM personnel WHERE 1=1${sc.clause} ORDER BY country, display_name COLLATE NOCASE`, sc.params);
    const rows = raw.map(r => {
      const o = {};
      for (const c of PERSONNEL_COLUMNS) o[c.header] = r[c.field] == null ? '' : r[c.field];
      return o;
    });
    const live = raw.filter(p => p.status !== 'deleted');
    const STATUS = { 'pending delete': 'Confirmed Delete', 'jira ticket': 'Deleted Jira ticket', 'deleted': 'Deleted' };
    rows.forEach((o, i) => { if (o.Status !== undefined) o.Status = STATUS[raw[i].status] || raw[i].status; });
    // Account deletion steps with their Jira ticket (status "Deleted Jira ticket" / "Deleted").
    const ADX = require('../lib/ad-check'), adCtx = await ADX.adContext();
    const steps = raw.filter(p => ['to be delete', 'pending delete', 'jira ticket', 'deleted'].includes(p.status)).map(p => { const c = ADX.adCheck(p, adCtx); return {
      'Person': p.display_name, 'Email': p.email, 'Country': p.country, 'Step': STATUS[p.status] || p.status, 'Since (UTC)': p.status_changed_at || '',
      'Leaving date': p.leaving_date || '', 'Jira ticket': p.jira_link || '',
      'AD (latest list)': c.ad === 'in' ? 'still there' : c.ad === 'gone' ? 'removed' : 'no AD list', 'App vs AD': c.text, 'To do': c.todo }; });
    return { sheets: [{ name: 'Users', rows }, { name: 'Account deletion', rows: steps }], dashboard: D.users(live, raw) };
  },

  async summary(req) {
    const sc = scoped(req);
    const sheets = [
      { name: 'By Status',   rows: await all(`SELECT status AS Status, COUNT(*) AS Count FROM assets WHERE deleted_at IS NULL${sc.clause} GROUP BY status ORDER BY Count DESC`, sc.params) },
      { name: 'By Location', rows: await all(`SELECT location AS Location, COUNT(*) AS Count FROM assets WHERE deleted_at IS NULL${sc.clause} GROUP BY location ORDER BY Count DESC`, sc.params) },
      { name: 'By Country',  rows: await all(`SELECT country AS Country, COUNT(*) AS Count FROM assets WHERE deleted_at IS NULL${sc.clause} GROUP BY country ORDER BY Count DESC`, sc.params) },
      { name: 'By Cost Center', rows: await all(
          `SELECT cost_center AS "Cost Center", MAX(cost_center_desc) AS "Description", COUNT(*) AS Count
             FROM assets WHERE deleted_at IS NULL AND cost_center <> ''${sc.clause}
            GROUP BY cost_center ORDER BY Count DESC`, sc.params) },
      { name: 'By Asset Type', rows: await all(
          `SELECT asset_type AS "Asset Type", COUNT(*) AS Count
             FROM assets WHERE deleted_at IS NULL AND asset_type <> ''${sc.clause}
            GROUP BY asset_type ORDER BY Count DESC`, sc.params) },
    ];
    const raw = await all(`SELECT * FROM assets WHERE deleted_at IS NULL${sc.clause}`, sc.params);
    return { sheets, dashboard: D.assets(raw, 'Asset Summary') };
  },

  async offboarding(req) {
    if (!isTeam(req, 'IT', 'HR')) throw new Forbidden('The offboarding report is for HR and IT members only');
    const cond = ["p.leaving_date <> ''", 'a.deleted_at IS NULL'];
    const params = [];
    for (const col of ['p.country', 'a.country']) {
      const cs = countrySql(req, col);
      if (cs.clause) { cond.push(cs.clause); params.push(...cs.params); }
    }
    const rows = await all(
      `SELECT p.display_name AS "Person", p.email AS "Email", p.leaving_date AS "Leaving Date",
              p.country AS "Country", a.asset_code AS "Asset Code", a.brand_model AS "Brand/Model",
              a.location AS "Location", a.status AS "Status"
         FROM personnel p
         JOIN assets a ON a.user_name = p.display_name COLLATE NOCASE OR a.ad_name = p.display_name COLLATE NOCASE
        WHERE ${cond.join(' AND ')} ORDER BY p.leaving_date, p.display_name`, params);
    return { sheets: [{ name: 'Offboarding', rows }], dashboard: D.offboarding(rows) };
  },

  async licenses(req) {
    const list = scopeList(req);
    const used = `(SELECT COUNT(*) FROM license_assignments la WHERE la.license_id = l.id AND la.released_at IS NULL)`;
    let where = '';
    const params = [];
    const want = req.query.country;
    if (want && (!list || list.includes(want) || want === 'Global')) { where = 'WHERE country = ?'; params.push(want); }
    else if (list) { where = `WHERE (country = 'Global' OR country IN (${list.map(() => '?').join(', ')}))`; params.push(...list); }
    const rows = await all(
      `SELECT name AS "Name", vendor AS "Vendor", type AS "Type", ${used} AS "Seats Used",
              total_seats AS "Total Seats", renewal_date AS "Renewal", cost AS "Cost", country AS "Scope"
         FROM licenses l ${where} ORDER BY name COLLATE NOCASE`, params);
    return { sheets: [{ name: 'Licenses', rows }], dashboard: D.licenses(rows) };
  },

  async servers(req) {
    const sc = scoped(req);
    const rows = await all(
      `SELECT asset_code AS "Asset Code", hostname AS "Hostname", brand_model AS "Brand/Model",
              ip_address AS "IP", os AS "OS", role AS "Role", cpu AS "CPU", ram AS "RAM",
              storage AS "Storage", country AS "Country", location AS "Location", status AS "Status",
              vendor AS "Vendor", warranty_expiry AS "Warranty Expiry", purchase_date AS "Purchase Date",
              cost AS "Cost", po_number AS "PO Number"
         FROM servers WHERE deleted_at IS NULL${sc.clause} ORDER BY country, id`, sc.params);
    return { sheets: [{ name: 'Servers', rows }], dashboard: D.servers(rows) };
  },

  async maintenance(req) {
    const sc = scoped(req, 'm.country');
    const rows = await all(
      `SELECT m.asset_type AS "Item Type",
              CASE WHEN m.asset_type = 'server'
                   THEN COALESCE(NULLIF(s.asset_code,''), s.hostname, s.brand_model)
                   ELSE COALESCE(NULLIF(a.asset_code,''), a.brand_model) END AS "Item",
              m.type AS "Type", m.description AS "Description", m.vendor AS "Vendor", m.cost AS "Cost",
              m.status AS "Status", m.reported_at AS "Reported", m.reported_by AS "By", m.country AS "Country"
         FROM maintenance_log m
         LEFT JOIN assets  a ON m.asset_type = 'asset'  AND a.id = m.asset_id
         LEFT JOIN servers s ON m.asset_type = 'server' AND s.id = m.asset_id
        WHERE m.status <> 'done'${sc.clause} ORDER BY m.reported_at DESC`, sc.params);
    return { sheets: [{ name: 'Open Maintenance', rows }], dashboard: D.maintenance(rows) };
  },

  // Intune + Entra devices of AD users (last Device Check upload) and the differences found with Asset Inventory.
  async devices(req) {
    const sc = scoped(req, 'd.country');
    const raw = await all(
      `SELECT d.*, p.display_name AS person_name, p.email AS person_email,
              a.asset_code AS a_code, a.asset_s4 AS a_s4, a.computer_no AS a_pc, a.status AS a_status
         FROM devices d
         LEFT JOIN personnel p ON p.id = d.person_id
         LEFT JOIN assets a ON a.id = d.asset_id AND a.deleted_at IS NULL
        WHERE 1=1${sc.clause} ORDER BY d.country, p.display_name COLLATE NOCASE, d.name`, sc.params);
    const devices = raw.map(d => {
      const iss = issuesOf(d.issues);
      return {
        'Device': d.name, 'User': d.person_name || d.user_name || '', 'User email / UPN': d.person_email || d.user_upn || '',
        'Country': d.country, 'OS': d.os, 'OS version': d.os_version, 'Manufacturer': d.manufacturer, 'Model': d.model,
        'Serial': d.serial_no, 'Ownership': d.ownership, 'Managed by': d.managed_by,
        'Compliance': d.compliance || (d.is_compliant === 1 ? 'Compliant' : d.is_compliant === 0 ? 'Noncompliant' : ''),
        'Last Intune check-in': d.last_checkin || '', 'Days since check-in': daysSince(d.last_checkin),
        'Last Entra sign-in': d.last_sign_in || '', 'In Intune': d.in_intune ? 'Yes' : 'No', 'In Entra': d.in_entra ? 'Yes' : 'No',
        'Asset ID': d.asset_id || '', 'Asset code (S4 / ECC)': d.a_s4 || d.a_code || '', 'Asset Computer No': d.a_pc || '', 'Asset status': d.a_status || '',
        'In Asset Inventory': d.asset_id ? 'Yes' : 'No', 'Differences': iss.length,
      };
    });
    const diffs = [];
    for (const d of raw) {
      for (const i of issuesOf(d.issues)) {
        diffs.push({ 'Device': d.name, 'User': d.person_name || d.user_upn || '', 'Country': d.country, 'Serial': d.serial_no,
          'Asset ID': d.asset_id || '', 'Check': ISSUE_LABEL[i.code] || i.text || i.code, 'Asset Inventory': i.asset || '', 'Intune / Entra': i.intune || '',
          'Details': i.text || '' });
      }
    }
    return { sheets: [{ name: 'Devices', rows: devices }, { name: 'Differences to check', rows: diffs }], dashboard: D.devices(devices, diffs) };
  },

  // People with their AD account, last AD logon, last Intune check-in / Entra sign-in, and why they need a check.
  async activity(req) {
    if (!isTeam(req, 'IT', 'HR')) throw new Forbidden('User activity is for HR and IT members only');
    const { AD_COND, INTUNE_LAST_SQL, ENTRA_LAST_SQL } = require('./personnel').peopleChecks;
    const sc = scoped(req, 'p.country');
    const flag = (k) => `CASE WHEN ${AD_COND[k]} THEN 1 ELSE 0 END AS f_${k}`;
    const raw = await all(
      `SELECT p.*, ${INTUNE_LAST_SQL} AS intune_last, ${ENTRA_LAST_SQL} AS entra_last,
              ${flag('missing')}, ${flag('stale')}, ${flag('never')}, ${flag('inactive')}
         FROM personnel p WHERE p.status <> 'deleted'${sc.clause}
        ORDER BY p.country, p.display_name COLLATE NOCASE`, sc.params);
    const rows = raw.map(p => {
      const res = p.ad_resource === 1;
      const reasons = res ? [] : [p.f_missing && 'Not in the last AD list', p.f_never && 'Never logged on (AD)',
        p.f_stale && 'AD logon 90+ days ago', p.f_inactive && 'No AD / Intune / Entra activity 90+ days'].filter(Boolean);
      const last = res ? '' : [p.ad_last_logon, p.intune_last, p.entra_last].filter(Boolean).sort().pop() || '';
      return {
        'ID': p.id, 'Name': p.display_name, 'Email': p.email, 'AD account': p.ad_sam || '', 'Country': p.country,
        'Position': p.position || '', 'Department': p.department || '', 'Status': p.status || '',
        'Account type': res ? 'Resource (shared mailbox / group)' : (p.ad_seen_at ? 'User' : 'Not in AD list'),
        'AD manager': p.ad_manager || '', 'AD OU': p.ad_ou || '',
        'AD last logon': res ? '' : (p.ad_never_logon ? 'never' : (p.ad_last_logon || '')),
        'Intune last check-in': res ? '' : (p.intune_last || ''), 'Entra last sign-in': res ? '' : (p.entra_last || ''),
        'Last seen (any)': last, 'Days since last seen': last ? daysSince(last) : '',
        'Needs check': reasons.join('; '),
      };
    });
    const needs = rows.filter(r => r['Needs check']);
    return { sheets: [{ name: 'Needs check', rows: needs }, { name: 'All people', rows }], dashboard: D.activity(rows, needs) };
  },

  // Broken + Stock devices, the parts check of broken laptops, and the spare-part stock.
  async broken(req) {
    const sc = scoped(req);
    const raw = await all(
      `SELECT * FROM assets WHERE deleted_at IS NULL AND status IN ('Broken', 'Stock')${sc.clause}
        ORDER BY CASE status WHEN 'Broken' THEN 0 ELSE 1 END, asset_type, brand_model, id`, sc.params);
    const devices = raw.map(a => {
      const p = parseParts(a.parts);
      const cond = conditionOf(a);
      const o = { 'ID': a.id, 'Status': a.status, 'Type': a.asset_type, 'Brand/Model': a.brand_model, 'Serial': a.serial_no,
        'Asset S4': a.asset_s4, 'Asset Code (ECC)': a.asset_code, 'Computer No': a.computer_no, 'Country': a.country,
        'Location': a.location, 'Department': a.department, 'User Name': a.user_name, 'Purchase date': a.purchase_date,
        'Condition': CONDITION_LABEL[cond] || '' };
      for (const [k, n] of PARTS) o[n] = cond ? (p.total ? 'broken' : PART_WORD[p[k] || '']) : '';
      Object.assign(o, { 'Parts note': p.note || '', 'Parts checked by': p.checked_by || '', 'Parts checked at (UTC)': p.checked_at || '',
        'Remark': a.remark || '' });
      return o;
    });
    const laptops = raw.filter(a => a.status === 'Broken' && String(a.asset_type || '').toLowerCase() === 'laptop');
    const sp = computeSpares(laptops);
    const order = [...MODEL_PARTS, ...SHARED_PARTS];
    const byModel = sp.models.map(m => {
      const o = { 'Model': m.model, 'Broken laptops (not total)': m.laptops.length };
      for (const k of order) o[sp.name[k] + (SHARED_PARTS.includes(k) ? ' (any laptop)' : '')] = m.counts[k].stock;
      return o;
    });
    const totals = sp.totals.map(t => ({ 'Part': t.partName, 'Fits': t.shared ? 'any laptop' : 'same model only', 'In stock': t.stock,
      'Confirmed usable': t.shared ? sp.shared[t.part].checked : sp.models.reduce((n, m) => n + m.counts[t.part].checked, 0),
      'Used as spare': t.shared ? sp.shared[t.part].used : sp.models.reduce((n, m) => n + m.counts[t.part].used, 0) }));
    totals.push({ 'Part': `From ${sp.laptops} broken laptops (${sp.totalBroken} total broken not counted)` });
    return { sheets: [{ name: 'Broken & Stock', rows: devices }, { name: 'Spare parts by model', rows: byModel }, { name: 'Spare parts total', rows: totals }], dashboard: D.broken(raw, laptops) };
  },

  // System Health: collectors, the latest status of each check, and recent status changes (IT team).
  async health(req) {
    if (!isTeam(req, 'IT')) throw new Forbidden('System Health is for the IT team');
    const want = req.query.country;
    const mine = (country) => (want ? country === want && inScope(req, country) : (country ? inScope(req, country) : !scopeList(req)));
    const collectors = (await all(`SELECT *, CAST((julianday('now') - julianday(last_seen_at)) * 86400 AS INTEGER) AS age_s
        FROM health_collectors ORDER BY country, site, name`)).filter(c => mine(c.country));
    const byId = new Map(collectors.map(c => [c.id, c]));
    const STALE = 180;
    const cols = collectors.map(c => ({ 'Collector': c.name, 'Site': c.site, 'Country': c.country,
      'State': c.revoked ? 'revoked' : (c.age_s != null && c.age_s <= STALE ? 'online' : 'offline'),
      'Last report (UTC)': c.last_seen_at || '', 'Last IP': c.last_ip || '', 'Version': c.version || '', 'Created by': c.created_by, 'Created (UTC)': c.created_at }));
    const checks = (await all(`SELECT *, CAST((julianday('now') - julianday(last_seen_at)) * 86400 AS INTEGER) AS age_s FROM health_checks ORDER BY name`))
      .filter(k => byId.has(k.collector_id))
      .map(k => { const c = byId.get(k.collector_id); return { 'Collector': c.name, 'Site': c.site, 'Country': c.country, 'Check': k.name,
        'Type': k.kind, 'Target': k.target, 'Status': (k.age_s == null || k.age_s > STALE) ? 'no data' : k.status, 'Summary': k.summary,
        'Latency (ms)': k.latency_ms == null ? '' : k.latency_ms, 'Status since (UTC)': k.status_since, 'Last report (UTC)': k.last_seen_at }; });
    const events = (await all('SELECT * FROM health_events ORDER BY id DESC LIMIT 3000')).filter(e => byId.has(e.collector_id))
      .map(e => ({ 'When (UTC)': e.created_at || '', 'Collector': byId.get(e.collector_id).name, 'Country': byId.get(e.collector_id).country, 'Check': e.name,
        'From': e.from_status, 'To': e.to_status, 'Summary': e.summary }));
    return { sheets: [{ name: 'Checks', rows: checks }, { name: 'Collectors', rows: cols }, { name: 'Status changes', rows: events }], dashboard: D.health(checks, cols, events) };
  },

  async warranty(req) {
    const sc = scoped(req);
    const assets = await all(
      `SELECT asset_code AS "Asset Code", brand_model AS "Brand/Model", country AS "Country",
              location AS "Location", vendor AS "Vendor", warranty_expiry AS "Warranty Expiry", status AS "Status"
         FROM assets
        WHERE deleted_at IS NULL AND warranty_expiry <> ''
          AND date(warranty_expiry) <= date('now','+90 days')${sc.clause}
        ORDER BY warranty_expiry`, sc.params);
    const servers = await all(
      `SELECT asset_code AS "Asset Code", hostname AS "Hostname", brand_model AS "Brand/Model",
              country AS "Country", location AS "Location", vendor AS "Vendor",
              warranty_expiry AS "Warranty Expiry", status AS "Status"
         FROM servers
        WHERE deleted_at IS NULL AND warranty_expiry <> ''
          AND date(warranty_expiry) <= date('now','+90 days')${sc.clause}
        ORDER BY warranty_expiry`, sc.params);
    return { sheets: [{ name: 'Assets', rows: assets }, { name: 'Servers', rows: servers }], dashboard: D.warranty(assets, servers) };
  },
};

// ── GET /api/reports/:name(.xlsx|.pdf) — download (region/role scoped) ─────────
// Excel: "Dashboard" sheet (key numbers, summary tables, charts) + the raw data sheets.
// PDF (?format=pdf or name.pdf): the Dashboard only.
function reportMeta(req) {
  const list = scopeList(req);
  const generated = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' (UTC+7)';
  return { generated, by: req.user && (req.user.full_name || req.user.username), scope: list ? `Countries: ${list.join(', ')}` : 'All countries' };
}
// ── GET /api/reports/snipeit-export.xlsx | .csv — our assets in the Hayat Snipe-IT draft layout ──
// xlsx: "Snipe-IT draft" (category heading rows, like the draft file) + "Import (flat)" + "Check" (what to fix first).
// csv: the flat rows only, for Snipe-IT → Admin → Import. POST .xlsx { xlsx_base64 } = merged with the old draft
// (column A "Source": Old + our system / Old only / Our system). Country scope as every other report. See lib/snipeit-export.js.
// Snipe-IT list, reports, check and upload: IT admins only.
const snipeAdmin = (req, res, next) => (isITAdmin(req.user) ? next() : res.status(403).json({ error: 'IT admin only' }));
// The records that belong in Snipe-IT (lib/snipeit-export.js assetInSnipe / serverInSnipe), built into the 18 columns.
// Taken out of the Snipe-IT list (🗑 on the list): { keys: Set('asset:1', …), tags: Set(asset numbers), list }
async function snipeExcluded() {
  const list = await all('SELECT key, tags, label, country, at, by_user FROM snipeit_excluded ORDER BY at DESC');
  const tags = new Set();
  for (const x of list) { try { JSON.parse(x.tags || '[]').forEach(t => { const k = SnipeExport.normTag(t); if (k) tags.add(k); }); } catch { /* ignore */ } }
  return { keys: new Set(list.map(x => x.key)), tags, list };
}
async function snipeRecords(req) {
  const sc = scoped(req);
  const ex = await snipeExcluded();
  const assets = (await all(`SELECT * FROM assets WHERE deleted_at IS NULL${sc.clause} ORDER BY country, cost_center, id`, sc.params))
    .filter(a => SnipeExport.assetInSnipe(a) && !ex.keys.has(`asset:${a.id}`));
  const servers = (await all(`SELECT * FROM servers WHERE deleted_at IS NULL${sc.clause} ORDER BY country, category, id`, sc.params))
    .filter(v => SnipeExport.serverInSnipe(v) && !ex.keys.has(`server:${v.id}`));
  return { assets, servers, excluded: ex };
}
async function snipeData(req) {
  const { assets, servers, excluded } = await snipeRecords(req);
  const people = await all("SELECT display_name, email, employee_id, ad_sam, ad_email FROM personnel WHERE COALESCE(employee_id, '') <> ''");
  const data = SnipeExport.build(assets, people, servers);
  data.excluded = excluded;
  return data;
}
// Old draft rows of a record taken out of the list must not come back as "Old only".
const keepOld = (rows, excluded) => (excluded && excluded.tags.size ? rows.filter(o => !excluded.tags.has(SnipeExport.normTag(o[0]))) : rows);
async function snipeitExport(req, res, kind) {
  let data = await snipeData(req);
  if (req.method === 'POST') {   // with the old draft: one row per asset, column A says where it comes from
    const b64 = req.body && req.body.xlsx_base64;
    if (!b64) return res.status(400).json({ error: 'No file' });
    let old;
    try { old = SnipeExport.readOld(Buffer.from(b64, 'base64')); } catch { return res.status(400).json({ error: 'Could not read the Excel file' }); }
    if (!old.length) return res.status(400).json({ error: 'No rows found — the file needs a header row with "Asset Number(SAP)"' });
    // The IT team's upload is kept on the server: the "Snipe-IT upload file" report merges it every time.
    if (isTeam(req, 'IT')) {
      await setMeta(DRAFT_KEY, JSON.stringify({ name: String(req.body.name || 'old draft.xlsx').slice(0, 120), at: reportMeta(req).generated,
        by: req.user.full_name || req.user.username, rows: old }));
      await audit(req.user, 'IMPORT', null, `Snipe-IT old draft kept for the upload file (${old.length} rows)`);
    }
    data = SnipeExport.merge(data, keepOld(scopeOld(req, old), data.excluded));
  }
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (kind === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="snipeit-import-${stamp}.csv"`);
    return res.send(SnipeExport.csv(data));
  }
  const buf = await SnipeExport.xlsx(data, reportMeta(req));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="snipeit-${data.merged ? 'old-and-ours' : 'draft'}-${stamp}.xlsx"`);
  res.send(Buffer.from(buf));
}
router.get('/snipeit-export.xlsx', snipeAdmin, wrap((req, res) => snipeitExport(req, res, 'xlsx')));

// ── Snipe-IT upload file: our assets + the kept old draft, merged, in the 18 columns only (one row per asset) ──
//   GET /api/reports/snipeit-upload.csv | .xlsx   (xlsx: upload sheet + "Not in upload" + "How to upload")
//   GET /api/reports/snipeit-upload/info          → { draft: { name, at, by, rows } | null }
//   DELETE /api/reports/snipeit-upload/draft      (IT team) forget the old draft
const DRAFT_KEY = 'snipeit_old_draft';
async function keptDraft() { try { const v = await getMeta(DRAFT_KEY); return v ? JSON.parse(v) : null; } catch { return null; } }
// Old rows of the countries this user may see (by Company "Hayat <country>"); everyone with all countries gets all rows.
function scopeOld(req, rows) {
  const list = scopeList(req);
  if (!list) return rows;
  return rows.filter(r => list.some(c => String(r[15] || '').toLowerCase().includes(String(c).toLowerCase())));
}
router.get('/snipeit-upload/info', snipeAdmin, wrap(async (req, res) => {
  const d = await keptDraft();
  res.json({ draft: d ? { name: d.name, at: d.at, by: d.by, rows: (d.rows || []).length } : null, canClear: isTeam(req, 'IT') });
}));
router.delete('/snipeit-upload/draft', snipeAdmin, wrap(async (req, res) => {
  if (!isTeam(req, 'IT')) return res.status(403).json({ error: 'IT team only' });
  await setMeta(DRAFT_KEY, '');
  await audit(req.user, 'DELETE', null, 'Snipe-IT old draft removed from the upload file');
  res.json({ ok: true });
}));
// The rows of the upload file for this user (country scope): our assets + the kept old draft, merged.
async function currentUpload(req) {
  let data = await snipeData(req);
  const d = await keptDraft();
  const excluded = data.excluded;
  if (d && Array.isArray(d.rows) && d.rows.length) { data = SnipeExport.merge(data, keepOld(scopeOld(req, d.rows), excluded)); data.excluded = excluded; }
  return { up: SnipeExport.uploadRows(data), draft: d, data };
}
async function snipeitUpload(req, res, kind) {
  const { up, draft: d } = await currentUpload(req);
  // A download by the IT team is what goes into Snipe-IT: it becomes the Snipe-IT copy for "Check with Snipe-IT".
  if (isTeam(req, 'IT')) {
    const list = scopeList(req);
    await SnipeSync.recordExport(req.user, up.rows, kind, list ? list.join(', ') : 'All countries');
  }
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (kind === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="snipeit-upload-${stamp}.csv"`);
    return res.send(SnipeExport.csvRows(up.rows));
  }
  const buf = await SnipeExport.uploadXlsx(up, reportMeta(req), d && d.rows ? { name: d.name, at: d.at, by: d.by, rows: d.rows.length } : null);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="snipeit-upload-${stamp}.xlsx"`);
  res.send(Buffer.from(buf));
}
router.get('/snipeit-upload.csv', snipeAdmin, wrap((req, res) => snipeitUpload(req, res, 'csv')));
router.get('/snipeit-upload.xlsx', snipeAdmin, wrap((req, res) => snipeitUpload(req, res, 'xlsx')));

// ── Update the app from an edited Snipe-IT upload file (IT team, admin / editor) — lib/snipeit-apply.js ──
//   POST /api/reports/snipeit-apply/preview { xlsx_base64 } → { sheet, items[] } (nothing saved)
//   POST /api/reports/snipeit-apply/apply   { items: [{ asset_id, fields: { field: value } }] } → saved one by one
//        through PUT /api/assets/:id as this user (same locks, history and audit as an edit by hand)
router.post('/snipeit-apply/preview', snipeAdmin, wrap(async (req, res) => {
  const b64 = req.body && req.body.xlsx_base64;
  if (!b64) return res.status(400).json({ error: 'No file' });
  let file;
  try { file = SnipeApply.readFile(Buffer.from(b64, 'base64')); } catch { return res.status(400).json({ error: 'Could not read the Excel file' }); }
  if (!file || !file.rows.length) return res.status(400).json({ error: 'No rows found — use the Excel of "Snipe-IT upload file" (sheet "Upload (check)")' });
  const { assets, servers } = await snipeRecords(req);
  const { up } = await currentUpload(req);
  const exportByKey = new Map(up.full.filter(r => r._id).map(r => [`${r._kind}:${r._id}`, r]));
  const items = SnipeApply.preview(file, assets, servers, exportByKey);
  res.json({ sheet: file.sheet, rows: file.rows.length, columns: file.columns, items });
}));
const APPLY_FIELDS = {
  asset: ['asset_code', 'asset_description', 'brand_model', 'asset_type', 'ad_name', 'user_name', 'serial_no', 'status',
    'cost_center', 'cost_center_desc', 'cost', 'purchase_date', 'country', 'vendor', 'location'],
  server: ['asset_code', 'hostname', 'brand_model', 'producer', 'category', 'serial_no', 'status', 'cost', 'purchase_date', 'country', 'vendor', 'location'],
};
router.post('/snipeit-apply/apply', snipeAdmin, wrap(async (req, res) => {
  const items = (Array.isArray(req.body && req.body.items) ? req.body.items : []).slice(0, 3000);
  if (!items.length) return res.status(400).json({ error: 'Nothing selected' });
  const port = req.socket && req.socket.localPort ? req.socket.localPort : (process.env.PORT || 3000);
  const results = [];
  for (const it of items) {
    const kind = it.kind === 'server' ? 'server' : 'asset', id = Number(it.id), key = `${kind}:${id}`;
    const table = kind === 'server' ? 'servers' : 'assets';
    const rec = id ? await get(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`, [id]) : null;
    if (!rec) { results.push({ key, ok: false, error: 'Record not found' }); continue; }
    // Assets: the asset edit expects the whole record; servers: only the changed fields.
    const body = kind === 'asset' ? { ...rec } : {};
    for (const [k, v] of Object.entries(it.fields || {})) if (APPLY_FIELDS[kind].includes(k)) body[k] = String(v == null ? '' : v);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/${table}/${id}`, { method: 'PUT',
        headers: { 'Content-Type': 'application/json', cookie: req.headers.cookie || '' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      results.push(r.ok ? { key, ok: true } : { key, ok: false, error: j.error || `Error ${r.status}` });
    } catch (e) { results.push({ key, ok: false, error: e.message }); }
  }
  const ok = results.filter(r => r.ok).length;
  await audit(req.user, 'IMPORT', null, `Assets / servers updated from an edited Snipe-IT upload file: ${ok} saved, ${results.length - ok} not saved`);
  res.json({ saved: ok, failed: results.length - ok, results });
}));

// ── Check with Snipe-IT (IT team): the app now vs the last exported upload file (lib/snipeit-sync.js) ──
//   GET  /api/reports/snipeit-check            → { lastExport, counts, changes[] }
//   POST /api/reports/snipeit-check/confirm { tags: [] }  "Snipe-IT updated" → those rows stop showing
router.get('/snipeit-check', snipeAdmin, wrap(async (req, res) => {
  const { up } = await currentUpload(req);
  const r = await SnipeSync.compare(up, scopeList(req));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...r, untagged: up.left.length });
}));
router.post('/snipeit-check/confirm', snipeAdmin, wrap(async (req, res) => {
  const tags = Array.isArray(req.body && req.body.tags) ? req.body.tags.slice(0, 5000) : [];
  if (!tags.length) return res.status(400).json({ error: 'Nothing selected' });
  const { up } = await currentUpload(req);
  const n = await SnipeSync.confirm(req.user, tags, up, scopeList(req));
  res.json({ ok: true, confirmed: n });
}));
// ── GET /api/reports/snipeit-list — the Snipe-IT list (Assets → "Snipe-IT list", IT admins) ──
// Every row of the Snipe-IT upload file (Vietnam assets with an asset code, all Thailand / Malaysia assets, IT servers
// & network devices — not OT — plus the kept old draft), with where it stands against Snipe-IT:
//   same (as the last export / confirmation) · changed · new (not in Snipe-IT yet) · nonum (not in the upload: no
//   asset number or a duplicate one) · noexport (no export recorded yet). gone = in Snipe-IT, no longer in the app.
router.get('/snipeit-list', snipeAdmin, wrap(async (req, res) => {
  const { up, draft, data } = await currentUpload(req);
  const r = await SnipeSync.compare(up, scopeList(req));
  const ids = (k) => data.flat.filter(x => x._kind === k).map(x => x._id);
  const byIds = async (table, list) => {
    const m = new Map();
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500);
      if (part.length) (await all(`SELECT * FROM ${table} WHERE id IN (${part.map(() => '?').join(',')})`, part)).forEach(x => m.set(x.id, x));
    }
    return m;
  };
  const assetById = await byIds('assets', ids('asset')), serverById = await byIds('servers', ids('server'));
  const byTag = new Map(r.changes.filter(c => c.kind !== 'gone').map(c => [String(c.tag).replace(/\s+/g, '').toUpperCase(), c]));
  const left = new Map(up.left.map(l => [l.row, l.reason]));
  const str = (v) => (v == null ? '' : String(v));
  const rows = data.flat.map(row => {
    const vals = row.slice(0, SnipeExport.HEADERS.length).map(str);
    let state, fields = [];
    if (left.has(row)) state = 'nonum';
    else if (!r.lastExport) state = 'noexport';
    else {
      const c = byTag.get(vals[0].replace(/\s+/g, '').toUpperCase());
      state = !c ? 'same' : c.kind === 'new' ? 'new' : 'changed';
      if (c && c.kind === 'changed') fields = c.fields;
    }
    const kind = row._kind || 'old', rec = kind === 'asset' ? assetById.get(row._id) : kind === 'server' ? serverById.get(row._id) : null;
    return { key: kind === 'old' ? `old:${SnipeExport.normTag(vals[0])}` : `${kind}:${row._id}`, kind, id: row._id || null,
      src: row._src || 'ours', codes: row._codes || '', note: row._note || '', vals, state, reason: left.get(row) || '', fields,
      rec: rec ? pick(rec, kind === 'asset' ? ASSET_COLS : SERVER_COLS) : null };
  });
  const ex = data.excluded || { list: [] }, list = scopeList(req);
  const removed = ex.list.filter(x => !list || !x.country || list.some(c => String(c).toLowerCase() === String(x.country).toLowerCase()));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ headers: SnipeExport.HEADERS, rows, lastExport: r.lastExport,
    gone: r.changes.filter(c => c.kind === 'gone').map(c => ({ tag: c.tag, model: c.model, user: c.user, country: c.country })),
    draft: draft && draft.rows ? { name: draft.name, at: draft.at, by: draft.by, rows: draft.rows.length } : null,
    removed: removed.map(x => ({ key: x.key, label: x.label, country: x.country, at: x.at, by: x.by_user })) });
}));
const ASSET_COLS = ['id', 'created_at', 'updated_at', 'asset_code', 'asset_s4', 'asset_type', 'brand_model', 'computer_no', 'country', 'location',
  'department', 'cost_center', 'cost_center_desc', 'user_name', 'ad_name', 'serial_no', 'purchase_date', 'status', 'fields_locked', 'user_locked'];
const SERVER_COLS = ['id', 'created_at', 'updated_at', 'asset_code', 'hostname', 'category', 'brand_model', 'ip_address', 'role', 'country', 'location',
  'serial_no', 'purchase_date', 'status'];
const pick = (o, cols) => Object.fromEntries(cols.map(c => [c, o[c] == null ? '' : o[c]]));

// 🗑 on the Snipe-IT list: take records out of Snipe-IT only — the asset / server stays in the app, untouched.
//   POST /api/reports/snipeit-list/remove  { items: [{ key, tag, label, country }] }   key = asset:<id> | server:<id> | old:<tag>
//   POST /api/reports/snipeit-list/restore { keys: [] }                               back on the list
router.post('/snipeit-list/remove', snipeAdmin, wrap(async (req, res) => {
  const items = (Array.isArray(req.body && req.body.items) ? req.body.items : []).slice(0, 3000)
    .filter(x => x && /^(asset|server):\d+$|^old:\S+$/.test(String(x.key || '')));
  if (!items.length) return res.status(400).json({ error: 'Nothing selected' });
  const by = req.user.full_name || req.user.username, at = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const stmts = [];
  for (const x of items) {
    const [kind, id] = String(x.key).split(':');
    const tags = [x.tag];
    if (kind === 'asset' || kind === 'server') {
      const rec = await get(`SELECT * FROM ${kind === 'asset' ? 'assets' : 'servers'} WHERE id = ?`, [Number(id)]);
      if (!rec) continue;
      tags.push(rec.asset_code, rec.asset_s4);
    } else tags.push(id);
    stmts.push({ sql: `INSERT INTO snipeit_excluded (key, tags, label, country, at, by_user) VALUES (?, ?, ?, ?, ?, ?)
                       ON CONFLICT(key) DO UPDATE SET tags = excluded.tags, label = excluded.label, country = excluded.country, at = excluded.at, by_user = excluded.by_user`,
      args: [String(x.key), JSON.stringify([...new Set(tags.map(t => String(t || '').trim()).filter(Boolean))]), String(x.label || '').slice(0, 200),
        String(x.country || '').replace(/^hayat\s+/i, '').slice(0, 60), at, by] });
  }
  if (stmts.length) await batch(stmts);
  await audit(req.user, 'UPDATE', null, `Removed from the Snipe-IT list (not from the app): ${items.map(x => x.label || x.key).slice(0, 20).join(', ')}${items.length > 20 ? ` … (${items.length})` : ''}`);
  res.json({ ok: true, removed: stmts.length });
}));
router.post('/snipeit-list/restore', snipeAdmin, wrap(async (req, res) => {
  const keys = (Array.isArray(req.body && req.body.keys) ? req.body.keys : []).map(String).slice(0, 3000);
  if (!keys.length) return res.status(400).json({ error: 'Nothing selected' });
  await batch(keys.map(k => ({ sql: 'DELETE FROM snipeit_excluded WHERE key = ?', args: [k] })));
  await audit(req.user, 'UPDATE', null, `Put back on the Snipe-IT list: ${keys.slice(0, 20).join(', ')}${keys.length > 20 ? ` … (${keys.length})` : ''}`);
  res.json({ ok: true, restored: keys.length });
}));
router.get('/snipeit-export.csv', snipeAdmin, wrap((req, res) => snipeitExport(req, res, 'csv')));
router.post('/snipeit-export.xlsx', snipeAdmin, wrap((req, res) => snipeitExport(req, res, 'xlsx')));

router.get('/:name', wrap(async (req, res) => {
  const raw = String(req.params.name);
  const pdf = /\.pdf$/i.test(raw) || req.query.format === 'pdf';
  const html = /\.html$/i.test(raw) || req.query.format === 'html';
  const name = raw.replace(/\.(xlsx|pdf|html)$/i, '');
  const builder = REPORTS[name] || extraReports[name];
  if (!builder) return res.status(404).json({ error: 'Unknown report' });

  let rep;
  try { rep = await builder(req); }
  catch (e) { if (e instanceof Forbidden || e instanceof ReportForbidden) return res.status(403).json({ error: e.message }); throw e; }
  const meta = reportMeta(req);
  const stamp = new Date().toISOString().slice(0, 10);
  // Always serve a fresh export — never a cached copy (re-downloads after a sync).
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  if (html) {
    // Interactive page: the "All" dashboard + one per country (same report, filtered to that country).
    const dashboards = { All: rep.dashboard };
    const countries = ((rep.dashboard.kpis || [])[0] || {}).split || [];
    if (!req.query.country && countries.filter(c => c.n > 0).length > 1) {
      for (const c of countries.filter(x => x.n > 0 && x.country !== 'Unknown')) {
        const r2 = Object.create(req);
        r2.query = { ...req.query, country: c.country };
        try { dashboards[c.country] = (await builder(r2)).dashboard; } catch { /* skip that country */ }
      }
    }
    const page = buildHtmlReport({ name, dashboards, sheets: rep.sheets, meta });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${name}-${stamp}.html"`);
    return res.send(page);
  }
  if (pdf) {
    const buf = await buildPdfReport({ dashboard: rep.dashboard, meta });
    res.setHeader('Content-Disposition', `attachment; filename="${name}-${stamp}.pdf"`);
    res.setHeader('Content-Type', 'application/pdf');
    return res.send(buf);
  }
  const buf = await buildExcelReport({ dashboard: rep.dashboard, sheets: rep.sheets, meta });
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${stamp}.xlsx"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
}));

module.exports = router;
