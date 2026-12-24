/* Smoke tests — run with `npm test` (and on every pull request by GitHub, .github/workflows/ci.yml).
   They start the real app on a throw-away database and check, like a person would:
   sign-in rules, that every page and every list opens without a server error, and the main business rules
   (holder lock, protected-field lock, recycle bin, viewer cannot edit, country scope, link checks, Excel / PDF exports). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, client, plainGetRoutes, ROOT } = require('./helpers');

let app, admin;
test.before(async () => {
  app = await startApp();
  admin = client(app.base);
  const r = await admin.login('viet', 'viet123');
  assert.equal(r.status, 200, 'admin can sign in: ' + r.text);
});
test.after(async () => { if (app) await app.stop(); });

// ── Sign-in ─────────────────────────────────────────────────────────────────
test('not signed in: API says 401, pages go to the login page', async () => {
  const anon = client(app.base);
  assert.equal((await anon.get('/api/assets')).status, 401);
  assert.equal((await anon.get('/api/personnel')).status, 401);
  const page = await anon.call('GET', '/inventory.html', undefined);
  assert.ok([301, 302, 303].includes(page.status) || page.status === 401, 'protected page is not served: ' + page.status);
  assert.equal((await anon.get('/login.html')).status, 200);
});

test('wrong password is refused', async () => {
  const anon = client(app.base);
  const r = await anon.login('viet', 'wrong-password');
  assert.equal(r.status, 401);
  assert.equal((await anon.get('/api/auth/me')).status, 401);
});

test('signed in: /api/auth/me returns the user', async () => {
  const r = await admin.get('/api/auth/me');
  assert.equal(r.status, 200);
  assert.equal((r.json.user || r.json).username, 'viet');
});

// ── Every page and every list opens ──────────────────────────────────────────
test('every page opens (no server error)', async () => {
  const pages = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html'));
  assert.ok(pages.length > 20);
  const bad = [];
  for (const p of pages) {
    const r = await admin.get('/' + p);
    if (r.status >= 500 || r.status === 404) bad.push(`${p} → ${r.status}`);
  }
  assert.deepEqual(bad, [], 'pages that failed');
});

test('every list / summary API answers without a server error', async () => {
  // Routes that reach outside (Snipe-IT, live checks, …) may answer slowly or with an error code; never with a crash.
  const routes = plainGetRoutes();
  assert.ok(routes.length > 60, 'found GET routes: ' + routes.length);
  const bad = [];
  for (const { path: p } of routes) {
    let r;
    try { r = await admin.get(p, { timeout: 15000 }); } catch (e) { bad.push(`${p} → ${e.name}`); continue; }
    if (r.status >= 500) bad.push(`${p} → ${r.status} ${r.text.slice(0, 120)}`);
  }
  assert.deepEqual(bad, [], 'routes that failed');
});

// ── Assets: create, edit, locks, recycle bin ─────────────────────────────────
test('asset: create, change holder → locked, edit blocked until IT admin unlocks', async () => {
  const c = await admin.post('/api/assets', { country: 'Vietnam', brand_model: 'Test Laptop T1', serial_no: 'TEST-SN-001', user_name: 'Alice Test', ad_name: 'alicet', asset_type: 'Laptop' });
  assert.equal(c.status, 201, c.text);
  const id = c.json.id;
  const a = (await admin.get(`/api/assets/${id}`)).json;
  // Reassigning (holder had a value) locks User Name / AD Name …
  let r = await admin.put(`/api/assets/${id}`, { ...a, user_name: 'Bob Test', ad_name: 'bobt' });
  assert.equal(r.status, 200, r.text);
  const b = (await admin.get(`/api/assets/${id}`)).json;
  assert.equal(b.user_locked, 1, 'holder change locks the record');
  assert.match(b.history_usage, /locked/);
  // … so the next holder change is refused …
  r = await admin.put(`/api/assets/${id}`, { ...b, user_name: 'Carol Test', ad_name: 'carolt' });
  assert.equal(r.status, 403);
  // … until an IT admin unlocks it.
  assert.equal((await admin.post(`/api/assets/${id}/user-unlock`)).status, 200);
  r = await admin.put(`/api/assets/${id}`, { ...(await admin.get(`/api/assets/${id}`)).json, user_name: 'Carol Test', ad_name: 'carolt' });
  assert.equal(r.status, 200, r.text);
});

test('asset: changing the Serial locks protected fields', async () => {
  const c = await admin.post('/api/assets', { country: 'Vietnam', brand_model: 'Test Laptop T2', serial_no: 'TEST-SN-002', asset_type: 'Laptop' });
  const id = c.json.id;
  let a = (await admin.get(`/api/assets/${id}`)).json;
  assert.equal((await admin.put(`/api/assets/${id}`, { ...a, serial_no: 'TEST-SN-002B' })).status, 200);
  a = (await admin.get(`/api/assets/${id}`)).json;
  assert.equal(a.fields_locked, 1);
  assert.equal((await admin.put(`/api/assets/${id}`, { ...a, serial_no: 'TEST-SN-002C' })).status, 403);
  assert.equal((await admin.post(`/api/assets/${id}/unlock`)).status, 200);
});

test('asset: delete → recycle bin → restore', async () => {
  const c = await admin.post('/api/assets', { country: 'Thailand', brand_model: 'Test Screen', serial_no: 'TEST-SN-003', asset_type: 'Screen' });
  const id = c.json.id;
  assert.equal((await admin.del(`/api/assets/${id}`)).status, 200);
  assert.equal((await admin.get(`/api/assets/${id}`)).status, 404, 'deleted asset is hidden');
  const bin = await admin.get('/api/assets/deleted');
  assert.ok(JSON.stringify(bin.json).includes('TEST-SN-003'), 'deleted asset is in the recycle bin');
  assert.equal((await admin.post(`/api/assets/${id}/restore`)).status, 200);
  assert.equal((await admin.get(`/api/assets/${id}`)).status, 200);
});

// ── Permissions ──────────────────────────────────────────────────────────────
test('viewer can read but not edit; country scope hides other countries', async () => {
  const u = await admin.post('/api/users', { username: 'test_viewer_th', password: 'viewer123', role: 'viewer', country: 'Thailand', team: 'IT' });
  assert.equal(u.status, 201, u.text);
  const v = client(app.base);
  assert.equal((await v.login('test_viewer_th', 'viewer123')).status, 200);
  const list = await v.get('/api/assets?limit=500');
  assert.equal(list.status, 200);
  const rows = list.json.data || list.json.rows || list.json;
  assert.ok(Array.isArray(rows));
  assert.ok(rows.every(r => r.country === 'Thailand'), 'a Thailand user sees only Thailand assets');
  const vn = (await admin.post('/api/assets', { country: 'Vietnam', brand_model: 'VN only', serial_no: 'TEST-SN-004' })).json;
  assert.equal((await v.get(`/api/assets/${vn.id}`)).status, 403, 'other country is not readable');
  assert.equal((await v.post('/api/assets', { country: 'Thailand', brand_model: 'x' })).status, 403, 'viewer cannot create');
  assert.equal((await v.del(`/api/assets/${vn.id}`)).status, 403, 'viewer cannot delete');
  assert.equal((await v.get('/api/users')).status, 403, 'viewer cannot manage logins');
});

// ── Input checks ─────────────────────────────────────────────────────────────
test('Jira link accepts https only (no javascript: links)', async () => {
  const people = await admin.get('/api/personnel?limit=1');
  const p = (people.json.data || people.json.rows || people.json)[0];
  assert.ok(p, 'there is at least one person');
  assert.equal((await admin.put(`/api/personnel/${p.id}`, { jira_link: 'javascript:alert(1)' })).status, 400);
  assert.equal((await admin.put(`/api/personnel/${p.id}`, { jira_link: 'https://example.atlassian.net/browse/ITSD-1' })).status, 200);
});

test('public links: a made-up token opens nothing', async () => {
  const anon = client(app.base);
  const hr = await anon.post('/api/hr-review/public/open', { token: 'x'.repeat(32) });
  assert.equal(hr.status, 404);
  const ret = await anon.post('/api/hr-review/public/return', { token: 'x'.repeat(32), asset_id: 1 });
  assert.equal(ret.status, 404);
});

// ── Exports ──────────────────────────────────────────────────────────────────
test('reports download as Excel, PDF and HTML', async () => {
  const XLSX = require('xlsx');
  for (const name of ['assets', 'summary', 'users']) {
    const x = await admin.get(`/api/reports/${name}.xlsx`, { timeout: 60000 });
    assert.equal(x.status, 200, `${name}.xlsx`);
    const wb = XLSX.read(x.buf, { type: 'buffer' });
    assert.ok(wb.SheetNames.includes('Dashboard'), `${name}.xlsx has a Dashboard sheet`);
    const pdf = await admin.get(`/api/reports/${name}.pdf`, { timeout: 60000 });
    assert.equal(pdf.status, 200); assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
    const html = await admin.get(`/api/reports/${name}.html`, { timeout: 60000 });
    assert.equal(html.status, 200); assert.match(html.text, /<html/i);
  }
});

// ── Accounts and sign-in (security review, Dec 2026) ─────────────────────────
test('a new database has only the owner login (no default accounts)', async () => {
  const r = await admin.get('/api/users');
  assert.equal(r.status, 200);
  const names = r.json.map(u => u.username);
  for (const old of ['hatran', 'yen', 'somrutai', 'izzati', 'hiep', 'quocviet']) assert.ok(!names.includes(old), `${old} must not be created`);
});

test('usernames are unique whatever the letter case (no second "VIET" owner)', async () => {
  const r = await admin.post('/api/users', { username: 'VIET', password: 'whatever123', role: 'admin' });
  assert.equal(r.status, 409);
  const anon = client(app.base);
  assert.equal((await anon.login('VIET', 'viet123')).status, 200, 'sign-in does not depend on letter case');
});

test('only global IT admins manage logins (not an HR global admin)', async () => {
  assert.equal((await admin.post('/api/users', { username: 'hr_global_admin', password: 'hrpass123', role: 'admin', team: 'HR' })).status, 201);
  const hr = client(app.base);
  assert.equal((await hr.login('hr_global_admin', 'hrpass123')).status, 200);
  assert.equal((await hr.get('/api/users')).status, 403);
  assert.equal((await hr.post('/api/users', { username: 'x_by_hr', password: 'x123456', role: 'admin', team: 'IT' })).status, 403);
  assert.equal((await hr.get('/api/activity/log')).status, 403);
});

test('wrong passwords: the login is locked for 15 minutes after 8 tries', async () => {
  assert.equal((await admin.post('/api/users', { username: 'lock_me', password: 'right-pass-1', role: 'viewer' })).status, 201);
  const c = client(app.base);
  for (let i = 0; i < 8; i++) assert.equal((await c.login('lock_me', 'wrong-' + i)).status, 401);
  assert.equal((await c.login('lock_me', 'wrong-again')).status, 429);
  assert.equal((await c.login('lock_me', 'right-pass-1')).status, 429, 'even the right password waits until the lock ends');
});

test('changing the password signs out the other sessions', async () => {
  assert.equal((await admin.post('/api/users', { username: 'two_browsers', password: 'first-pass-1', role: 'viewer' })).status, 201);
  const a = client(app.base), b = client(app.base);
  assert.equal((await a.login('two_browsers', 'first-pass-1')).status, 200);
  assert.equal((await b.login('two_browsers', 'first-pass-1')).status, 200);
  assert.equal((await b.post('/api/auth/change-password', { current_password: 'first-pass-1', new_password: 'second-pass-2' })).status, 200);
  assert.equal((await a.get('/api/auth/me')).status, 401, 'the other browser is signed out');
  assert.equal((await b.get('/api/auth/me')).status, 200, 'this browser stays signed in');
});

test('browser security headers are sent', async () => {
  const r = await admin.get('/inventory.html');
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
});

// ── Country scope (security review, Dec 2026): a Thailand IT admin / editor cannot reach Vietnam's data ──
let th;   // { admin, editor, viewer } clients limited to Thailand
async function thailandLogins() {
  if (th) return th;
  const mk = async (username, role, team) => {
    const r = await admin.post('/api/users', { username, password: 'thai-pass-1', role, country: 'Thailand', team });
    assert.equal(r.status, 201, r.text);
    const c = client(app.base); assert.equal((await c.login(username, 'thai-pass-1')).status, 200); return c;
  };
  th = { admin: await mk('th_it_admin', 'admin', 'IT'), editor: await mk('th_it_editor', 'editor', 'IT'), viewer: await mk('th_viewer', 'viewer', '') };
  return th;
}

test('scope: HR links — a Thailand IT admin sees and makes only Thailand links', async () => {
  const t = await thailandLogins();
  assert.equal((await admin.post('/api/hr-review/links', { country: 'Vietnam' })).status, 200);
  const list = await t.admin.get('/api/hr-review/links');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.countries.map(c => c.country), ['Thailand']);
  assert.equal((await t.admin.post('/api/hr-review/links', { country: 'Vietnam' })).status, 403);
  assert.equal((await t.admin.post('/api/hr-review/links', { country: 'Thailand' })).status, 200);
});

test('scope: Budget — Vietnam lines are hidden from and cannot be deleted by a Thailand IT admin', async () => {
  const t = await thailandLogins();
  const row = { country: 'Vietnam', year: 2031, kind: 'approved', oc: 'OPEX', project: 'VN secret project', budget: Array(12).fill(100) };
  const imp = await admin.post('/api/budget/import', { rows: [row], file_name: 'test.xlsx' });
  assert.equal(imp.status, 200, imp.text);
  const seen = await t.admin.get('/api/budget');
  assert.equal(seen.status, 200);
  assert.ok(!JSON.stringify(seen.json).includes('VN secret project'), 'Thailand admin does not see Vietnam lines');
  assert.equal((await t.admin.del('/api/budget/Vietnam/2031')).status, 403);
  assert.ok(JSON.stringify((await admin.get('/api/budget')).json).includes('VN secret project'), 'Vietnam lines still there');
});

test('scope: SAP — a Thailand upload replaces only Thailand rows', async () => {
  const t = await thailandLogins();
  const XLSX = require('xlsx');
  const file = (rows) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Asset S4 (main code)', 'Description', 'Date', 'Currency', 'Cost Center', 'Quantity'], ...rows]), 'S'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }).toString('base64'); };
  assert.equal((await admin.post('/api/sap/apply', { xlsx_base64: file([['VN100000001', 'VN laptop', '2024-01-01', 'VND', 'VN01103107', 1]]), name: 'vn.xlsx' })).status, 200);
  const r = await t.admin.post('/api/sap/apply', { xlsx_base64: file([['TH200000001', 'TH laptop', '2024-01-01', 'THB', 'TH01100001', 1]]), name: 'th.xlsx' });
  assert.equal(r.status, 200, r.text);
  const all = JSON.stringify((await admin.get('/api/sap/mapping')).json);
  assert.ok(all.includes('VN100000001'), 'Vietnam SAP row kept');
  assert.ok(all.includes('TH200000001'), 'Thailand SAP row added');
  assert.ok(!JSON.stringify((await t.admin.get('/api/sap/mapping')).json).includes('VN100000001'), 'Thailand admin does not see Vietnam SAP rows');
});

test('scope: Network map — Vietnam site is read-only and invisible for Thailand users', async () => {
  const t = await thailandLogins();
  const d = await admin.post('/api/netmap/device', { site: 'Hayat Factory', hostname: 'VN-CORE-01', port_count: 4, port_prefix: 'Gi1/0/' });
  assert.equal(d.status, 200, d.text);
  const map = await t.editor.get('/api/netmap');
  assert.ok(!(map.json.sites || []).some(x => x.site === 'Hayat Factory'), 'site not listed');
  assert.equal((await t.editor.put('/api/netmap/port', { device_id: d.json.id, port: 'Gi1/0/1', peer_host: 'EVIL', vlan: '999' })).status, 403);
  assert.equal((await t.admin.del(`/api/netmap/device/${d.json.id}`)).status, 403);
  assert.equal((await t.admin.get('/api/netmap?site=Hayat%20Factory')).status, 403);
  assert.equal((await admin.put('/api/netmap/port', { device_id: d.json.id, port: 'Gi1/0/1', peer_host: 'SW-2', vlan: '10' })).status, 200, 'global admin still can');
});

test('scope: User Inventory report is for HR / IT only; repair history and server pictures follow the country', async () => {
  const t = await thailandLogins();
  assert.equal((await t.viewer.get('/api/reports/users.xlsx')).status, 403);
  assert.equal((await t.viewer.get('/api/reports/offboarding.xlsx')).status, 403);
  const vn = (await admin.post('/api/assets', { country: 'Vietnam', brand_model: 'VN repair', serial_no: 'TEST-SN-REP' })).json;
  assert.equal((await t.viewer.get(`/api/maintenance/by/asset/${vn.id}`)).status, 403);
  const srv = await admin.post('/api/servers', { country: 'Vietnam', hostname: 'VN-SRV-01', category: 'Server' });
  assert.equal(srv.status, 201, srv.text);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64').toString('base64');
  const ph = await t.admin.post('/api/servers/photos', { items: [{ server_id: srv.json.id, mime: 'image/png', b64: png }] });
  assert.ok(ph.status === 200 || ph.status === 403);
  assert.equal((await admin.get(`/api/servers/${srv.json.id}/photo`)).status, 404, 'Vietnam server picture not replaced by Thailand admin');
});

test('licence keys: viewers see the licence but not the key', async () => {
  const t = await thailandLogins();
  const l = await admin.post('/api/licenses', { name: 'Test Office', total_seats: 5, license_key: 'SECRET-KEY-123', country: 'Thailand' });
  assert.equal(l.status, 201, l.text);
  const v = await t.viewer.get(`/api/licenses/${l.json.id}`);
  assert.equal(v.status, 200, v.text);
  assert.notEqual(v.json.license_key, 'SECRET-KEY-123');
  assert.equal((await admin.get(`/api/licenses/${l.json.id}`)).json.license_key, 'SECRET-KEY-123');
});

// ── Code in pages and public links (security review PR 3) ──────────────────
const PNG_SIG = (() => {   // a real (blank) 300×120 PNG, like the signature pad makes
  const zlib = require('node:zlib');
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const w = 300, h = 120, ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 255); for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  for (let x = 20; x < 280; x++) { const y = 60 + Math.round(20 * Math.sin(x / 15)); raw.fill(0, y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3); }
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
})();

test('HR link: only leavers\' devices can be returned, and the signature must be a real picture', async () => {
  // Two Thailand staff with a laptop each; one is leaving.
  const mkPerson = (name, email, status) => app.sql("INSERT INTO personnel (country, display_name, email, status) VALUES ('Thailand', ?, ?, ?)", name, email, status);
  mkPerson('Stay Worker', 'stayw@hayat.com.tr', 'Active'); mkPerson('Leave Worker', 'leavew@hayat.com.tr', 'to be delete');
  const stay = (await admin.post('/api/assets', { country: 'Thailand', brand_model: 'Stay laptop', serial_no: 'TEST-HR-1', user_name: 'Stay Worker', ad_name: 'stayw' })).json;
  const leave = (await admin.post('/api/assets', { country: 'Thailand', brand_model: 'Leave laptop', serial_no: 'TEST-HR-2', user_name: 'Leave Worker', ad_name: 'leavew' })).json;
  const link = await admin.post('/api/hr-review/links', { country: 'Thailand' });
  const token = link.json.url.split('#t=')[1];
  const anon = client(app.base);
  const list = await anon.post('/api/hr-review/public/assets', { token });
  const ids = list.json.assets.map(a => a.id);
  assert.ok(ids.includes(leave.id) && !ids.includes(stay.id), 'only the leaver\'s laptop is listed');
  const ret = (asset_id, sig) => anon.post('/api/hr-review/public/return', { token, asset_id, reporter: 'HR Test', status: 'Stock', hr_signature: sig });
  assert.equal((await ret(stay.id, PNG_SIG)).status, 403, 'a working colleague\'s laptop cannot be returned');
  assert.equal((await ret(leave.id, 'data:image/png;base64,' + Buffer.from('x'.repeat(400)).toString('base64'))).status, 400, 'random bytes are not a signature');
  const ok = await ret(leave.id, PNG_SIG);
  assert.equal(ok.status, 200, ok.text);
});

test('My devices shared ("ask everyone") link: an answer is not a signature — no signed forms', async () => {
  app.sql("INSERT INTO personnel (country, display_name, email, status) VALUES ('Vietnam', 'Shared Answer', 'sharedans@hayat.com.tr', 'Active')");
  const c = await admin.post('/api/confirm/campaigns', { country: 'Vietnam' });
  assert.equal(c.status, 200, c.text);
  const token = c.json.url.split('#t=')[1];
  const anon = client(app.base);
  const v = await anon.post('/api/my-devices/verify', { token, email: 'sharedans@hayat.com.tr' });
  assert.equal(v.status, 200, v.text);
  const r = await anon.post('/api/my-devices/confirm', { token, email: 'sharedans@hayat.com.tr', items: [] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.shared, true);
  const pid = (await admin.get('/api/personnel?search=sharedans')).json;
  const person = (pid.data || pid.rows || pid)[0];
  const f = await admin.get(`/api/confirm-forms/person/${person.id}`);
  assert.equal(f.status, 404);
  assert.equal(f.json.shared, true);
});

test('Network map drawings are served sandboxed (an SVG cannot run script)', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
  const up = await admin.post('/api/netmap/drawings', { site: 'Hayat Factory', name: 'Test plan', mime: 'image/svg+xml', data_b64: svg });
  assert.equal(up.status, 200, up.text);
  const list = await admin.get('/api/netmap/drawings?site=Hayat%20Factory');
  const d = list.json.find(x => x.name === 'Test plan');
  const r = await admin.get(`/api/netmap/drawing/${d.id}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy') || '', /sandbox/);
});

// ── Backup: the nightly snapshot copies every table, and the check reads it back ──
test('backup snapshot holds every table and row, and passes the check', async () => {
  const { execFileSync } = require('node:child_process');
  const os = require('node:os');
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hayat-bak-')), 'snap.db');
  const env = { ...process.env, DB_PATH: app.dbPath }; delete env.TURSO_DATABASE_URL; delete env.TURSO_AUTH_TOKEN;
  execFileSync(process.execPath, ['scripts/db-snapshot.js', out], { cwd: ROOT, env, stdio: 'pipe' });
  const check = execFileSync(process.execPath, ['scripts/db-check.js', out, '--json'], { cwd: ROOT, stdio: 'pipe' }).toString();
  const snap = JSON.parse(check.trim().split('\n').pop());
  assert.equal(snap.ok, true);
  const live = JSON.parse(execFileSync(process.execPath, ['scripts/db-check.js', app.dbPath, '--json'], { cwd: ROOT, stdio: 'pipe' }).toString().trim().split('\n').pop());
  for (const t of ['assets', 'users', 'personnel', 'asset_docs', 'audit_log', 'net_devices', 'budget_item']) assert.equal(snap.counts[t], live.counts[t], `table ${t}`);
  assert.equal(Object.keys(snap.counts).length, Object.keys(live.counts).length, 'same number of tables');
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
});

test('every report downloads as Excel, PDF and HTML (no server error)', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes', 'reports.js'), 'utf8');
  const builtIn = [...src.slice(src.indexOf('const REPORTS = {')).matchAll(/^  async (\w+)\(req\)/gm)].map(m => m[1]);
  const extra = Object.keys(require(path.join(ROOT, 'lib', 'report-extra.js')).extraReports);
  const names = [...new Set([...builtIn, ...extra])];
  assert.ok(names.length >= 20, 'reports found: ' + names.join(', '));
  const bad = [];
  for (const n of names) for (const ext of ['xlsx', 'pdf', 'html']) {
    const r = await admin.get(`/api/reports/${n}.${ext}`, { timeout: 60000 });
    if (r.status !== 200) bad.push(`${n}.${ext} → ${r.status} ${r.text.slice(0, 100)}`);
  }
  assert.deepEqual(bad, []);
});

test('app status vs AD: Deleted but still in AD, and removed from AD but not Deleted, are found (Users + Leavers)', async () => {
  const last = '2026-12-20 01:00:00';
  app.sql("INSERT INTO app_meta (key, value) VALUES ('ad_last_import', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", last);
  app.sql("INSERT INTO app_meta (key, value) VALUES ('ad_import_countries', '[\"Vietnam\"]') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  // In the latest AD list (seen at the last upload) but Deleted here; and a Jira-ticket step whose AD account is gone.
  app.sql("INSERT INTO personnel (country, display_name, email, status, ad_seen_at) VALUES ('Vietnam', 'Still In AD', 'stillinad@hayat.com.tr', 'deleted', ?)", last);
  app.sql("INSERT INTO personnel (country, display_name, email, status, ad_seen_at) VALUES ('Vietnam', 'Gone From AD', 'gonefromad@hayat.com.tr', 'jira ticket', '2026-11-01 00:00:00')");
  const del = await admin.get('/api/personnel?ad=deleted_in_ad&limit=100');
  const delRows = del.json.data || [];
  assert.ok(delRows.some(p => p.email === 'stillinad@hayat.com.tr'), 'filter "Deleted here — AD still there"');
  assert.equal(delRows.find(p => p.email === 'stillinad@hayat.com.tr').ad_check.level, 'bad');
  const gone = (await admin.get('/api/personnel?ad=ad_gone&limit=100')).json.data || [];
  const g = gone.find(p => p.email === 'gonefromad@hayat.com.tr');
  assert.ok(g, 'filter "Removed from AD — not Deleted here"');
  assert.equal(g.ad_check.ad, 'gone');
  const lv = await admin.get('/api/leavers');
  assert.equal(lv.status, 200);
  const inLv = lv.json.list.find(p => p.email === 'stillinad@hayat.com.tr');
  assert.ok(inLv, 'Leavers lists a Deleted person whose AD account is still there');
  assert.equal(inLv.ad_check.level, 'bad');
  assert.equal(lv.json.list.find(p => p.email === 'gonefromad@hayat.com.tr').ad_check.level, 'info');
  const sum = await admin.get('/api/personnel/summary');
  assert.ok(sum.json.attention.deletedInAd >= 1 && sum.json.attention.adGone >= 1);
});

test('Assets "By user": a laptop just returned to Stock is at the top of "Last updated"', async () => {
  const c = await admin.post('/api/assets', { country: 'Vietnam', brand_model: 'Return Me T14', serial_no: 'TEST-RET-1', user_name: 'Ret User', ad_name: 'retuser', asset_type: 'Laptop' });
  assert.equal(c.status, 201, c.text);
  // (The database trigger stamps every change with the current second, so wait one second: the return is then the newest change.)
  await new Promise(r => setTimeout(r, 1100));
  const r = await admin.post(`/api/custody/asset/${c.json.id}/return`, { status: 'Stock', note: 'back', signature: PNG_SIG });
  assert.equal(r.status, 200, r.text);
  const list = await admin.get('/api/assets?group=user&sort=updated&limit=25');
  assert.equal(list.status, 200, list.text);
  const groups = list.json.groups || list.json.data || [];
  const first = groups[0];
  assert.ok(first && first.assets.some(a => a.id === c.json.id), 'the returned laptop is in the first row: ' + JSON.stringify(first && first.key));
  assert.equal(first.assets.find(a => a.id === c.json.id).status, 'Stock');
});

test('Leavers: Computer No on the line, one line per device after every upload, ticks are kept', async () => {
  const pid = Number(app.sql("INSERT INTO personnel (country, display_name, email, status) VALUES ('Vietnam', 'Dup Leaver', 'dupleaver@hayat.com.tr', 'to be delete')").lastInsertRowid);
  const a = await admin.post('/api/assets', { country: 'Vietnam', brand_model: 'E14', serial_no: 'TEST-LV-1', computer_no: 'VNTEST0256', user_name: 'Dup Leaver', ad_name: 'dupleaver', asset_type: 'Laptop' });
  assert.equal(a.status, 201, a.text);
  // What the old version left behind: a line per upload, one of them ticked by IT; and a device that is gone.
  const old = (id, label, by) => app.sql('INSERT INTO leaver_items (person_id, item, label, due_date, done_at, done_by) VALUES (?, ?, ?, ?, ?, ?)', pid, 'device:' + id, label, '2026-12-01', by ? '2026-12-02 08:00:00' : null, by || '');
  const PC = 'Intune / Entra: VNTEST0256 · 21JK — wipe / retire', PHONE = 'Intune / Entra: Dup phone · iPhone — wipe / retire', GONE = 'Intune / Entra: Old tablet · iPad — wipe / retire';
  old(900001, PC); old(900002, PC, 'viet'); old(900003, PHONE); old(900004, PHONE); old(900005, GONE); old(900006, GONE);
  const upload = () => { app.sql('DELETE FROM devices WHERE person_id = ?', pid);
    for (const [k, n, m] of [['K-PC', 'VNTEST0256', '21JK'], ['K-PH', 'Dup phone', 'iPhone']]) app.sql('INSERT INTO devices (device_key, name, model, person_id, country) VALUES (?, ?, ?, ?, ?)', k, n, m, pid, 'Vietnam'); };
  const items = async () => (await admin.get('/api/leavers')).json.list.find(p => p.id === pid).items;
  for (let i = 0; i < 3; i++) {
    upload(); const it = await items();
    assert.match(it.find(x => x.item === 'asset:' + a.json.id).label, /SN TEST-LV-1 · Computer No VNTEST0256$/);
    const dev = it.filter(x => x.item.startsWith('device:'));
    assert.equal(dev.length, 3, JSON.stringify(dev));
    assert.equal(dev.find(x => x.label === PC).done_by, 'viet', 'the tick made on a copy is kept');
    assert.equal(dev.find(x => x.label === PHONE).done_at, null);
    assert.equal(dev.find(x => x.label === GONE).done_by, 'system');
  }
  assert.equal((await admin.post(`/api/leavers/${pid}/item`, { item: 'device:K-PH', done: true })).status, 200);
  upload(); assert.ok((await items()).find(x => x.label === PHONE).done_at, 'still ticked after the next upload');
});

test('Budget: the Finance control file gives items, invoice numbers, forecast and explanations; hidden sheets are not read', async () => {
  const XLSX = require('xlsx'), core = require('../public/js/budget-core'), FX = require('../public/js/finance-items');
  const head = ['Period', 'S4 GL', 'Cost Center', 'CO object name', 'Document type', 'Document Number', 'Document Date', 'Posting Date', 'Document Header Text', 'Reference', 'Currency', 'Value in Obj. Crcy', 'Val/COArea Crcy', 'Name', 'Order', 'Cost element type', 'Year', 'Group (V/R)', 'Type of expense', 'PIC', 'Budget/Actual'];
  const row = (per, type, no, ref, amt, text, exp, kind) => [per, '77', 'VN0001104', 'IT', type, no, 48200, 48210, '', ref, 'VND', amt, kind === 'Actual' ? amt / 25000 : '', text, 'D1', exp + ' cost', kind === 'Actual' ? 2032 : '', 'Vietnam', exp, 'IT', kind];
  const data = [head,
    row('1', 'KR', '1', 'INV|9', 10000000, 'Internet leaseline/Phi internet NTT Tech HD1 01.32', 'Internet expense', 'Actual'),
    row('2', 'SA', '2', 'ACCRUE 02.32', 10000000, 'DP CP mang vp/Accrue Internet for office 02.32', 'Internet expense', 'Actual'),
    row('2', 'KR', '3', 'INV|1', 500000, 'IT tool_Drum HP, ink/ CP VPP 02.32', 'Copier', 'Actual'),
    row('2', 'KR', '4', 'INV|2', 500000, 'IT tool_Drum HP, ink/ CP VPP 02.32', 'Copier', 'Actual'),
    ...[1, 2, 3].map(m => row(String(m), '', '', '', 10000000, '', 'Internet expense', 'Budget')),
    row('1-12', '', '', '', 120000000, '', 'Internet expense', 'Forecast')];
  data[data.length - 1][11] = 120000000;
  const wb = XLSX.utils.book_new(), add = (n, r) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(r), n);
  add('Summary_By Department', [['Dept', 'New Account Hiyerarcy', 'FTM Comment', 'Comments & Actions'], ['IT', 'Copier cost', '', 'Reclass in Dec'], ['HR', 'Copier cost', '', 'not ours']]);
  add('Budget pivot table', [['IT', 'SECRET SALARY', 999]]);
  add('Opex Budget', [['', '', '', 'Explanation'], ['PIC', 'CC', 'Type of expenses', 'Explanation'], ['IT', 'VN0001104', 'Internet expense', 'Office line\nVND 10 mio / month']]);
  add('SAP data', data);
  const r = core.parseWithXLSX(XLSX, XLSX.write(wb, { type: 'buffer', bookType: 'xlsb' }), 'buffer', 'IT_Opex_Control_Table_Feb32.xlsb');
  assert.ok(!JSON.stringify(r).includes('SECRET') && !JSON.stringify(r).includes('not ours'));
  assert.equal((await admin.post('/api/budget/finance-import', { rows: r.finance, file_name: 'f.xlsb' })).status, 200);
  const d = (await admin.get('/api/budget')).json, fin = d.finance.filter(f => f.year === 2032);
  assert.equal(d.meta.finSources.find(x => x.year === 2032).actual_months, 2, 'the forecast is not a month');
  const b = FX.build(fin), net = b.lines.find(l => l.name === 'Internet expense');
  assert.equal(net.forecast, 120000000); assert.match(net.explain, /Office line · VND 10 mio/);
  assert.ok(fin.find(f => f.kind === 'Forecast').usd > 0, 'converted to USD');
  assert.equal(new Set(net.postings.map(p => p.item)).size, 1, 'invoice and accrual of the same line are one item');
  // Finance corrected the S4 GL during the year: budget and forecast are shown on the GL that is used now.
  const b2 = FX.build(fin.map(f => (f.kind === 'Actual' && f.expense_type === 'Internet expense' ? { ...f, s4_gl: '78' } : f)));
  const now = b2.cells.find(c => c.gl === '78'); assert.equal(now.forecast, 120000000); assert.equal(now.B[0], 10000000); assert.match(now.hint, /corrected by Finance/);
  assert.equal(b2.cells.filter(c => c.lkey === now.lkey).reduce((t, c) => t + c.B[0], 0), 10000000, 'moved, not counted twice');
  // Costs of one budget line corrected to a line without a budget: compared together.
  const adj = (exp, amount, id) => ({ kind: 'Actual', period: 3, cc: 'VN0001104', expense_type: exp, s4_gl: exp, amount, doc_type: 'SA', doc_no: '9', reference: 'ADJ IT 03.32', text: 'Adjust copier 03.32', id });
  const b3 = FX.build([...fin, adj('Internet expense', -900, 'a'), adj('Copier', 900, 'b')]);
  assert.deepEqual(b3.families.map(f => [f.budget.name, f.lines.length]), [['Internet expense', 2]]);
  assert.equal(FX.names(net.postings)[0], 'Internet leaseline / Phi internet NTT Tech HD1', 'the item is titled by its SAP name');
  assert.equal(b.posts.length, 4); assert.equal(b.notes.length, 1);
  assert.deepEqual(FX.checks(b, String).map(c => c.code), ['dup', 'accrual']);
  assert.equal((await admin.del('/api/budget/finance/Vietnam/2032')).status, 200);
});

// Last: switches "two-step login required" on, then off again.
test('two-step login required: a password alone cannot add a phone unless IT opened the set-up', async () => {
  const u = await admin.post('/api/users', { username: 'needs_mfa', password: 'mfa-pass-1', role: 'viewer' });
  assert.equal(u.status, 201);
  app.sql("UPDATE users SET mfa_enabled = 1, mfa_secret = 'JBSWY3DPEHPK3PXP' WHERE username = 'viet'");   // the admin has a phone
  assert.equal((await admin.put('/api/users/mfa-policy', { required: true })).status, 200);
  try {
    app.sql('UPDATE users SET mfa_enroll_until = 0 WHERE id = ?', u.json.id);   // the 72-hour window has passed
    const c = client(app.base);
    assert.equal((await c.login('needs_mfa', 'mfa-pass-1')).status, 200);
    assert.equal((await c.get('/api/assets')).status, 403, 'half signed in: nothing but the set-up');
    const closed = await c.post('/api/auth/mfa/setup');
    assert.equal(closed.status, 403, 'set-up refused: ' + closed.text);
    assert.equal((await admin.post(`/api/users/${u.json.id}/mfa-reset`)).status, 200);   // IT: "Allow 2-step set-up"
    const c2 = client(app.base);
    assert.equal((await c2.login('needs_mfa', 'mfa-pass-1')).status, 200);
    const open = await c2.post('/api/auth/mfa/setup');
    assert.equal(open.status, 200, open.text);
    assert.ok(open.json.qr);
  } finally {
    assert.equal((await admin.put('/api/users/mfa-policy', { required: false })).status, 200);
    app.sql("UPDATE users SET mfa_enabled = 0, mfa_secret = '' WHERE username = 'viet'");
  }
});
