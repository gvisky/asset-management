/* HR review links — HR tells IT who no longer works here, without logging in.

   An IT admin presses "Share with HR" (User Inventory) and gets ONE link per country (Vietnam, Malaysia, Thailand …).
   The link shows that country's active people (name, department, position, email); HR ticks who no longer works here
   (optional leaving date and note), types their own name and sends. Each answer is one row in hr_review_reports.
   IT sees them in User Inventory ("HR says no longer working") and the Inbox, and an IT admin sets the person to
   "No Hayat Member" (Apply) or rejects the line (Not correct). A link works LINK_DAYS days and stops when IT closes it or
   makes a new one for that country. The link's random secret is the key (/hr-review.html#t=<secret>).

   IT admin (logged in):
     GET  /api/hr-review/links                    active link per country (url, expires, opens, answers)
     POST /api/hr-review/links        { country, days }  new link (the country's old link stops)
     POST /api/hr-review/links/:id/close
   IT team (logged in):
     GET  /api/hr-review/reports?status=open|applied|rejected|all
   IT admin:
     POST /api/hr-review/reports/:id/apply   → person.user_type = 'No Hayat Member' (+ leaving date if HR gave one)
     POST /api/hr-review/reports/:id/reject
     POST /api/hr-review/reports/apply   { ids: [] }
   Public (no login; the secret is the key; limited per network address):
     POST /api/hr-review/public/open    { token }                                → { country, expires_at, people[] }
     POST /api/hr-review/public/submit  { token, reporter, items: [{ person_id, leaving_date, note }] } */
const express = require('express');
const crypto = require('crypto');
const { get, all, run, audit, notify } = require('../db/database');
const { requireAuth, isITAdmin } = require('../middleware/auth');
const { clientIp } = require('../lib/activity');
const { CORE_COUNTRIES } = require('../lib/countries');

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const LINK_DAYS = 14;
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const origin = (req) => `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`;
const urlOf = (req, token) => `${origin(req)}/hr-review.html#t=${token}`;
const linkOk = (l) => l && !l.closed_at && l.expires_at >= nowSql();

// ── Logged in: IT ────────────────────────────────────────────────────────────
const admin = express.Router();
admin.use(requireAuth);
admin.use((req, res, next) => (req.user.team === 'IT' ? next() : res.status(403).json({ error: 'IT team only' })));
const itAdminOnly = (req, res, next) => (isITAdmin(req.user) ? next() : res.status(403).json({ error: 'IT admin only' }));

admin.get('/links', itAdminOnly, wrap(async (req, res) => {
  const out = [];
  for (const country of CORE_COUNTRIES) {
    const l = await get('SELECT * FROM hr_review_links WHERE country = ? ORDER BY id DESC LIMIT 1', [country]);
    const answers = l ? Number((await get('SELECT COUNT(*) AS n FROM hr_review_reports WHERE link_id = ?', [l.id])).n) : 0;
    out.push({ country, link: l ? { id: l.id, active: linkOk(l), url: linkOk(l) ? urlOf(req, l.token) : null, created_at: l.created_at, created_by: l.created_by,
      expires_at: l.expires_at, closed_at: l.closed_at, opens: l.opens || 0, last_open_at: l.last_open_at, answers } : null });
  }
  res.json({ countries: out, days: LINK_DAYS });
}));

admin.post('/links', itAdminOnly, wrap(async (req, res) => {
  const country = str(req.body && req.body.country, 40);
  if (!CORE_COUNTRIES.includes(country)) return res.status(400).json({ error: 'Choose Vietnam, Thailand or Malaysia' });
  const days = Math.min(60, Math.max(1, Number(req.body.days) || LINK_DAYS));
  await run("UPDATE hr_review_links SET closed_at = ?, closed_by = ? WHERE country = ? AND closed_at IS NULL", [nowSql(), req.user.username, country]);
  const token = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  await run('INSERT INTO hr_review_links (country, token, created_by, expires_at) VALUES (?, ?, ?, ?)', [country, token, req.user.username, expires]);
  await audit(req.user, 'PERSONNEL', null, `HR review link for ${country} shared (valid ${days} days; the previous link stopped)`);
  res.json({ country, url: urlOf(req, token), expires_at: expires });
}));

admin.post('/links/:id/close', itAdminOnly, wrap(async (req, res) => {
  const l = await get('SELECT * FROM hr_review_links WHERE id = ?', [Number(req.params.id)]);
  if (!l) return res.status(404).json({ error: 'Not found' });
  if (!l.closed_at) await run('UPDATE hr_review_links SET closed_at = ?, closed_by = ? WHERE id = ?', [nowSql(), req.user.username, l.id]);
  await audit(req.user, 'PERSONNEL', null, `HR review link for ${l.country} closed`);
  res.json({ ok: true });
}));

admin.get('/reports', wrap(async (req, res) => {
  const st = ['open', 'applied', 'rejected'].includes(req.query.status) ? req.query.status : req.query.status === 'all' ? '' : 'open';
  const rows = await all(`SELECT r.*, p.display_name AS cur_name, p.email AS cur_email, p.user_type AS cur_type, p.status AS cur_status, p.leaving_date AS cur_leaving,
      p.department AS cur_department
    FROM hr_review_reports r LEFT JOIN personnel p ON p.id = r.person_id
    ${st ? 'WHERE r.status = ?' : ''} ORDER BY r.id DESC LIMIT 1000`, st ? [st] : []);
  res.json({ rows, canApply: isITAdmin(req.user) });
}));

