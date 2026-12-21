/* Test kit: starts the real app on a throw-away database, signs in, and calls the API like the browser does.
   Nothing touches db/assets.db or the live server. Uses only Node's built-in modules (node:test, fetch, node:sqlite). */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

async function startApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hayat-test-'));
  const dbPath = path.join(dir, 'test.db');
  const port = 30000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, PORT: String(port), DB_PATH: dbPath, NODE_ENV: 'test', IMPORTS_ENABLED: '1', ADMIN_PASS: 'viet123' };
  delete env.TURSO_DATABASE_URL; delete env.TURSO_AUTH_TOKEN;   // always the local throw-away file
  const proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (proc.exitCode !== null) throw new Error('The app stopped while starting:\n' + log);
    try { const r = await fetch(base + '/api/version'); if (r.ok) break; } catch { /* not up yet */ }
    if (i > 300) throw new Error('The app did not start in 60 s:\n' + log);
    await new Promise(r => setTimeout(r, 200));
  }
  // Test set-up in the throw-away database: the seeded admin is an IT admin; two-step login off (no phone in CI).
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.prepare("UPDATE users SET team = 'IT' WHERE username = 'viet'").run();
  db.prepare("INSERT INTO app_meta (key, value) VALUES ('mfa_required', '0') ON CONFLICT(key) DO UPDATE SET value = '0'").run();
  db.close();
  return {
    base, dbPath, log: () => log,
    // Change the throw-away database directly (test set-up only), e.g. sql("UPDATE users SET … WHERE id = ?", 3).
    sql(q, ...args) { const d = new DatabaseSync(dbPath); try { return d.prepare(q).run(...args); } finally { d.close(); } },
    async stop() { proc.kill(); await new Promise(r => proc.once('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

// A signed-in (or anonymous) client. call(method, path, body) → { status, json, text, headers }
function client(base) {
  let cookie = '';
  const call = async (method, p, body, opts = {}) => {
    const r = await fetch(base + p, {
      method, redirect: 'manual', signal: AbortSignal.timeout(opts.timeout || 20000),
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    if (set.length) cookie = set.map(c => c.split(';')[0]).join('; ');
    const buf = Buffer.from(await r.arrayBuffer());
    const text = buf.toString('utf8');
    let json; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json, text, buf, headers: r.headers };
  };
  return {
    call,
    get: (p, o) => call('GET', p, undefined, o), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b ?? {}), del: (p) => call('DELETE', p),
    async login(username, password) { const r = await call('POST', '/api/auth/login', { username, password }); return r; },
  };
}

// Every GET route without a ":param" in the code: [{ file, path }] (for the "no page crashes" sweep).
function plainGetRoutes() {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const mounts = [...server.matchAll(/app\.use\('(\/api\/[^']+)',\s*require\('\.\/routes\/([\w-]+)'\)\)/g)].map(m => ({ prefix: m[1], file: m[2] }));
  const out = [];
  for (const { prefix, file } of mounts) {
    const src = fs.readFileSync(path.join(ROOT, 'routes', file + '.js'), 'utf8');
    for (const m of src.matchAll(/\brouter\.get\('([^']*)'/g)) {
      if (m[1].includes(':') || m[1].includes('*')) continue;
      out.push({ file, path: (prefix + (m[1] === '/' ? '' : m[1])) });
    }
  }
  return out;
}

module.exports = { startApp, client, plainGetRoutes, ROOT };
