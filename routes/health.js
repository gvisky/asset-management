/* System Health — live status of routers, switches, servers and internal web apps.

   The website runs in the cloud and cannot reach the office network, so a small
   collector program inside each site (see /collector) checks the systems every minute
   (SNMP / ping / HTTP) and PUSHES the results here with its own secret key:

     POST /api/health/ingest          Authorization: Bearer hc_…   (collector)
     GET  /api/health/targets         Authorization: Bearer hc_…   (collector) the Server Inventory devices it monitors
     GET  /api/health                 status for the System Health page (team IT)
     POST /api/health/collectors      create a collector key (IT admin; the key is shown once)
     POST /api/health/collectors/:id/revoke · DELETE /api/health/collectors/:id   (IT admin)
     GET  /api/health/collectors/:id/devices    Server Inventory network devices it could monitor (IT)
     PUT  /api/health/collectors/:id/targets    { targets: [{ server_id, profile }] } — what it monitors (IT admin)
     GET  /api/health/collectors/:id/lines      Internet lines on the Network map (role "ISP / external") it could ping (IT)
     PUT  /api/health/collectors/:id/lines      { lines: [{ device_id, ip }] } — the lines it pings (IT admin)

   Monitoring from Server Inventory: IT ticks network devices (Cisco switches, routers, WLC …) with an IP address for a
   collector; the collector fetches that list every few minutes and checks each one by SNMP (Cisco: CPU, memory,
   temperature / fans / power supplies, PoE, model / serial / IOS version). SNMP passwords stay on the collector PC.

   Internet lines: IT ticks the ISP lines of the Network map (leased line / FTTH routers) and the IP to ping for each —
   best the ISP's gateway of that line; the collector pings each one every minute (5 pings: loss and time) → a line that
   stops answering is DOWN, packet loss or a slow answer is a warning.

   Only the latest status per check is stored, plus its status changes: the last one per check is kept, older ones
   are deleted after 24 hours (trimEvents). */

const express = require('express');
const router = express.Router();
const { get, all, run, batch, audit, notify } = require('../db/database');
const { getUserFromRequest, isITAdmin } = require('../middleware/auth');
const { newToken, hashToken } = require('../db/auth-utils');
const { inScope, scopeList } = require('../lib/scope');
const { normCountry } = require('../lib/countries');
const NETT = require('../lib/net-team');

// Detail from a collector is shown in System Health: no markup characters in it (a stolen collector key must not be able
// to put HTML / script into IT's page). Numbers, booleans and plain text pass; < > " ' ` are dropped from text.
function cleanDetail(v, depth = 0) {
  if (depth > 6) return null;
  if (typeof v === 'string') return v.replace(/[<>"'`]/g, '').slice(0, 2000);
  if (typeof v === 'number' || typeof v === 'boolean' || v == null) return v;
  if (Array.isArray(v)) return v.slice(0, 500).map(x => cleanDetail(x, depth + 1));
  if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v).slice(0, 200)) o[String(k).replace(/[<>"'`]/g, '').slice(0, 60)] = cleanDetail(x, depth + 1); return o; }
  return null;
}
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const STATUSES = ['up', 'warn', 'down', 'unknown'];
const STALE_SECONDS = 180;          // no report for 3 min → shown as "no data"
const MAX_CHECKS = 200;
const MAX_DETAIL = 60000;           // bytes of JSON per check (SNMP: interfaces + the last hour of traffic)
const KEEP_EVENTS = 3000;
const str = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);

// ── Collector push (no user session — the collector key is the login) ─────────
async function collectorOf(req, res) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
  if (!m) { res.status(401).json({ error: 'Missing collector key' }); return null; }
  const col = await get('SELECT * FROM health_collectors WHERE token_hash = ?', [hashToken(m[1])]);
  if (!col || col.revoked) { res.status(401).json({ error: 'Unknown or revoked collector key' }); return null; }
  return col;
}

// The Server Inventory devices this collector monitors (deleted / no IP / not Active are left out).
const TARGET_SQL = `SELECT t.server_id, t.profile, s.hostname, s.brand_model, s.producer, s.category, s.ip_address, s.serial_no,
       s.location, s.country, s.status, (SELECT MAX(n.mgmt_ip) FROM net_devices n WHERE n.server_id = s.id AND COALESCE(n.mgmt_ip, '') <> '') AS map_ip
  FROM health_targets t JOIN servers s ON s.id = t.server_id
  WHERE t.collector_id = ? AND s.deleted_at IS NULL`;
const ipOf = (v) => (String(v || '').match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/) || [''])[0];   // "10.1.2.3 (mgmt)" → 10.1.2.3
// The record's IP address, else the management IP of its device on the Network map.
const devIp = (s) => ipOf(s.ip_address) || ipOf(s.map_ip);
const vendorOf = (s) => (/cisco|nexus|catalyst|\bisr\b|\bair-|c9[0-9]{3}|ws-c|n[0-9]k/i.test(`${s.producer} ${s.brand_model}`) ? 'cisco' : '');
const deviceName = (s) => s.hostname || s.brand_model || `Device ${s.server_id || s.id}`;