async function applyOne(user, id) {
  const r = await get('SELECT * FROM hr_review_reports WHERE id = ?', [id]);
  if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
  if (r.status !== 'open') return r;
  const p = await get('SELECT * FROM personnel WHERE id = ?', [r.person_id]);
  if (p) {
    const leaving = !p.leaving_date && /^\d{4}-\d{2}-\d{2}$/.test(r.leaving_date || '') ? r.leaving_date : p.leaving_date;
    await run("UPDATE personnel SET user_type = 'No Hayat Member', leaving_date = ?, touched = 1, updated_at = datetime('now') WHERE id = ?", [leaving || '', p.id]);
    await audit(user, 'PERSONNEL', p.id, `"${p.display_name}" (${p.country}) set to No Hayat Member — reported by HR (${r.reporter})${leaving && leaving !== p.leaving_date ? `, leaving date ${leaving}` : ''}`);
  }
  await run("UPDATE hr_review_reports SET status = 'applied', decided_by = ?, decided_at = ? WHERE id = ?", [user.username, nowSql(), id]);
  return r;
}
admin.post('/reports/apply', itAdminOnly, wrap(async (req, res) => {
  const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(Number).filter(Boolean).slice(0, 1000);
  for (const id of ids) await applyOne(req.user, id);
  res.json({ ok: true, applied: ids.length });
}));
admin.post('/reports/:id/apply', itAdminOnly, wrap(async (req, res) => {
  try { await applyOne(req.user, Number(req.params.id)); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  res.json({ ok: true });
}));
admin.post('/reports/:id/reject', itAdminOnly, wrap(async (req, res) => {
  const r = await get('SELECT * FROM hr_review_reports WHERE id = ?', [Number(req.params.id)]);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if (r.status === 'open') {
    await run("UPDATE hr_review_reports SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?", [req.user.username, nowSql(), r.id]);
    await audit(req.user, 'PERSONNEL', r.person_id, `HR report "${r.person_name}" (${r.country}) marked not correct`);
  }
  res.json({ ok: true });
}));

// ── Public: the link's secret is the key ─────────────────────────────────────
const pub = express.Router();
const hits = new Map();   // per network address: 60 calls per 10 minutes
pub.use((req, res, next) => {
  const ip = clientIp(req), t = Date.now();
  const h = (hits.get(ip) || []).filter(x => t - x < 600000); h.push(t); hits.set(ip, h);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(x => t - x < 600000)) hits.delete(k);
  if (h.length > 60) return res.status(429).json({ error: 'Too many tries — please wait 10 minutes.' });
  next();
});
async function linkOf(req, res) {
  const token = str(req.body && req.body.token, 80);
  const l = token.length >= 20 ? await get('SELECT * FROM hr_review_links WHERE token = ?', [token]) : null;
  if (!l) { res.status(404).json({ error: 'This link is not valid. Ask IT for a new one.' }); return null; }
  if (!linkOk(l)) { res.status(410).json({ error: 'This link has been closed or has expired. Ask IT for a new one.' }); return null; }
  return l;
}
// Active people of the country who are not already "No Hayat Member".
const peopleOf = (country) => all(`SELECT id, display_name, email, department, position, company_name FROM personnel
  WHERE country = ? AND status = 'Active' AND COALESCE(user_type, '') <> 'No Hayat Member' ORDER BY display_name COLLATE NOCASE`, [country]);

pub.post('/open', wrap(async (req, res) => {
  const l = await linkOf(req, res); if (!l) return;
  await run('UPDATE hr_review_links SET opens = COALESCE(opens, 0) + 1, last_open_at = ? WHERE id = ?', [nowSql(), l.id]);
  const people = await peopleOf(l.country);
  const open = new Set((await all("SELECT person_id FROM hr_review_reports WHERE country = ? AND status = 'open'", [l.country])).map(r => r.person_id));
  res.json({ country: l.country, expires_at: l.expires_at,
    people: people.map(p => ({ id: p.id, name: p.display_name, email: p.email, department: p.department || '', position: p.position || '', company: p.company_name || '', reported: open.has(p.id) })) });
}));

pub.post('/submit', wrap(async (req, res) => {
  const l = await linkOf(req, res); if (!l) return;
  const reporter = str(req.body.reporter, 80);
  if (reporter.length < 2) return res.status(400).json({ error: 'Please type your name.' });
  const items = (Array.isArray(req.body.items) ? req.body.items : []).slice(0, 500);
  if (!items.length) return res.status(400).json({ error: 'Tick at least one person.' });
  const people = new Map((await peopleOf(l.country)).map(p => [p.id, p]));
  const ip = clientIp(req), at = nowSql();
  let added = 0, skipped = 0;
  for (const it of items) {
    const p = people.get(Number(it.person_id));
    if (!p) { skipped++; continue; }
    if (await get("SELECT id FROM hr_review_reports WHERE person_id = ? AND status = 'open'", [p.id])) { skipped++; continue; }
    const ld = /^\d{4}-\d{2}-\d{2}$/.test(String(it.leaving_date || '')) ? it.leaving_date : '';
    await run(`INSERT INTO hr_review_reports (link_id, country, person_id, person_name, person_email, leaving_date, note, reporter, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [l.id, l.country, p.id, p.display_name, p.email, ld, str(it.note, 300), reporter, ip, at]);
    added++;
  }
  if (added) {
    await audit({ username: `HR link (${l.country}): ${reporter}` }, 'PERSONNEL', null, `HR reported ${added} person(s) no longer working in ${l.country}`);
    await notify({ audience: 'IT', country: l.country, scope: 'personnel', level: 'warning',
      message: `HR (${reporter}) reported ${added} person(s) in ${l.country} as no longer working — check User Inventory.` });
  }
  res.json({ ok: true, added, skipped });
}));

module.exports = { admin, pub };
