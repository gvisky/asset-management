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