const LINE_SQL = `SELECT l.device_id, l.ip, d.site, d.hostname, d.alias, d.model FROM health_lines l JOIN net_devices d ON d.id = l.device_id
  WHERE l.collector_id = ?`;
const lineName = (d) => `Internet line · ${d.alias || d.hostname}`;

router.get('/targets', wrap(async (req, res) => {
  const col = await collectorOf(req, res); if (!col) return;
  const rows = (await all(TARGET_SQL, [col.id])).filter(s => s.status === 'Active' && devIp(s));
  const lines = (await all(LINE_SQL, [col.id])).filter(l => ipOf(l.ip));
  res.json({ targets: rows.map(s => ({ server_id: s.server_id, name: deviceName(s), host: devIp(s), profile: s.profile || '',
    vendor: vendorOf(s), model: s.brand_model || '', category: s.category || '', serial: s.serial_no || '', location: s.location || '' })),
    lines: lines.map(l => ({ device_id: l.device_id, name: lineName(l), host: ipOf(l.ip), site: l.site || '' })) });
}));

router.post('/ingest', wrap(async (req, res) => {
  const col = await collectorOf(req, res); if (!col) return;
  const mine = new Set((await all('SELECT server_id FROM health_targets WHERE collector_id = ?', [col.id])).map(t => t.server_id));
  const myLines = new Set((await all('SELECT device_id FROM health_lines WHERE collector_id = ?', [col.id])).map(t => t.device_id));

  const b = req.body || {};
  const checks = Array.isArray(b.checks) ? b.checks.slice(0, MAX_CHECKS) : [];
  const existing = new Map((await all('SELECT check_key, name, status FROM health_checks WHERE collector_id = ?', [col.id]))
    .map(r => [r.check_key, r]));
  const now = (await get("SELECT datetime('now') AS n")).n;
  const stmts = [], changes = [];
  for (const c of checks) {
    const key = str(c.key, 100);
    if (!key) continue;
    const status = STATUSES.includes(c.status) ? c.status : 'unknown';
    let detail = '';
    try { detail = c.detail ? JSON.stringify(cleanDetail(c.detail)) : ''; } catch { detail = ''; }
    if (detail.length > MAX_DETAIL) detail = '';
    const latency = Number.isFinite(Number(c.latency_ms)) ? Math.round(Number(c.latency_ms)) : null;
    const sid = mine.has(Number(c.server_id)) ? Number(c.server_id) : null;   // only a device this collector was given
    const nid = myLines.has(Number(c.net_device_id)) ? Number(c.net_device_id) : null;  // an internet line it was given
    const row = [str(c.name) || key, str(c.kind, 20), str(c.target), status, str(c.summary, 300), latency, detail, sid, nid];
    const old = existing.get(key);
    if (old) {
      stmts.push({ sql: `UPDATE health_checks SET name = ?, kind = ?, target = ?, status = ?, summary = ?, latency_ms = ?, detail = ?, server_id = ?, net_device_id = ?,
                           status_since = CASE WHEN status = ? THEN status_since ELSE ? END, last_seen_at = ?
                         WHERE collector_id = ? AND check_key = ?`,
                   args: [...row, status, now, now, col.id, key] });
      if (old.status !== status) changes.push({ key, name: row[0], from: old.status, to: status, summary: row[4] });
    } else {
      stmts.push({ sql: `INSERT INTO health_checks (collector_id, check_key, name, kind, target, status, summary, latency_ms, detail,
                           server_id, net_device_id, status_since, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                         ON CONFLICT (collector_id, check_key) DO NOTHING`,
                   args: [col.id, key, ...row, now, now] });
      changes.push({ key, name: row[0], from: 'new', to: status, summary: row[4] });
    }
  }
  for (const ch of changes) {
    stmts.push({ sql: 'INSERT INTO health_events (collector_id, check_key, name, from_status, to_status, summary) VALUES (?, ?, ?, ?, ?, ?)',
                 args: [col.id, ch.key, ch.name, ch.from, ch.to, ch.summary] });
  }
  const ip = str(String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0], 60);
  stmts.push({ sql: 'UPDATE health_collectors SET last_seen_at = ?, last_ip = ?, version = ?, offline_notified = 0 WHERE id = ?',
               args: [now, ip, str(b.version, 40), col.id] });
  if (col.offline_notified) {
    await notify({ audience: 'IT', country: col.country || null, scope: 'system', level: 'info',
      message: `🟢 System Health collector "${col.name}"${col.site ? ` (${col.site})` : ''} is reporting again` });
  }
  await batch(stmts, 100);

  // Tell IT when something goes down / gets a warning, and when it is fully back up
  // (status changes only — not every minute; "unknown" changes are not announced).
  const where = [col.site, col.country].filter(Boolean).join(', ');
  const bad = (st) => st === 'down' || st === 'warn';
  for (const ch of changes) {
    let icon, what;
    if (ch.to === 'down') { icon = '🔴'; what = 'DOWN'; }
    else if (ch.to === 'warn' && ch.from !== 'down') { icon = '🟠'; what = 'showing a warning'; }
    else if (ch.to === 'up' && bad(ch.from)) { icon = '🟢'; what = 'back up'; }
    else continue;
    await notify({ audience: 'IT', country: col.country || null, scope: 'system', level: icon === '🟢' ? 'info' : 'warning',
      message: `${icon} ${ch.name}${where ? ` (${where})` : ''} is ${what}${ch.summary ? ` — ${ch.summary}` : ''}` });
  }
  res.json({ ok: true, received: checks.length, changes: changes.length, interval: 60 });
}));

// A collector that goes quiet usually means that office lost its internet (or the PC is off).
// Checked every minute while the server is running; IT is told once, and again when it's back.
async function watchCollectors() {
  try {
    const quiet = await all(`SELECT id, name, site, country, last_seen_at FROM health_collectors
       WHERE revoked = 0 AND offline_notified = 0 AND last_seen_at IS NOT NULL
         AND (julianday('now') - julianday(last_seen_at)) * 86400 > ?`, [STALE_SECONDS]);
    for (const c of quiet) {
      await run('UPDATE health_collectors SET offline_notified = 1 WHERE id = ?', [c.id]);
      await notify({ audience: 'IT', country: c.country || null, scope: 'system', level: 'warning',
        message: `🔴 System Health collector "${c.name}"${c.site ? ` (${c.site})` : ''} stopped reporting (last report ${c.last_seen_at} UTC) — internet down at that office, or the PC is off?` });
    }
  } catch (e) { console.error('[health] watch failed:', e.message); }
}
setInterval(watchCollectors, 60000).unref();

// Status-change history: each check keeps its LATEST change for good; older changes are deleted after 24 hours
// (and never more than KEEP_EVENTS rows). Every 10 minutes while the server runs.
async function trimEvents() {
  try {
    await run(`DELETE FROM health_events WHERE created_at < datetime('now', '-1 day')
      AND id NOT IN (SELECT MAX(id) FROM health_events GROUP BY collector_id, check_key)`);
    await run(`DELETE FROM health_events WHERE id <= (SELECT id FROM health_events ORDER BY id DESC LIMIT 1 OFFSET ${KEEP_EVENTS})`);
  } catch (e) { console.error('[health] trim failed:', e.message); }
}
setInterval(trimEvents, 10 * 60000).unref();
setTimeout(trimEvents, 30000).unref();

// ── Everything below needs a logged-in IT user ────────────────────────────────
router.use(wrap(async (req, res, next) => {
  const user = await getUserFromRequest(req);
  if (!user) return req.mfaSetupPending ? res.status(403).json({ error: 'Set up two-step login first', mfa_setup: true }) : res.status(401).json({ error: 'Not authenticated' });
  if (user.team !== 'IT') return res.status(403).json({ error: 'System Health is for the IT team' });
  req.user = user;
  next();
}));
const itAdminOnly = (req, res, next) => (isITAdmin(req.user) ? next()
  : res.status(403).json({ error: 'Only an IT admin can manage collectors' }));

// GET /api/health — collectors + latest checks + recent status changes.
router.get('/', wrap(async (req, res) => {
  const collectors = (await all(`SELECT id, name, site, country, created_by, created_at, last_seen_at, last_ip, version, revoked,
        CAST((julianday('now') - julianday(last_seen_at)) * 86400 AS INTEGER) AS age_s
      FROM health_collectors ORDER BY country, site, name`))
    .filter(c => (c.country ? inScope(req, c.country) : !scopeList(req)));
  const ids = new Set(collectors.map(c => c.id));
  const checks = (await all(`SELECT *, CAST((julianday('now') - julianday(last_seen_at)) * 86400 AS INTEGER) AS age_s
      FROM health_checks ORDER BY name`))
    .filter(c => ids.has(c.collector_id))
    .map(c => {
      let detail = null;
      try { detail = c.detail ? JSON.parse(c.detail) : null; } catch { detail = null; }
      const stale = c.age_s == null || c.age_s > STALE_SECONDS;
      return { ...c, detail, stale, shown_status: stale ? 'stale' : c.status };
    });
  const events = (await all('SELECT * FROM health_events ORDER BY id DESC LIMIT 1000')).filter(e => ids.has(e.collector_id)).slice(0, 60);
  // Checks of Server Inventory devices: the record as the inventory has it (to compare model / serial with what SNMP reads).
  const sids = [...new Set(checks.map(c => c.server_id).filter(Boolean))];
  if (sids.length) {
    const recs = new Map((await all(`SELECT id, hostname, brand_model, serial_no, category, location, ip_address FROM servers WHERE id IN (${sids.map(() => '?').join(',')})`, sids))
      .map(r => [r.id, r]));
    for (const c of checks) if (c.server_id) c.server = recs.get(c.server_id) || null;
  }
  // Internet-line checks: the Network map device (site, name) they belong to.
  const nids = [...new Set(checks.map(c => c.net_device_id).filter(Boolean))];
  if (nids.length) {
    const devs = new Map((await all(`SELECT id, site, hostname, alias, model FROM net_devices WHERE id IN (${nids.map(() => '?').join(',')})`, nids)).map(d => [d.id, d]));
    for (const c of checks) if (c.net_device_id) c.line = devs.get(c.net_device_id) || null;
  }
  const lineCount = new Map((await all('SELECT collector_id, COUNT(*) AS n FROM health_lines GROUP BY collector_id')).map(t => [t.collector_id, t.n]));
  const targets = await all('SELECT collector_id, COUNT(*) AS n FROM health_targets GROUP BY collector_id');
  const tCount = new Map(targets.map(t => [t.collector_id, t.n]));
  res.json({
    collectors: collectors.map(c => ({ ...c, targets: tCount.get(c.id) || 0, lines: lineCount.get(c.id) || 0, online: !c.revoked && c.age_s != null && c.age_s <= STALE_SECONDS })),
    checks, events, staleSeconds: STALE_SECONDS, canManage: isITAdmin(req.user),
  });
}));

// POST /api/health/collectors — { name, site, country } → { key } (shown once).
router.post('/collectors', itAdminOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 80);
  if (!name) return res.status(400).json({ error: 'Give the collector a name (e.g. "HCM office PC")' });
  const country = normCountry(str(b.country, 60)) || '';
  if (scopeList(req) && (!country || !inScope(req, country))) return res.status(403).json({ error: 'Pick one of your countries for this collector' });
  const key = 'hc_' + newToken();
  const r = await run('INSERT INTO health_collectors (name, site, country, token_hash, created_by) VALUES (?, ?, ?, ?, ?)',
    [name, str(b.site, 80), country, hashToken(key), req.user.username]);
  await audit(req.user, 'HEALTH', null, `Created System Health collector "${name}"${country ? ` (${country})` : ''}`);
  res.status(201).json({ id: r.lastInsertRowid, name, key });
}));

const collectorNotYours = (req, c) => !!scopeList(req) && (!c.country || !inScope(req, c.country));
router.post('/collectors/:id/revoke', itAdminOnly, wrap(async (req, res) => {
  const c = await get('SELECT * FROM health_collectors WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Collector not found' });
  if (collectorNotYours(req, c)) return res.status(403).json({ error: 'Not in your region' });
  await run('UPDATE health_collectors SET revoked = 1 WHERE id = ?', [c.id]);
  await audit(req.user, 'HEALTH', null, `Revoked System Health collector "${c.name}"`);
  res.json({ ok: true });
}));

router.delete('/collectors/:id', itAdminOnly, wrap(async (req, res) => {
  const c = await get('SELECT * FROM health_collectors WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Collector not found' });
  if (collectorNotYours(req, c)) return res.status(403).json({ error: 'Not in your region' });
  await batch([
    { sql: 'DELETE FROM health_checks WHERE collector_id = ?', args: [c.id] },
    { sql: 'DELETE FROM health_events WHERE collector_id = ?', args: [c.id] },
    { sql: 'DELETE FROM health_targets WHERE collector_id = ?', args: [c.id] },
    { sql: 'DELETE FROM health_lines WHERE collector_id = ?', args: [c.id] },
    { sql: 'DELETE FROM health_collectors WHERE id = ?', args: [c.id] },
  ]);
  await audit(req.user, 'HEALTH', null, `Deleted System Health collector "${c.name}" and its checks`);
  res.json({ ok: true });
}));

// ── Devices from Server Inventory ─────────────────────────────────────────────
// GET /api/health/collectors/:id/devices → { collector, devices: [{ id, name, model, producer, category, ip, location,
//   it_ot, vendor, picked, no_ip, profile, check }] } — Active network devices (and anything made by Cisco) of the
//   collector's country; the ones already monitored first. IP = the record's IP address, else its Network map device's
//   management IP; a device with neither is listed but can't be picked.
router.get('/collectors/:id/devices', wrap(async (req, res) => {
  const c = await get('SELECT * FROM health_collectors WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Collector not found' });
  if (collectorNotYours(req, c)) return res.status(403).json({ error: 'Not in your region' });
  const picked = new Map((await all('SELECT server_id, profile FROM health_targets WHERE collector_id = ?', [c.id])).map(t => [t.server_id, t]));
  const checks = new Map((await all('SELECT server_id, status, summary FROM health_checks WHERE collector_id = ? AND server_id IS NOT NULL', [c.id]))
    .map(k => [k.server_id, k]));
  const rows = (await all(`SELECT s.id, s.hostname, s.brand_model, s.producer, s.category, s.ip_address, s.location, s.country, s.status, s.it_ot,
         s.serial_no, (SELECT MAX(n.mgmt_ip) FROM net_devices n WHERE n.server_id = s.id AND COALESCE(n.mgmt_ip, '') <> '') AS map_ip
      FROM servers s WHERE s.deleted_at IS NULL ORDER BY s.country, s.location, s.hostname`))
    .filter(s => picked.has(s.id) || (s.status === 'Active' && (NETT.isNetCategory(s.category) || vendorOf(s))
      && (!c.country || normCountry(s.country) === normCountry(c.country)) && (s.country ? inScope(req, s.country) : true)));
  res.json({
    collector: { id: c.id, name: c.name, site: c.site, country: c.country },
    devices: rows.map(s => ({ id: s.id, name: deviceName(s), model: s.brand_model || '', producer: s.producer || '', category: s.category || '',
      ip: devIp(s), ip_from_map: !ipOf(s.ip_address) && !!ipOf(s.map_ip), location: s.location || '', it_ot: s.it_ot || '', serial: s.serial_no || '', status: s.status,
      vendor: vendorOf(s), picked: picked.has(s.id), no_ip: !devIp(s), profile: (picked.get(s.id) || {}).profile || '', check: checks.get(s.id) || null }))
      .sort((a, b) => (b.picked - a.picked) || (a.no_ip - b.no_ip) || (b.vendor === 'cisco') - (a.vendor === 'cisco') || a.name.localeCompare(b.name)),
  });
}));

// PUT /api/health/collectors/:id/targets { targets: [{ server_id, profile }] } — replaces the list. Devices taken off the
// list lose their check card (and its history) on this collector.
router.put('/collectors/:id/targets', itAdminOnly, wrap(async (req, res) => {
  const c = await get('SELECT * FROM health_collectors WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Collector not found' });
  if (collectorNotYours(req, c)) return res.status(403).json({ error: 'Not in your region' });
  const list = Array.isArray((req.body || {}).targets) ? req.body.targets.slice(0, MAX_CHECKS) : [];
  const want = new Map();
  for (const t of list) {
    const id = Number(t && t.server_id);
    if (Number.isInteger(id) && id > 0) want.set(id, str(t.profile, 40).replace(/[^\w.-]/g, ''));
  }
  const ids = [...want.keys()];
  const found = ids.length ? await all(`SELECT s.id, s.country, s.ip_address, (SELECT MAX(n.mgmt_ip) FROM net_devices n WHERE n.server_id = s.id AND COALESCE(n.mgmt_ip, '') <> '') AS map_ip FROM servers s WHERE s.deleted_at IS NULL AND s.id IN (${ids.map(() => '?').join(',')})`, ids) : [];
  if (found.length !== ids.length) return res.status(400).json({ error: 'A device was not found in Server Inventory (deleted?) — reload and try again' });
  if (found.some(s => s.country && !inScope(req, s.country))) return res.status(403).json({ error: 'A device is not in your region' });
  const noIp = found.filter(s => !devIp(s));
  if (noIp.length) return res.status(400).json({ error: `${noIp.length} device(s) have no IP address — add it in Server Inventory first` });
  const before = await all('SELECT server_id FROM health_targets WHERE collector_id = ?', [c.id]);
  const gone = before.map(t => t.server_id).filter(id => !want.has(id));
  const stmts = [
    { sql: 'DELETE FROM health_targets WHERE collector_id = ?', args: [c.id] },
    ...ids.map(id => ({ sql: 'INSERT INTO health_targets (collector_id, server_id, profile, added_by) VALUES (?, ?, ?, ?)',
      args: [c.id, id, want.get(id), req.user.username] })),
    ...gone.map(id => ({ sql: 'DELETE FROM health_checks WHERE collector_id = ? AND server_id = ?', args: [c.id, id] })),
  ];
  await batch(stmts);
  const added = ids.filter(id => !before.some(t => t.server_id === id)).length;
  await audit(req.user, 'HEALTH', null, `Monitoring "${c.name}": ${ids.length} Server Inventory device(s) by SNMP (${added} added, ${gone.length} removed)`);
  res.json({ ok: true, targets: ids.length, added, removed: gone.length });
}));

// ── Internet lines from the Network map ───────────────────────────────────────
// GET /api/health/collectors/:id/lines → { collector, lines: [{ device_id, site, hostname, alias, model, ips: [{ name, ip }],
//   picked, ip, suggested, check }] } — every Network map device with role "ISP / external" (not retired), all sites.
//   ips = the IPv4 addresses the map has for it (Gateway, IP address, Device IP, management IP); suggested = the one to ping
//   (the ISP gateway when known: beyond our own equipment, so it answers only while the line works).
const IP_PREF = [/gateway|gw/i, /device/i, /ip address|wan|public/i];
function lineIps(d) {
  let list = [];
  try { list = JSON.parse(d.ips || '[]'); } catch { list = []; }
  const out = [];
  for (const x of list) { const ip = ipOf(x.ip); if (ip && !out.some(o => o.ip === ip)) out.push({ name: str(x.name, 40) || 'IP', ip }); }
  const m = ipOf(d.mgmt_ip); if (m && !out.some(o => o.ip === m)) out.push({ name: 'Management IP', ip: m });
  return out;
}
const suggestIp = (ips) => { for (const re of IP_PREF) { const f = ips.find(x => re.test(x.name)); if (f) return f.ip; } return ips[0] ? ips[0].ip : ''; };
const LINE_COLS = 'id, site, hostname, alias, model, mgmt_ip, ips, state';

router.get('/collectors/:id/lines', wrap(async (req, res) => {
  const c = await get('SELECT * FROM health_collectors WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Collector not found' });
  if (collectorNotYours(req, c)) return res.status(403).json({ error: 'Not in your region' });
  const picked = new Map((await all('SELECT device_id, ip FROM health_lines WHERE collector_id = ?', [c.id])).map(l => [l.device_id, l]));
  const checks = new Map((await all('SELECT net_device_id, status, summary FROM health_checks WHERE collector_id = ? AND net_device_id IS NOT NULL', [c.id]))
    .map(k => [k.net_device_id, k]));
  const devs = await all(`SELECT ${LINE_COLS} FROM net_devices WHERE role = 'ISP / external' AND COALESCE(state, '') <> 'retired' ORDER BY site, hostname`);
  const extra = [...picked.keys()].filter(id => !devs.some(d => d.id === id));   // ticked earlier, since retired / role changed
  if (extra.length) devs.push(...await all(`SELECT ${LINE_COLS} FROM net_devices WHERE id IN (${extra.map(() => '?').join(',')})`, extra));
  res.json({
    collector: { id: c.id, name: c.name, site: c.site, country: c.country },
    lines: devs.map(d => { const ips = lineIps(d); return { device_id: d.id, site: d.site || '', hostname: d.hostname, alias: d.alias || '', model: d.model || '',
      ips, suggested: suggestIp(ips), picked: picked.has(d.id), ip: (picked.get(d.id) || {}).ip || '', check: checks.get(d.id) || null }; }),
  });
}));

// PUT /api/health/collectors/:id/lines { lines: [{ device_id, ip }] } — replaces the list (IP = any IPv4 address, from the
// map or typed). A line taken off loses its check card on this collector.
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
router.put('/collectors/:id/lines', itAdminOnly, wrap(async (req, res) => {
  const c = await get('SELECT * FROM health_collectors WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Collector not found' });
  if (collectorNotYours(req, c)) return res.status(403).json({ error: 'Not in your region' });
  const list = Array.isArray((req.body || {}).lines) ? req.body.lines.slice(0, 50) : [];
  const want = new Map();
  for (const l of list) {
    const id = Number(l && l.device_id), ip = str(l && l.ip, 60);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!IPV4.test(ip)) return res.status(400).json({ error: `"${ip || '(empty)'}" is not an IPv4 address — pick or type the IP to ping for each ticked line` });
    want.set(id, ip);
  }
  const ids = [...want.keys()];
  const found = ids.length ? await all(`SELECT id FROM net_devices WHERE id IN (${ids.map(() => '?').join(',')})`, ids) : [];
  if (found.length !== ids.length) return res.status(400).json({ error: 'A line was not found on the Network map (deleted?) — reload and try again' });
  const before = await all('SELECT device_id FROM health_lines WHERE collector_id = ?', [c.id]);
  const gone = before.map(l => l.device_id).filter(id => !want.has(id));
  await batch([
    { sql: 'DELETE FROM health_lines WHERE collector_id = ?', args: [c.id] },
    ...ids.map(id => ({ sql: 'INSERT INTO health_lines (collector_id, device_id, ip, added_by) VALUES (?, ?, ?, ?)', args: [c.id, id, want.get(id), req.user.username] })),
    ...gone.map(id => ({ sql: 'DELETE FROM health_checks WHERE collector_id = ? AND net_device_id = ?', args: [c.id, id] })),
  ]);
  await audit(req.user, 'HEALTH', null, `Monitoring "${c.name}": pings ${ids.length} internet line(s)${ids.length ? ` (${ids.map(id => want.get(id)).join(', ')})` : ''}`);
  res.json({ ok: true, lines: ids.length, removed: gone.length });
}));

module.exports = router;
