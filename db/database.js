// Dual-mode database layer.
//
//  • LOCAL  (default): uses Node's built-in SQLite (node:sqlite) on a local file.
//                      Great for development and single-machine use.
//  • CLOUD  (when TURSO_DATABASE_URL is set): uses Turso (libSQL) — a free,
//                      shared cloud database so many users in different locations
//                      see the same live data. No credit card required.
//
// All access goes through the async get() / all() / run() / script() helpers,
// so the rest of the app is identical regardless of which backend is active.

const path = require('path');
const fs = require('fs');
const { hashPassword } = require('./auth-utils');

const TURSO_URL   = process.env.TURSO_DATABASE_URL;
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN;
const USE_TURSO   = !!TURSO_URL;

let backend = null;   // { get, all, run, script }
let ready   = null;   // Promise that resolves once schema + seed are done

// ── Public async API ──────────────────────────────────────────────────────
async function init() {
  if (ready) return ready;
  ready = setup();
  return ready;
}
async function get(sql, args = [])  { await init(); return backend.get(sql, args); }
async function all(sql, args = [])  { await init(); return backend.all(sql, args); }
async function run(sql, args = [])  { await init(); return backend.run(sql, args); }
async function script(sql)          { await init(); return backend.script(sql); }
// Run many write statements ([{ sql, args }]) in one transaction — used by big imports
// (thousands of rows) so Turso gets a few round trips instead of one per row.
// Each request is also kept under ~512 KB: Turso rejects request bodies of about 2 MB+
// (a big CSV import easily exceeds that when chunked by statement count alone).
const BATCH_MAX_BYTES = 256 * 1024;
const stmtBytes = (st) => String(st.sql).length + 16 +
  (st.args || []).reduce((n, a) => n + 24 + (a == null ? 4 : String(a).length * (/[^\x00-\x7f]/.test(String(a)) ? 3 : 1)), 0);
// Split statements into requests of at most `chunk` statements and ~BATCH_MAX_BYTES each.
function splitBatches(stmts, chunk = 100) {
  const out = [];
  let cur = [], bytes = 0;
  for (const st of stmts) {
    const b = stmtBytes(st);
    if (cur.length && (cur.length >= chunk || bytes + b > BATCH_MAX_BYTES)) { out.push(cur); cur = []; bytes = 0; }
    cur.push(st); bytes += b;
  }
  if (cur.length) out.push(cur);
  return out;
}
async function batch(stmts, chunk = 100) {
  await init();
  for (const part of splitBatches(stmts, chunk)) await runBatchPart(part, 0);
}
// A batch is one transaction: if a request fails nothing of it was applied, so it is safe to
// retry. On failure, split the request in half (a too-big request is the usual cause on Turso)
// and retry; a single statement is retried twice after a short pause (network hiccups).
// Callers keep their statements idempotent in case a request succeeded but its reply was lost.
const pause = (ms) => new Promise(r => setTimeout(r, ms));
async function runBatchPart(part, attempt) {
  try {
    await backend.batch(part);
  } catch (e) {
    if (part.length > 1) {
      const mid = Math.ceil(part.length / 2);
      await runBatchPart(part.slice(0, mid), 0);
      await runBatchPart(part.slice(mid), 0);
      return;
    }
    if (attempt < 2) { await pause(800 * (attempt + 1)); return runBatchPart(part, attempt + 1); }
    throw e;
  }
}
// Readable error text, including the network cause hidden behind "fetch failed".
function errorText(e) {
  if (!e) return 'unknown error';
  const parts = [e.message || String(e)];
  let c = e.cause, depth = 0;
  while (c && depth++ < 3) { parts.push(c.code ? `${c.code}${c.message ? ' ' + c.message : ''}` : (c.message || String(c))); c = c.cause; }
  return [...new Set(parts.filter(Boolean))].join(' — ');
}

// ── Backend setup ───────────────────────────────────────────────────────────
async function setup() {
  if (USE_TURSO) {
    const { createClient } = require('@libsql/client/web');
    const client = createClient({ url: TURSO_URL, authToken: TURSO_TOKEN });
    // Turso closes idle HTTP connections. If the event loop was busy (e.g. parsing a big CSV) when
    // that happened, the next request can go out on the dead connection and fail with "fetch failed /
    // other side closed". Such a request never reached the database, so it is retried on a new one.
    const isDropped = (e) => {
      const txt = `${e && e.message} ${e && e.cause && (e.cause.code || '')} ${e && e.cause && (e.cause.message || '')}`;
      return /fetch failed|other side closed|UND_ERR_SOCKET|ECONNRESET|EPIPE|socket hang up|ETIMEDOUT/i.test(txt);
    };
    const execute = async (stmt) => {
      for (let attempt = 0; ; attempt++) {
        try { return await client.execute(stmt); }
        catch (e) {
          if (attempt >= 2 || !isDropped(e)) throw e;
          await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
        }
      }
    };
    backend = {
      async get(sql, args = []) { const r = await execute({ sql, args }); return r.rows[0]; },
      async all(sql, args = []) { const r = await execute({ sql, args }); return r.rows; },
      async run(sql, args = []) {
        const r = await execute({ sql, args });
        return {
          changes: Number(r.rowsAffected || 0),
          lastInsertRowid: r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null,
        };
      },
      async script(sql) { await client.executeMultiple(sql); },
      async batch(stmts) { await client.batch(stmts.map(s => ({ sql: s.sql, args: s.args || [] })), 'write'); },
    };
    console.log('[db] Using Turso cloud database (shared)');
  } else {
    const { DatabaseSync } = require('node:sqlite');
    const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'assets.db');
    const db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    backend = {
      async get(sql, args = []) { return db.prepare(sql).get(...args); },
      async all(sql, args = []) { return db.prepare(sql).all(...args); },
      async run(sql, args = []) {
        const r = db.prepare(sql).run(...args);
        return {
          changes: r.changes,
          lastInsertRowid: r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null,
        };
      },
      async script(sql) { db.exec(sql); },
      async batch(stmts) {
        db.exec('BEGIN');
        try { for (const st of stmts) db.prepare(st.sql).run(...(st.args || [])); db.exec('COMMIT'); }
        catch (e) { db.exec('ROLLBACK'); throw e; }
      },
    };
    console.log('[db] Using local SQLite file:', DB_PATH);
  }

  // Seed/setup uses backend directly (not the public helpers) to avoid
  // re-entering init() before it has resolved.
  await initSchema();
  await migrate();
  await seedUsers();
  await ensureOwner();
  await checkDefaultPasswords();
  await seedAssets();
  await seedPersonnel();
  await seedServers();
  await mapCostCenters();
  await backfillPersonnelDept();
  await clearNonVnPersonnelDept();
  await applyRealInventory();
  await applyScreenFill();
  await applyHtComputerNoFill();
  await applyPtSerialFill();
  await applyTlTabletFill();
  await seedBudget();
  await migrateBudgetItems();
  await seedGlMap();
}

// Seed/refresh the Turkish GL → Local GL map from gl-map-seed.json. Version-keyed.
async function seedGlMap() {
  const META_KEY = 'gl_map_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const seedPath = path.join(__dirname, 'gl-map-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[seed] gl-map-seed.json parse failed:', e.message); return; }
  await backend.run('DELETE FROM gl_map');
  let n = 0;
  for (const r of recs) {
    const k = String(r.gl_tr_no || '').trim();
    if (!k) continue;
    await backend.run('INSERT INTO gl_map (gl_tr_no, local_gl) VALUES (?, ?) ON CONFLICT(gl_tr_no) DO UPDATE SET local_gl = excluded.local_gl',
      [k, String(r.local_gl || '').trim()]);
    n++;
  }
  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [META_KEY, `inserted=${n}`]);
  console.log(`[seed] gl_map: ${n} rows`);
}

// Seed/refresh budget_line from budget-seed.json. Version-keyed: bumping
// META_KEY replaces the prior dataset wherever the seed file is present (local).
// Environments without the seed file (financial data kept out of Git) are left
// untouched.
const BUDGET_COLS = ['country', 'company', 'department', 'proj_group', 'proj_category', 'program', 'project',
  'sub_project', 'pyp_name', 'oc', 'gl_tr_no', 'gl_tr_name', 'wbs', 'proje_no', 'proje_name',
  'y2025_actual', 'y2026_budget', 'ja_budget', 'ja_actual', 'm2026_budget', 'm2026_af'];
async function seedBudget() {
  const META_KEY = 'budget_seed_v3';   // v3 = Sheet1 line-item format
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const seedPath = path.join(__dirname, 'budget-seed.json');
  if (!fs.existsSync(seedPath)) return;   // nothing to load here
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[seed] budget-seed.json parse failed:', e.message); return; }

  await backend.run('DELETE FROM budget_line');
  const ph = BUDGET_COLS.map(() => '?').join(',');
  let n = 0;
  for (const r of recs) {
    const vals = BUDGET_COLS.map(c => {
      const v = r[c];
      if (c === 'm2026_budget' || c === 'm2026_af') return JSON.stringify(Array.isArray(v) ? v : []);
      return v == null ? '' : v;
    });
    await backend.run(`INSERT INTO budget_line (${BUDGET_COLS.join(',')}) VALUES (${ph})`, vals);
    n++;
  }
  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [META_KEY, `inserted=${n}`]);
  console.log(`[seed] budget_line: ${n} rows (v3)`);
}

// One-time copy of the legacy 2026 budget_line rows (budget 2026.xlsx, actual
// Jan–Apr) into budget_item, so the existing data shows on the new multi-year
// page until the B-F report for that country is imported.
async function migrateBudgetItems() {
  const META_KEY = 'budget_item_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const have = await backend.get('SELECT COUNT(*) AS n FROM budget_item');
  let n = 0;
  if (!(have && Number(have.n))) {
    const rows = await backend.all('SELECT * FROM budget_line');
    const arr = (t) => { try { const a = JSON.parse(t || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
    for (const r of rows) {
      await backend.run(`INSERT INTO budget_item (country, year, kind, company, department, proj_group, proj_category,
        program, project, sub_project, oc, gl_no, gl_name, proje_no, proje_name, pyp_ecc, pyp_ecc_name,
        m_budget, m_actual, actual_months, source_file, imported_at)
        VALUES (?, 2026, 'legacy', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 4, 'budget 2026.xlsx', ?)`,
      [r.country, r.company || '', r.department || '', r.proj_group || '', r.proj_category || '', r.program || '',
        r.project || '', r.sub_project || '', r.oc || '', r.gl_tr_no || '', r.gl_tr_name || '', r.proje_no || '',
        r.proje_name || '', r.wbs || '', r.pyp_name || '', JSON.stringify(arr(r.m2026_budget)),
        JSON.stringify(arr(r.m2026_af)), new Date().toISOString()]);
      n++;
    }
  }
  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [META_KEY, `copied=${n}`]);
  if (n) console.log(`[migrate] budget_item: copied ${n} legacy 2026 rows`);
}

// One-time fill from tl.xlsx (tl-fill-seed.json). Each row is a Tablet asset.
// These already carry their serials from the main seed, but were seeded before
// the asset_type column existed, so on older deploys their asset_type is blank
// and they don't appear under the Tablet filter. Set asset_type='Tablet' where
// blank; only fill Serial # if it is somehow blank/placeholder (never overwrite,
// and the DB/seed serials — with leading zeros — are authoritative over the
// file's number-truncated ones).
async function applyTlTabletFill() {
  const META_KEY = 'tl_tablet_fill_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const seedPath = path.join(__dirname, 'tl-fill-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[map] tl-fill-seed.json parse failed:', e.message); return; }

  let updated = 0, typed = 0;
  for (const r of recs) {
    const code = (r.asset_code || '').trim();
    const sn = (r.serial_no || '').trim();
    if (!code) continue;
    const a = await backend.get(
      `SELECT id, serial_no, asset_type FROM assets WHERE deleted_at IS NULL
         AND (LOWER(asset_code) = LOWER(?) OR LOWER(asset_s4) = LOWER(?))
       ORDER BY id ASC LIMIT 1`, [code, code]);
    if (!a) continue;
    const sets = [], vals = [];
    if (isBlankish(a.asset_type)) { sets.push("asset_type = 'Tablet'"); typed++; }
    if (sn && isBlankish(a.serial_no)) { sets.push('serial_no = ?'); vals.push(sn); }
    if (!sets.length) continue;
    await backend.run(`UPDATE assets SET ${sets.join(', ')} WHERE id = ?`, [...vals, a.id]);
    updated++;
  }

  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, `updated=${updated},typed=${typed}`]);
  console.log(`[map] TL tablet fill: ${updated} updated (${typed} got asset_type=Tablet)`);
}

// One-time fill from PT.xlsx (pt-fill-seed.json). Each row is a Printer asset.
// Match by Asset Code and fill Serial # where blank/placeholder — never
// overwrites a real serial.
async function applyPtSerialFill() {
  const META_KEY = 'pt_serial_fill_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const seedPath = path.join(__dirname, 'pt-fill-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[map] pt-fill-seed.json parse failed:', e.message); return; }

  let updated = 0;
  for (const r of recs) {
    const code = (r.asset_code || '').trim();
    const sn = (r.serial_no || '').trim();
    if (!code || !sn) continue;
    const a = await backend.get(
      `SELECT id, serial_no FROM assets WHERE deleted_at IS NULL
         AND (LOWER(asset_code) = LOWER(?) OR LOWER(asset_s4) = LOWER(?))
       ORDER BY (asset_type = 'Printer') DESC, id ASC LIMIT 1`, [code, code]);
    if (!a) continue;
    if (!isBlankish(a.serial_no)) continue; // never overwrite a real serial
    await backend.run('UPDATE assets SET serial_no = ? WHERE id = ?', [sn, a.id]);
    updated++;
  }

  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, `updated=${updated}`]);
  console.log(`[map] PT serial fill: ${updated} printers updated`);
}

// One-time fill from HT.xlsx (ht-fill-seed.json). Every row in that file is a
// "Hand terminals" asset. Match each row by Asset Code, fill Computer No (MAC
// address) where blank, and set asset_type = 'Hand terminals' where blank — so
// the records show up under the Hand Terminal filter (with their MAC) on every
// environment, even where the cost-center import created them without a type.
function isBlankish(v) {
  const s = (v == null ? '' : String(v)).trim().toLowerCase();
  return s === '' || s === 'none' || s === 'null' || s === 'n/a' || s === 'na' || s === '-' || s === '—';
}

async function applyHtComputerNoFill() {
  const META_KEY = 'ht_computer_no_fill_v3';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const seedPath = path.join(__dirname, 'ht-fill-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[map] ht-fill-seed.json parse failed:', e.message); return; }

  let updated = 0, typed = 0;
  for (const r of recs) {
    const code = (r.asset_code || '').trim();
    const cn = (r.computer_no || '').trim();
    if (!code) continue;
    const a = await backend.get(
      `SELECT id, computer_no, asset_type FROM assets WHERE deleted_at IS NULL
         AND (LOWER(asset_code) = LOWER(?) OR LOWER(asset_s4) = LOWER(?))
       ORDER BY id ASC LIMIT 1`, [code, code]);
    if (!a) continue;
    const sets = [], vals = [];
    // Fill MAC when the stored value is empty OR a placeholder like "None"/"none"/"null".
    if (cn && isBlankish(a.computer_no)) { sets.push('computer_no = ?'); vals.push(cn); }
    if (isBlankish(a.asset_type)) { sets.push("asset_type = 'Hand terminals'"); typed++; }
    if (!sets.length) continue;
    await backend.run(`UPDATE assets SET ${sets.join(', ')} WHERE id = ?`, [...vals, a.id]);
    updated++;
  }

  // Clean up display: turn any leftover placeholder Computer No on Hand terminals
  // into a true blank so the UI shows "—" instead of the literal "None"/"null".
  const cleaned = await backend.run(
    `UPDATE assets SET computer_no = '' WHERE asset_type = 'Hand terminals' AND deleted_at IS NULL
       AND LOWER(TRIM(computer_no)) IN ('none','null','n/a','na','-','—')`);

  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, `updated=${updated},typed=${typed}`]);
  console.log(`[map] HT fill v3: ${updated} updated (${typed} typed), placeholder Computer No cleaned`);
}

// One-time fill from screen.xlsx (screen-fill-seed.json): match each monitor by
// Asset Code (preferring the 'Screen'-typed record) and fill Serial # (only when
// blank — never overwrite) and set Location = 'Office'.
async function applyScreenFill() {
  const META_KEY = 'screen_fill_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const seedPath = path.join(__dirname, 'screen-fill-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[map] screen-fill-seed.json parse failed:', e.message); return; }

  let updated = 0;
  for (const r of recs) {
    const code = (r.asset_code || '').trim();
    if (!code) continue;
    const a = await backend.get(
      `SELECT id, serial_no FROM assets WHERE deleted_at IS NULL
         AND (LOWER(asset_code) = LOWER(?) OR LOWER(asset_s4) = LOWER(?))
       ORDER BY (asset_type = 'Screen') DESC, id ASC LIMIT 1`, [code, code]);
    if (!a) continue;
    const serial = (r.serial_no || '').trim();
    const newSerial = (a.serial_no && a.serial_no.trim()) ? a.serial_no : serial; // never overwrite
    await backend.run('UPDATE assets SET serial_no = ?, location = ? WHERE id = ?', [newSerial, 'Office', a.id]);
    updated++;
  }

  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, `updated=${updated}`]);
  console.log(`[map] Screen fill: ${updated} screens set Location=Office + serial`);
}

// One-time reconciliation from the "Real Inventory list" (real-inventory-seed.json).
// Matches each row to an asset by ECC code → serial → S4 and overwrites the
// file's fields (file wins where it has a value; blanks are left alone). Rows
// that match nothing (Malaysia/Thailand laptops) are inserted. Missing users are
// added, and Vietnam users' department/cost-center are synced from their asset.
async function applyRealInventory() {
  const META_KEY = 'real_inventory_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const seedPath = path.join(__dirname, 'real-inventory-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[map] real-inventory-seed.json parse failed:', e.message); return; }

  const FIELDS = ['asset_code', 'asset_s4', 'serial_no', 'computer_no', 'ad_name', 'user_name', 'brand_model',
    'asset_type', 'cost_center', 'cost_center_desc', 'ecc_cc', 'asset_description', 'mk', 'country', 'location',
    'department', 'status', 'date_assigned', 'purchase_date', 'warranty_expiry', 'vendor', 'cost', 'po_number', 'remark'];
  const VALID_STATUS = ['Active', 'Broken', 'Stock'];
  const VALID_COUNTRY = ['Vietnam', 'Thailand', 'Malaysia'];

  let updated = 0, inserted = 0, usersAdded = 0;
  for (const r of recs) {
    let a = null;
    if (r.asset_code) a = await backend.get('SELECT * FROM assets WHERE LOWER(asset_code) = LOWER(?) AND deleted_at IS NULL', [r.asset_code]);
    if (!a && r.serial_no) a = await backend.get('SELECT * FROM assets WHERE LOWER(serial_no) = LOWER(?) AND deleted_at IS NULL', [r.serial_no]);
    if (!a && r.asset_s4) a = await backend.get('SELECT * FROM assets WHERE asset_s4 = ? AND deleted_at IS NULL', [r.asset_s4]);

    if (a) {
      const sets = [], vals = [];
      for (const f of FIELDS) {
        const v = r[f];
        if (v === undefined || v === null || v === '') continue;     // never blank existing data
        if (f === 'status' && !VALID_STATUS.includes(v)) continue;
        if (f === 'country' && !VALID_COUNTRY.includes(v)) continue;
        sets.push(`${f} = ?`); vals.push(v);
      }
      if (sets.length) { await backend.run(`UPDATE assets SET ${sets.join(', ')} WHERE id = ?`, [...vals, a.id]); updated++; }
    } else {
      if (r.serial_no) {
        const dup = await backend.get('SELECT id FROM assets WHERE LOWER(serial_no) = LOWER(?) AND deleted_at IS NULL', [r.serial_no]);
        if (dup) continue;
      }
      const status = VALID_STATUS.includes(r.status) ? r.status : 'Active';
      const country = VALID_COUNTRY.includes(r.country) ? r.country : 'Vietnam';
      await backend.run(
        `INSERT INTO assets (asset_code, asset_s4, serial_no, computer_no, ad_name, user_name, brand_model,
            asset_type, cost_center, cost_center_desc, ecc_cc, asset_description, mk, country, location,
            department, status, date_assigned, purchase_date, warranty_expiry, vendor, cost, po_number, remark, history_usage)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [r.asset_code, r.asset_s4, r.serial_no, r.computer_no, r.ad_name, r.user_name, r.brand_model,
         r.asset_type, r.cost_center, r.cost_center_desc, r.ecc_cc, r.asset_description, r.mk, country, r.location,
         r.department, status, r.date_assigned, r.purchase_date, r.warranty_expiry, r.vendor, r.cost, r.po_number, r.remark,
         'Imported from Real Inventory list']);
      inserted++;
    }
  }

  // Add any users (by AD Name) not already in the User Inventory. Email local-part
  // is kept equal to the AD Name so the asset↔user link works.
  const seenAd = new Set();
  for (const r of recs) {
    const ad = (r.ad_name || '').trim().toLowerCase();
    if (!ad || seenAd.has(ad)) continue;
    seenAd.add(ad);
    const found = await backend.get(
      "SELECT id FROM personnel WHERE instr(email,'@') > 0 AND LOWER(substr(email,1,instr(email,'@')-1)) = ?", [ad]);
    if (found) continue;
    const country = VALID_COUNTRY.includes(r.country) ? r.country : 'Vietnam';
    const fileLp = (r.email && r.email.includes('@')) ? r.email.split('@')[0].toLowerCase() : '';
    const email = (fileLp === ad) ? r.email : `${r.ad_name}@hayat.com.tr`;
    await backend.run(
      "INSERT INTO personnel (country, display_name, email, status, touched) VALUES (?, ?, ?, 'Active', 1)",
      [country, r.user_name || r.ad_name, email]);
    usersAdded++;
  }

  // Sync Vietnam users' Department / Cost Center from their linked asset.
  const subA = (col) => `(SELECT a.${col} FROM assets a WHERE a.deleted_at IS NULL AND a.${col} <> ''
        AND instr(personnel.email,'@') > 0 AND LOWER(a.ad_name) = LOWER(substr(personnel.email,1,instr(personnel.email,'@')-1))
        ORDER BY a.id LIMIT 1)`;
  await backend.run(
    `UPDATE personnel SET department = COALESCE(${subA('department')}, department),
        cost_center = COALESCE(${subA('cost_center')}, cost_center) WHERE country = 'Vietnam'`);

  await backend.run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, `updated=${updated},inserted=${inserted},usersAdded=${usersAdded}`]);
  console.log(`[map] Real Inventory reconciliation: ${updated} assets updated, ${inserted} added, ${usersAdded} users added`);
}

// Thailand & Malaysia use a different (not-yet-defined) Cost Center / Department
// scheme, so don't carry the Vietnam values for them — blank them once.
async function clearNonVnPersonnelDept() {
  const META_KEY = 'personnel_nonvn_blank_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const res = await backend.run(
    "UPDATE personnel SET department = '', cost_center = '' WHERE country IN ('Thailand','Malaysia')");
  await backend.run(
    'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, String(res.changes || 0)]);
  console.log(`[map] Cleared VN dept/cost-center for ${res.changes || 0} TH/MY people`);
}

// Seed each person's Department / Cost Center from their linked assets (matched
// by AD Name = email local-part). One-time; runs after the cost-center mapping.
async function backfillPersonnelDept() {
  const META_KEY = 'personnel_dept_backfill_v1';
  if (await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY])) return;
  const sub = (col) =>
    `(SELECT a.${col} FROM assets a
        WHERE a.deleted_at IS NULL AND a.${col} <> '' AND instr(personnel.email,'@') > 0
          AND LOWER(a.ad_name) = LOWER(substr(personnel.email, 1, instr(personnel.email,'@') - 1))
        ORDER BY a.id LIMIT 1)`;
  const res = await backend.run(
    `UPDATE personnel SET
        department  = COALESCE(${sub('department')}, department),
        cost_center = COALESCE(${sub('cost_center')}, cost_center)
      WHERE instr(email,'@') > 0 AND (department IS NULL OR department = '')`);
  await backend.run(
    'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, String(res.changes || 0)]);
  console.log(`[map] Personnel department/cost-center backfilled for ${res.changes || 0} people`);
}

// Mapping of the Accounting team's cost-center / SAP data onto assets.
// Links on asset_code == "Asset code ECC" and fills Cost Center, ECC CC, Asset S4,
// Asset Description, Cost Center Description, Department (= Cost Center Description),
// plus Purchase Date and Cost. Assets in the file that don't yet exist are created.
// Runs after assets are seeded; guarded by app_meta so it applies once per version.
// Bump META_KEY to re-run after a new accounting file is dropped in.
async function mapCostCenters() {
  const META_KEY = 'cost_center_mapped_v3';
  const done = await backend.get('SELECT value FROM app_meta WHERE key = ?', [META_KEY]);
  if (done) return;
  const seedPath = path.join(__dirname, 'cost-center-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let recs;
  try { recs = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[map] cost-center-seed.json parse failed:', e.message); return; }

  let updated = 0, inserted = 0;
  for (const r of recs) {
    const code = (r.asset_code_ecc || '').toString().trim();
    if (!code) continue;
    const dept = r.cost_center_desc || '';   // Department is overwritten from the cost-center description

    const existing = await backend.get(
      'SELECT id FROM assets WHERE LOWER(asset_code) = LOWER(?) AND deleted_at IS NULL', [code]);
    if (existing) {
      // Update every asset sharing this code (some legacy rows duplicate an asset_code).
      const res = await backend.run(
        `UPDATE assets SET
           cost_center = ?, ecc_cc = ?, asset_s4 = ?, asset_description = ?, cost_center_desc = ?,
           department    = CASE WHEN ? <> '' THEN ? ELSE department END,
           purchase_date = CASE WHEN ? <> '' THEN ? ELSE purchase_date END,
           cost          = CASE WHEN ? <> '' THEN ? ELSE cost END
         WHERE LOWER(asset_code) = LOWER(?) AND deleted_at IS NULL`,
        [r.cost_center || '', r.ecc_cc || '', r.asset_s4 || '', r.asset_description || '', r.cost_center_desc || '',
         dept, dept, r.purchase_date || '', r.purchase_date || '', r.cost || '', r.cost || '', code]);
      if (res.changes) updated += res.changes;
    } else {
      // New asset from the accounting file. Skip if it was already inserted (by Asset S4).
      const byS4 = r.asset_s4
        ? await backend.get('SELECT id FROM assets WHERE asset_s4 = ? AND deleted_at IS NULL', [r.asset_s4])
        : null;
      if (byS4) continue;
      await backend.run(
        `INSERT INTO assets
           (country, status, department, brand_model, asset_code, history_usage,
            purchase_date, cost, cost_center, ecc_cc, asset_s4, asset_description, cost_center_desc)
         VALUES ('Vietnam', 'Active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [dept, r.asset_description || '', code, 'Imported from Accounting cost-center file',
         r.purchase_date || '', r.cost || '', r.cost_center || '', r.ecc_cc || '',
         r.asset_s4 || '', r.asset_description || '', dept]);
      inserted++;
    }
  }
  await backend.run(
    'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEY, `updated=${updated},inserted=${inserted}`]);
  console.log(`[map] Cost-center / SAP mapping: updated ${updated}, inserted ${inserted} assets`);
}

// On first boot with empty servers, load db/servers-seed.json if present.
async function seedServers() {
  const { c } = await backend.get('SELECT COUNT(*) AS c FROM servers');
  if (Number(c) > 0) return;
  const seedPath = path.join(__dirname, 'servers-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let rows;
  try { rows = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[seed] servers-seed.json parse failed:', e.message); return; }
  for (const r of rows) {
    await backend.run(
      `INSERT INTO servers (country, location, hostname, brand_model, producer, category, serial_no, asset_code,
         role, status, purchase_date, vendor, cost, remark)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.country || 'Vietnam', r.location || '', r.hostname || '', r.brand_model || '',
       r.producer || '', r.category || '', r.serial_no || '', r.asset_code || '', r.role || '', r.status || 'Active',
       r.purchase_date || '', r.vendor || '', r.cost || '', r.remark || '']
    );
  }
  console.log(`[seed] Loaded ${rows.length} servers`);
}

async function initSchema() {
  await backend.script(`
    CREATE TABLE IF NOT EXISTS assets (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      location        TEXT    NOT NULL DEFAULT '',
      country         TEXT    NOT NULL DEFAULT 'Vietnam',
      department      TEXT    DEFAULT '',
      computer_no     TEXT    DEFAULT '',
      brand_model     TEXT    DEFAULT '',
      date_assigned   TEXT    DEFAULT '',
      serial_no       TEXT    DEFAULT '',
      mk              TEXT    DEFAULT '',
      asset_code      TEXT    DEFAULT '',
      user_name       TEXT    DEFAULT '',
      ad_name         TEXT    DEFAULT '',
      history_usage   TEXT    DEFAULT '',
      remark          TEXT    DEFAULT '',
      status          TEXT    NOT NULL DEFAULT 'Active'
                              CHECK(status IN ('Active','Broken','Stock')),
      created_at      TEXT    DEFAULT (datetime('now')),
      updated_at      TEXT    DEFAULT (datetime('now'))
    );

    CREATE TRIGGER IF NOT EXISTS assets_updated_at
    AFTER UPDATE ON assets
    BEGIN
      UPDATE assets SET updated_at = datetime('now') WHERE id = NEW.id;
    END;

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT    NOT NULL UNIQUE,
      full_name     TEXT    DEFAULT '',
      password_hash TEXT    NOT NULL,
      role          TEXT    NOT NULL DEFAULT 'viewer'
                            CHECK(role IN ('admin','editor','viewer')),
      country       TEXT    DEFAULT NULL,   -- NULL = sees all countries; else limited to that country
      team          TEXT    DEFAULT NULL,   -- 'IT' or 'HR' (for the User Inventory page)
      asset_access  INTEGER NOT NULL DEFAULT 1,  -- 0 = cannot see Asset Inventory (e.g. HR-only users)
      created_at    TEXT    DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );

    -- Budget tracking (IT admin only): one row per budget line item for
    -- Vietnam / Thailand / Malaysia (from budget 2026.xlsx → Sheet1), with the
    -- category hierarchy, GL/WBS codes, yearly totals and monthly 2026
    -- Budget / Actual+Forecast series (stored as JSON arrays).
    CREATE TABLE IF NOT EXISTS budget_line (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      country          TEXT    NOT NULL DEFAULT '',
      company          TEXT    DEFAULT '',
      department       TEXT    DEFAULT '',
      proj_group       TEXT    DEFAULT '',   -- F  (main category)
      proj_category    TEXT    DEFAULT '',   -- G
      program          TEXT    DEFAULT '',   -- H
      project          TEXT    DEFAULT '',   -- I
      sub_project      TEXT    DEFAULT '',   -- J
      pyp_name         TEXT    DEFAULT '',   -- T
      oc               TEXT    DEFAULT '',   -- K  CAPEX / OPEX
      gl_tr_no         TEXT    DEFAULT '',   -- L  Turkish GL (MÇ No)
      gl_tr_name       TEXT    DEFAULT '',   -- M
      wbs              TEXT    DEFAULT '',   -- S  PYP No
      proje_no         TEXT    DEFAULT '',
      proje_name       TEXT    DEFAULT '',
      y2025_actual     REAL    NOT NULL DEFAULT 0,   -- AG
      y2026_budget     REAL    NOT NULL DEFAULT 0,   -- AT
      ja_budget        REAL    NOT NULL DEFAULT 0,   -- AU (Jan–Apr 2026 budget)
      ja_actual        REAL    NOT NULL DEFAULT 0,   -- AV (Jan–Apr 2026 actual)
      m2026_budget     TEXT    DEFAULT '[]',         -- JSON[12]
      m2026_af         TEXT    DEFAULT '[]'          -- JSON[12] actual(Jan-Apr)+forecast
    );
    CREATE INDEX IF NOT EXISTS idx_budget_line_country ON budget_line(country);

    -- Budget v2 (multi-year): one row per budget line per (country, year).
    -- Sources: approved budget files (2027_BUDGET_… → "2027 Vietnam"), the
    -- monthly B-F report (DT_…_B-F_RAPOR → "RAPOR_HEPSİ": budget + actual +
    -- forecast + comments) and the legacy budget 2026.xlsx. Amounts in USD.
    -- m_actual = actual for the first actual_months months, forecast after.
    -- PYP: pyp_ecc = old ECC "PYP No" · pyp_s4 = new S/4HANA "PYP öğesi (Yeni Yapı)".
    CREATE TABLE IF NOT EXISTS budget_item (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      country       TEXT    NOT NULL DEFAULT '',
      year          INTEGER NOT NULL DEFAULT 0,
      kind          TEXT    DEFAULT '',     -- approved | report | legacy
      status        TEXT    DEFAULT '',     -- DURUM (e.g. FİİLİ_EK = unbudgeted actual)
      company       TEXT    DEFAULT '',
      department    TEXT    DEFAULT '',
      owner         TEXT    DEFAULT '',
      proj_group    TEXT    DEFAULT '',
      proj_category TEXT    DEFAULT '',
      program       TEXT    DEFAULT '',
      project       TEXT    DEFAULT '',
      sub_project   TEXT    DEFAULT '',
      oc            TEXT    DEFAULT '',     -- OPEX / CAPEX
      gl_no         TEXT    DEFAULT '',     -- Masraf Çeşidi / MÇ No (Turkish GL)
      gl_name       TEXT    DEFAULT '',
      cc_no         TEXT    DEFAULT '',     -- MY No (cost center)
      cc_name       TEXT    DEFAULT '',
      proje_no      TEXT    DEFAULT '',
      proje_name    TEXT    DEFAULT '',
      pyp_ecc       TEXT    DEFAULT '',
      pyp_ecc_name  TEXT    DEFAULT '',
      pyp_s4        TEXT    DEFAULT '',
      pyp_s4_name   TEXT    DEFAULT '',
      m_budget      TEXT    DEFAULT '[]',   -- JSON[12]
      m_actual      TEXT    DEFAULT '[]',   -- JSON[12]
      actual_months INTEGER NOT NULL DEFAULT 0,
      comment       TEXT    DEFAULT '',     -- from the report (Açıklama)
      note          TEXT    DEFAULT '',     -- IT team's own note (edited in the app)
      source_file   TEXT    DEFAULT '',
      imported_at   TEXT    DEFAULT '',
      imported_by   TEXT    DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_budget_item_cy ON budget_item(country, year);

    -- Local Finance control (IT_Opex_Control_Table_<Mon><YY>.xlsb → sheet "SAP data",
    -- PIC = IT): the same SAP postings as the Turkey B-F report, but with the local GL
    -- hierarchy. One row per posting (kind Actual / Adj) or budget line per month
    -- (kind Budget). amount = local currency (VND); usd = Finance's USD (budget rows
    -- converted at the file's average actual rate, usd_calc = 1). Kind Forecast / Note: period 0 = whole year.
    -- reference = the supplier's invoice number, io = internal order.
    CREATE TABLE IF NOT EXISTS fin_posting (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      country      TEXT    NOT NULL DEFAULT '',
      year         INTEGER NOT NULL DEFAULT 0,
      period       INTEGER NOT NULL DEFAULT 0,
      kind         TEXT    DEFAULT '',
      s4_gl        TEXT    DEFAULT '',
      local_gl     TEXT    DEFAULT '',
      gl_desc      TEXT    DEFAULT '',
      s4_cc        TEXT    DEFAULT '',
      cc           TEXT    DEFAULT '',
      cc_name      TEXT    DEFAULT '',
      doc_type     TEXT    DEFAULT '',
      doc_no       TEXT    DEFAULT '',
      posting_date TEXT    DEFAULT '',
      header_text  TEXT    DEFAULT '',
      text         TEXT    DEFAULT '',
      currency     TEXT    DEFAULT '',
      amount       REAL    NOT NULL DEFAULT 0,
      usd          REAL    NOT NULL DEFAULT 0,
      usd_calc     INTEGER NOT NULL DEFAULT 0,
      cost_type    TEXT    DEFAULT '',
      cost_group   TEXT    DEFAULT '',
      pl_criteria  TEXT    DEFAULT '',
      department   TEXT    DEFAULT '',
      expense_type TEXT    DEFAULT '',
      io_name      TEXT    DEFAULT '',
      review_note  TEXT    DEFAULT '',
      source_file  TEXT    DEFAULT '',
      imported_at  TEXT    DEFAULT '',
      imported_by  TEXT    DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_fin_posting_cy ON fin_posting(country, year);

    -- Turkish GL (MÇ No) → Local GL mapping (from GL.xlsx).
    CREATE TABLE IF NOT EXISTS gl_map (
      gl_tr_no TEXT PRIMARY KEY,
      local_gl TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS personnel (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      country       TEXT    NOT NULL DEFAULT 'Vietnam',
      display_name  TEXT    DEFAULT '',
      email         TEXT    DEFAULT '',
      user_type     TEXT    DEFAULT '',     -- HR sets: 'Hayat Member' / 'No Hayat Member'
      status        TEXT    NOT NULL DEFAULT 'Active',  -- IT sets: to be delete / pending delete / jira ticket ("Deleted Jira ticket") / deleted
      company_name  TEXT    DEFAULT '',
      position      TEXT    DEFAULT '',
      leaving_date  TEXT    DEFAULT '',
      status_changed_at TEXT DEFAULT NULL,  -- when status last changed (for 1-month auto-transition)
      touched       INTEGER NOT NULL DEFAULT 0,  -- 1 once HR/IT edits it (import won't overwrite)
      created_at    TEXT    DEFAULT (datetime('now')),
      updated_at    TEXT    DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      audience   TEXT    NOT NULL DEFAULT 'all',   -- 'all' | 'IT' | 'HR'
      country    TEXT    DEFAULT NULL,             -- NULL = all countries
      scope      TEXT    NOT NULL DEFAULT 'system',-- 'asset' | 'personnel' | 'system'
      level      TEXT    NOT NULL DEFAULT 'info',  -- 'info' | 'warning'
      message    TEXT    NOT NULL,
      read       INTEGER NOT NULL DEFAULT 0,
      created_at TEXT    DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash  TEXT    PRIMARY KEY,
      user_id     INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL,
      created_at  TEXT    DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER,
      username    TEXT,
      action      TEXT,
      asset_id    INTEGER,
      details     TEXT,
      created_at  TEXT    DEFAULT (datetime('now'))
    );
  `);
}

// Add new columns to existing databases without losing data.
async function migrate() {
  const fcols = (await backend.all('PRAGMA table_info(fin_posting)')).map(c => c.name);
  for (const c of ['doc_date', 'reference', 'io']) if (!fcols.includes(c)) await backend.run(`ALTER TABLE fin_posting ADD COLUMN ${c} TEXT DEFAULT ''`);
  const cols = (await backend.all('PRAGMA table_info(assets)')).map(c => c.name);
  if (!cols.includes('deleted_at')) await backend.run('ALTER TABLE assets ADD COLUMN deleted_at TEXT DEFAULT NULL');
  if (!cols.includes('deleted_by')) await backend.run('ALTER TABLE assets ADD COLUMN deleted_by TEXT DEFAULT NULL');
  // Country dimension — existing rows become 'Vietnam'.
  if (!cols.includes('country'))    await backend.run("ALTER TABLE assets ADD COLUMN country TEXT NOT NULL DEFAULT 'Vietnam'");

  const ucols = (await backend.all('PRAGMA table_info(users)')).map(c => c.name);
  if (!ucols.includes('country'))      await backend.run('ALTER TABLE users ADD COLUMN country TEXT DEFAULT NULL');
  if (!ucols.includes('team'))         await backend.run('ALTER TABLE users ADD COLUMN team TEXT DEFAULT NULL');
  // Two-step login set-up window (ms): an account that has no authenticator yet may add one only before this time —
  // opened by an IT admin (new login, "Reset 2-step" / "Allow 2-step set-up"). Stops whoever first knows a password from
  // registering their own phone.
  if (!ucols.includes('mfa_enroll_until')) await backend.run('ALTER TABLE users ADD COLUMN mfa_enroll_until INTEGER DEFAULT 0');
  if (!ucols.includes('weak_password')) await backend.run('ALTER TABLE users ADD COLUMN weak_password INTEGER DEFAULT 0');
  if (!ucols.includes('asset_access')) await backend.run('ALTER TABLE users ADD COLUMN asset_access INTEGER NOT NULL DEFAULT 1');
  // Two-step login (TOTP — Google / Microsoft Authenticator). See routes/auth.js + lib/totp.js.
  if (!ucols.includes('mfa_enabled'))   await backend.run('ALTER TABLE users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0');
  if (!ucols.includes('mfa_secret'))    await backend.run("ALTER TABLE users ADD COLUMN mfa_secret TEXT DEFAULT ''");
  if (!ucols.includes('mfa_pending'))   await backend.run("ALTER TABLE users ADD COLUMN mfa_pending TEXT DEFAULT ''");
  if (!ucols.includes('mfa_recovery'))  await backend.run("ALTER TABLE users ADD COLUMN mfa_recovery TEXT DEFAULT '[]'");
  if (!ucols.includes('mfa_last_step')) await backend.run('ALTER TABLE users ADD COLUMN mfa_last_step INTEGER NOT NULL DEFAULT 0');
  await backend.script(`CREATE TABLE IF NOT EXISTS mfa_challenges (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`);

  await backend.script(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT);`);
  await backend.script(`CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, audience TEXT NOT NULL DEFAULT 'all',
      country TEXT DEFAULT NULL, scope TEXT NOT NULL DEFAULT 'system', level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));`);

  // Software licenses + their seat assignments.
  await backend.script(`CREATE TABLE IF NOT EXISTS licenses (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT    NOT NULL DEFAULT '',
      vendor       TEXT    DEFAULT '',
      type         TEXT    NOT NULL DEFAULT 'subscription',  -- subscription | perpetual
      total_seats  INTEGER NOT NULL DEFAULT 0,
      license_key  TEXT    DEFAULT '',
      notes        TEXT    DEFAULT '',
      purchase_date TEXT   DEFAULT '',
      renewal_date TEXT    DEFAULT '',
      cost         TEXT    DEFAULT '',
      country      TEXT    NOT NULL DEFAULT 'Global',        -- 'Global' or a country
      created_at   TEXT    DEFAULT (datetime('now')));`);
  await backend.script(`CREATE TABLE IF NOT EXISTS license_assignments (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      license_id    INTEGER NOT NULL,
      assignee_type TEXT    NOT NULL DEFAULT 'user',          -- user | asset | person
      assignee_ref  TEXT    NOT NULL DEFAULT '',
      assigned_by   TEXT    DEFAULT '',
      assigned_at   TEXT    DEFAULT (datetime('now')),
      released_at   TEXT    DEFAULT NULL);`);

  // Maintenance & repair log (one row per repair/service/upgrade). Links to an
  // asset OR a server via (asset_type, asset_id).
  await backend.script(`CREATE TABLE IF NOT EXISTS maintenance_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id    INTEGER NOT NULL,
      asset_type  TEXT    NOT NULL DEFAULT 'asset',   -- asset | server
      country     TEXT    DEFAULT '',
      type        TEXT    NOT NULL DEFAULT 'repair',   -- repair | service | upgrade
      description TEXT    NOT NULL DEFAULT '',
      vendor      TEXT    DEFAULT '',
      cost        TEXT    DEFAULT '',
      status      TEXT    NOT NULL DEFAULT 'open',      -- open | in_progress | done
      reported_by TEXT    DEFAULT '',
      reported_at TEXT    DEFAULT (datetime('now')),
      resolved_at TEXT    DEFAULT NULL);`);
  // Add asset_type to already-deployed maintenance tables.
  const mcols = (await backend.all('PRAGMA table_info(maintenance_log)')).map(c => c.name);
  if (!mcols.includes('asset_type')) await backend.run("ALTER TABLE maintenance_log ADD COLUMN asset_type TEXT NOT NULL DEFAULT 'asset'");

  // Department on licenses (additive).
  const lcols = (await backend.all('PRAGMA table_info(licenses)')).map(c => c.name);
  if (!lcols.includes('department')) await backend.run("ALTER TABLE licenses ADD COLUMN department TEXT DEFAULT ''");

  // Server Asset Inventory — parallel to assets, with server-specific fields.
  await backend.script(`
    CREATE TABLE IF NOT EXISTS servers (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      country         TEXT    NOT NULL DEFAULT 'Vietnam',
      location        TEXT    DEFAULT '',
      hostname        TEXT    DEFAULT '',
      brand_model     TEXT    DEFAULT '',
      producer        TEXT    DEFAULT '',
      category        TEXT    DEFAULT '',
      serial_no       TEXT    DEFAULT '',
      asset_code      TEXT    DEFAULT '',
      ip_address      TEXT    DEFAULT '',
      os              TEXT    DEFAULT '',
      cpu             TEXT    DEFAULT '',
      ram             TEXT    DEFAULT '',
      storage         TEXT    DEFAULT '',
      role            TEXT    DEFAULT '',
      status          TEXT    NOT NULL DEFAULT 'Active'
                              CHECK(status IN ('Active','Broken','Stock')),
      purchase_date   TEXT    DEFAULT '',
      warranty_expiry TEXT    DEFAULT '',
      vendor          TEXT    DEFAULT '',
      cost            TEXT    DEFAULT '',
      po_number       TEXT    DEFAULT '',
      history_usage   TEXT    DEFAULT '',
      remark          TEXT    DEFAULT '',
      created_at      TEXT    DEFAULT (datetime('now')),
      updated_at      TEXT    DEFAULT (datetime('now')),
      deleted_at      TEXT    DEFAULT NULL,
      deleted_by      TEXT    DEFAULT NULL
    );
    CREATE TRIGGER IF NOT EXISTS servers_updated_at
    AFTER UPDATE ON servers
    BEGIN
      UPDATE servers SET updated_at = datetime('now') WHERE id = NEW.id;
    END;
  `);

  // Producer + Category on servers (additive) for easy device-type checking.
  const scols = (await backend.all('PRAGMA table_info(servers)')).map(c => c.name);
  if (!scols.includes('producer')) await backend.run("ALTER TABLE servers ADD COLUMN producer TEXT DEFAULT ''");
  if (!scols.includes('category')) await backend.run("ALTER TABLE servers ADD COLUMN category TEXT DEFAULT ''");
  // fields_locked = 1 once an IT member has edited a protected field (Serial / Brand-Model / Asset Code).
  if (!scols.includes('fields_locked')) await backend.run("ALTER TABLE servers ADD COLUMN fields_locked INTEGER NOT NULL DEFAULT 0");
  // Backfill producer/category onto already-imported servers from the seed (by serial). Runs once.
  const backfilled = await backend.get("SELECT value FROM app_meta WHERE key = 'servers_pc_backfill'");
  if (!backfilled) {
    const seedPath = path.join(__dirname, 'servers-seed.json');
    if (fs.existsSync(seedPath)) {
      try {
        const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
        for (const s of seed) {
          if (!s.serial_no) continue;
          await backend.run(
            "UPDATE servers SET producer = ?, category = ? WHERE serial_no = ? AND (producer IS NULL OR producer = '')",
            [s.producer || '', s.category || '', s.serial_no]);
        }
      } catch (e) { console.error('[seed] server backfill failed:', e.message); }
    }
    await backend.run("INSERT INTO app_meta (key, value) VALUES ('servers_pc_backfill', '1') ON CONFLICT(key) DO NOTHING");
  }

  const pcols = (await backend.all('PRAGMA table_info(personnel)')).map(c => c.name);
  if (!pcols.includes('touched')) await backend.run('ALTER TABLE personnel ADD COLUMN touched INTEGER NOT NULL DEFAULT 0');
  // Department & Cost Center on the person (editable by HR/IT; seeded from their assets).
  if (!pcols.includes('department'))  await backend.run("ALTER TABLE personnel ADD COLUMN department TEXT DEFAULT ''");
  if (!pcols.includes('cost_center')) await backend.run("ALTER TABLE personnel ADD COLUMN cost_center TEXT DEFAULT ''");
  // Status "Deleted Jira ticket": the link to the deletion ticket in Jira (pasted by IT).
  if (!pcols.includes('jira_link')) await backend.run("ALTER TABLE personnel ADD COLUMN jira_link TEXT DEFAULT ''");

  // Rename asset status 'Retired' -> 'Stock'. SQLite can't alter a CHECK
  // constraint in place, so rebuild the table (existing rows are remapped).
  // Guarded on the stored table definition, so it runs at most once.
  const assetsDef = await backend.get(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='assets'");
  if (assetsDef && /'Retired'/.test(assetsDef.sql)) {
    const current = (await backend.all('PRAGMA table_info(assets)')).map(c => c.name);
    const target = ['id','location','country','department','computer_no','brand_model',
      'date_assigned','serial_no','mk','asset_code','user_name','ad_name','history_usage',
      'remark','status','created_at','updated_at','deleted_at','deleted_by'];
    const common = target.filter(c => current.includes(c));
    const colList = common.join(', ');
    const selectList = common
      .map(c => c === 'status'
        ? "CASE WHEN status='Retired' THEN 'Stock' ELSE status END AS status"
        : c)
      .join(', ');
    await backend.script(`
      PRAGMA foreign_keys=OFF;
      DROP TRIGGER IF EXISTS assets_updated_at;
      CREATE TABLE assets_new (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        location        TEXT    NOT NULL DEFAULT '',
        country         TEXT    NOT NULL DEFAULT 'Vietnam',
        department      TEXT    DEFAULT '',
        computer_no     TEXT    DEFAULT '',
        brand_model     TEXT    DEFAULT '',
        date_assigned   TEXT    DEFAULT '',
        serial_no       TEXT    DEFAULT '',
        mk              TEXT    DEFAULT '',
        asset_code      TEXT    DEFAULT '',
        user_name       TEXT    DEFAULT '',
        ad_name         TEXT    DEFAULT '',
        history_usage   TEXT    DEFAULT '',
        remark          TEXT    DEFAULT '',
        status          TEXT    NOT NULL DEFAULT 'Active'
                                CHECK(status IN ('Active','Broken','Stock')),
        created_at      TEXT    DEFAULT (datetime('now')),
        updated_at      TEXT    DEFAULT (datetime('now')),
        deleted_at      TEXT    DEFAULT NULL,
        deleted_by      TEXT    DEFAULT NULL
      );
      INSERT INTO assets_new (${colList}) SELECT ${selectList} FROM assets;
      DROP TABLE assets;
      ALTER TABLE assets_new RENAME TO assets;
      CREATE TRIGGER IF NOT EXISTS assets_updated_at
      AFTER UPDATE ON assets
      BEGIN
        UPDATE assets SET updated_at = datetime('now') WHERE id = NEW.id;
      END;
      PRAGMA foreign_keys=ON;
    `);
    console.log('[db] Migrated asset status: Retired -> Stock');
  }

  // Warranty & purchase fields on assets (additive). Re-read columns because
  // the Retired->Stock rebuild above may have just recreated the table.
  const acols = (await backend.all('PRAGMA table_info(assets)')).map(c => c.name);
  if (!acols.includes('purchase_date'))   await backend.run("ALTER TABLE assets ADD COLUMN purchase_date TEXT DEFAULT ''");
  if (!acols.includes('warranty_expiry')) await backend.run("ALTER TABLE assets ADD COLUMN warranty_expiry TEXT DEFAULT ''");
  if (!acols.includes('vendor'))          await backend.run("ALTER TABLE assets ADD COLUMN vendor TEXT DEFAULT ''");
  if (!acols.includes('cost'))            await backend.run("ALTER TABLE assets ADD COLUMN cost TEXT DEFAULT ''");
  if (!acols.includes('po_number'))       await backend.run("ALTER TABLE assets ADD COLUMN po_number TEXT DEFAULT ''");
  // sap_confirmed = 1 once IT has sent the change to accounting for SAP update.
  if (!acols.includes('sap_confirmed'))   await backend.run("ALTER TABLE assets ADD COLUMN sap_confirmed INTEGER NOT NULL DEFAULT 0");
  // fields_locked = 1 once an IT member has edited a protected field (Serial / Brand-Model / Asset Code).
  if (!acols.includes('fields_locked'))   await backend.run("ALTER TABLE assets ADD COLUMN fields_locked INTEGER NOT NULL DEFAULT 0");
  // Accounting / SAP mapping (from Mapped_Asset_Cost_Center): linked via asset_code = "Asset code ECC".
  if (!acols.includes('cost_center'))       await backend.run("ALTER TABLE assets ADD COLUMN cost_center TEXT DEFAULT ''");
  if (!acols.includes('ecc_cc'))            await backend.run("ALTER TABLE assets ADD COLUMN ecc_cc TEXT DEFAULT ''");
  if (!acols.includes('asset_s4'))          await backend.run("ALTER TABLE assets ADD COLUMN asset_s4 TEXT DEFAULT ''");
  if (!acols.includes('asset_description')) await backend.run("ALTER TABLE assets ADD COLUMN asset_description TEXT DEFAULT ''");
  if (!acols.includes('cost_center_desc'))  await backend.run("ALTER TABLE assets ADD COLUMN cost_center_desc TEXT DEFAULT ''");
  // SAP values from the accounting file (Assets → SAP mapping, lib/sap-accounting.js). Kept apart from the IT fields
  // (Asset Description, Cost Center): they are what SAP says, refreshed on every accounting import.
  for (const [col, def] of [['sap_description', "TEXT DEFAULT ''"], ['sap_cost_center', "TEXT DEFAULT ''"], ['sap_purchase_date', "TEXT DEFAULT ''"],
    ['sap_currency', "TEXT DEFAULT ''"], ['sap_quantity', "INTEGER DEFAULT NULL"], ['sap_synced_at', "TEXT DEFAULT ''"]]) {
    if (!acols.includes(col)) await backend.run(`ALTER TABLE assets ADD COLUMN ${col} ${def}`);
  }
  // Asset Type (Laptop, Screen, IP phone, …) — for grouping/filtering the inventory.
  if (!acols.includes('asset_type'))        await backend.run("ALTER TABLE assets ADD COLUMN asset_type TEXT DEFAULT ''");
  // user_locked = 1 once any member changed User Name / AD Name (a holder change);
  // surfaced via the History Usage button. Only an IT admin can unlock.
  if (!acols.includes('user_locked'))       await backend.run("ALTER TABLE assets ADD COLUMN user_locked INTEGER NOT NULL DEFAULT 0");

  // User Inventory ← Azure user export (all countries): Entra object id, employee id,
  // Azure department, and when the person was last seen in an Azure export.
  const pcols2 = (await backend.all('PRAGMA table_info(personnel)')).map(c => c.name);
  if (!pcols2.includes('entra_id'))       await backend.run("ALTER TABLE personnel ADD COLUMN entra_id TEXT DEFAULT ''");
  if (!pcols2.includes('employee_id'))    await backend.run("ALTER TABLE personnel ADD COLUMN employee_id TEXT DEFAULT ''");
  if (!pcols2.includes('ad_department'))  await backend.run("ALTER TABLE personnel ADD COLUMN ad_department TEXT DEFAULT ''");
  if (!pcols2.includes('azure_seen_at'))  await backend.run("ALTER TABLE personnel ADD COLUMN azure_seen_at TEXT DEFAULT NULL");
  // Active Directory export (IT uploads the AD user list): account, manager, OU, last logon.
  for (const [col, type] of [['ad_sam', "TEXT DEFAULT ''"], ['ad_manager', "TEXT DEFAULT ''"], ['ad_ou', "TEXT DEFAULT ''"],
                             ['ad_last_logon', 'TEXT DEFAULT NULL'], ['ad_never_logon', 'INTEGER NOT NULL DEFAULT 0'], ['ad_seen_at', 'TEXT DEFAULT NULL'],
                             ['ad_resource', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!pcols2.includes(col)) await backend.run(`ALTER TABLE personnel ADD COLUMN ${col} ${type}`);
  }

  // Devices ← Intune + Entra device exports (replaced on every import; one row per device).
  await backend.script(`
    CREATE TABLE IF NOT EXISTS devices (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      name            TEXT    DEFAULT '',
      country         TEXT    DEFAULT '',
      user_upn        TEXT    DEFAULT '',
      user_name       TEXT    DEFAULT '',
      person_id       INTEGER DEFAULT NULL,
      asset_id        INTEGER DEFAULT NULL,
      os              TEXT    DEFAULT '',
      os_version      TEXT    DEFAULT '',
      model           TEXT    DEFAULT '',
      manufacturer    TEXT    DEFAULT '',
      serial_no       TEXT    DEFAULT '',
      managed_by      TEXT    DEFAULT '',
      ownership       TEXT    DEFAULT '',
      category        TEXT    DEFAULT '',
      join_type       TEXT    DEFAULT '',
      is_managed      INTEGER DEFAULT NULL,
      is_compliant    INTEGER DEFAULT NULL,
      account_enabled INTEGER DEFAULT NULL,
      last_sign_in    TEXT    DEFAULT '',
      intune_id       TEXT    DEFAULT '',
      entra_device_id TEXT    DEFAULT '',
      entra_object_id TEXT    DEFAULT '',
      in_intune       INTEGER NOT NULL DEFAULT 0,
      in_entra        INTEGER NOT NULL DEFAULT 0,
      imported_at     TEXT    DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_devices_upn     ON devices(user_upn);
    CREATE INDEX IF NOT EXISTS idx_devices_name    ON devices(name);
    CREATE INDEX IF NOT EXISTS idx_devices_country ON devices(country);
    CREATE INDEX IF NOT EXISTS idx_personnel_email ON personnel(email);
  `);

  // Remembered device → asset links ("intune:<id>" / "entra:<id>" → asset id). Device rows are
  // replaced on every import; these keep "already added" devices linked whatever files come next.
  await backend.script(`CREATE TABLE IF NOT EXISTS device_links (ref TEXT PRIMARY KEY, asset_id INTEGER NOT NULL);`);
  // First time each device (by Intune / Entra id or name) was seen — kept across all imports.
  await backend.script(`CREATE TABLE IF NOT EXISTS device_seen (ref TEXT PRIMARY KEY, first_seen_at TEXT NOT NULL);`);
  // Asset ⇄ Intune / Entra device link that survives re-imports ("intune:<id>|entra:<id>").
  const acols3 = (await backend.all('PRAGMA table_info(assets)')).map(c => c.name);
  if (!acols3.includes('device_ref')) await backend.run("ALTER TABLE assets ADD COLUMN device_ref TEXT DEFAULT ''");
  // When a device first appeared in an import (kept across imports → "New" = new devices only).
  const dcols = (await backend.all('PRAGMA table_info(devices)')).map(c => c.name);
  if (!dcols.includes('first_seen_at')) {
    await backend.run('ALTER TABLE devices ADD COLUMN first_seen_at TEXT DEFAULT NULL');
    await backend.run('UPDATE devices SET first_seen_at = imported_at WHERE first_seen_at IS NULL');
  }
  // Baselines: the first big import is the starting point — records from it are not shown as "New".
  // (Set once; assets get theirs when the first "Add all to Asset Inventory" completes.)
  await backend.run("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('baseline_personnel', datetime('now'))");
  await backend.run("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('baseline_devices', datetime('now'))");

  // Audit log: the user's IP address; indexes for the Users & Audit filters.
  const aucols = (await backend.all('PRAGMA table_info(audit_log)')).map(c => c.name);
  if (!aucols.includes('ip')) await backend.run("ALTER TABLE audit_log ADD COLUMN ip TEXT DEFAULT ''");
  await backend.script(`CREATE INDEX IF NOT EXISTS idx_audit_username ON audit_log(username);
    CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);`);

  // Handover / return records with the e-signature PDF (routes/custody.js).
  await backend.script(`CREATE TABLE IF NOT EXISTS asset_docs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id      INTEGER NOT NULL,
      kind          TEXT    NOT NULL,              -- handover | return
      person_id     INTEGER DEFAULT NULL,
      person_name   TEXT    DEFAULT '',
      person_email  TEXT    DEFAULT '',
      note          TEXT    DEFAULT '',
      country       TEXT    DEFAULT '',
      signed_at     TEXT    DEFAULT (datetime('now')),
      created_by    TEXT    DEFAULT '',
      ip            TEXT    DEFAULT '',
      sha256        TEXT    DEFAULT '',
      pdf_b64       TEXT    DEFAULT '');
    CREATE INDEX IF NOT EXISTS idx_asset_docs_asset ON asset_docs(asset_id);
    CREATE INDEX IF NOT EXISTS idx_asset_docs_person ON asset_docs(person_id);`);
  // Stocktake (QR audit) campaigns and their scans (routes/stocktake.js).
  await backend.script(`CREATE TABLE IF NOT EXISTS stocktakes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      country     TEXT    NOT NULL,
      site        TEXT    DEFAULT '',
      status      TEXT    NOT NULL DEFAULT 'open',   -- open | closed
      expected    INTEGER DEFAULT 0,
      created_by  TEXT    DEFAULT '',
      created_at  TEXT    DEFAULT (datetime('now')),
      closed_at   TEXT    DEFAULT NULL,
      result      TEXT    DEFAULT '');               -- JSON summary when closed
    CREATE TABLE IF NOT EXISTS stocktake_scans (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      stocktake_id  INTEGER NOT NULL,
      asset_id      INTEGER DEFAULT NULL,
      code          TEXT    DEFAULT '',
      result        TEXT    NOT NULL,                -- found | elsewhere | unknown
      note          TEXT    DEFAULT '',
      scanned_by    TEXT    DEFAULT '',
      scanned_at    TEXT    DEFAULT (datetime('now')),
      UNIQUE (stocktake_id, asset_id));
    CREATE INDEX IF NOT EXISTS idx_scans_take ON stocktake_scans(stocktake_id);`);
  // Stocktake filters (status / department / asset type) + QR label prints, every QR scan, asset photos.
  const stcols = (await backend.all('PRAGMA table_info(stocktakes)')).map(c => c.name);
  for (const col of ['status_filter', 'department', 'asset_type']) {
    if (!stcols.includes(col)) await backend.run(`ALTER TABLE stocktakes ADD COLUMN ${col} TEXT DEFAULT ''`);
  }
  // A newer stocktake of the same place + filters replaces this one (older ones go to "earlier" in the list).
  if (!stcols.includes('replaced_by')) await backend.run('ALTER TABLE stocktakes ADD COLUMN replaced_by INTEGER DEFAULT NULL');
  await backend.script(`CREATE TABLE IF NOT EXISTS qr_prints (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id    INTEGER NOT NULL,
      purpose     TEXT    DEFAULT '',
      batch       TEXT    DEFAULT '',
      printed_by  TEXT    DEFAULT '',
      printed_at  TEXT    DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_qr_prints_asset ON qr_prints(asset_id);
    CREATE TABLE IF NOT EXISTS qr_scans (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id      INTEGER DEFAULT NULL,
      code          TEXT    DEFAULT '',
      source        TEXT    DEFAULT '',             -- stocktake | label
      stocktake_id  INTEGER DEFAULT NULL,
      result        TEXT    DEFAULT '',
      scanned_by    TEXT    DEFAULT '',
      ip            TEXT    DEFAULT '',
      scanned_at    TEXT    DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_qr_scans_asset ON qr_scans(asset_id);
    CREATE TABLE IF NOT EXISTS asset_photos (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id      INTEGER NOT NULL,
      stocktake_id  INTEGER DEFAULT NULL,
      note          TEXT    DEFAULT '',
      mime          TEXT    DEFAULT 'image/jpeg',
      size          INTEGER DEFAULT 0,
      data_b64      TEXT    DEFAULT '',
      taken_by      TEXT    DEFAULT '',
      taken_at      TEXT    DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_asset_photos_asset ON asset_photos(asset_id);`);

  // Leaver return checklist: one row per thing to give back / switch off (routes/leavers.js).
  await backend.script(`CREATE TABLE IF NOT EXISTS leaver_items (
      person_id   INTEGER NOT NULL,
      item        TEXT    NOT NULL,                  -- asset:<id> | device:<name> | m365 | ad | other:<text>
      label       TEXT    DEFAULT '',
      due_date    TEXT    DEFAULT '',
      done_at     TEXT    DEFAULT NULL,
      done_by     TEXT    DEFAULT '',
      note        TEXT    DEFAULT '',
      PRIMARY KEY (person_id, item));`);
  // Microsoft 365 "Active users" report (admin centre export) for the licence reclaim list.
  await backend.script(`CREATE TABLE IF NOT EXISTS m365_users (
      upn            TEXT PRIMARY KEY,
      display_name   TEXT DEFAULT '',
      products       TEXT DEFAULT '',
      licensed       INTEGER DEFAULT 0,
      last_activity  TEXT DEFAULT '',                -- latest of all services ('' = never)
      activity       TEXT DEFAULT '',                -- JSON { Exchange: date, Teams: date, … }
      is_deleted     INTEGER DEFAULT 0,
      report_date    TEXT DEFAULT '',
      uploaded_at    TEXT DEFAULT (datetime('now')));`);
  // KPI history: one snapshot per country per month (routes/kpi.js).
  await backend.script(`CREATE TABLE IF NOT EXISTS kpi_snapshots (
      month    TEXT NOT NULL,
      country  TEXT NOT NULL,
      data     TEXT NOT NULL,
      PRIMARY KEY (month, country));`);
  // KPI Report: counts per month × country × asset type (routes/kpi-report.js), refreshed on each view
  // of the current month, so the report can compare months and add groups up with the right weights.
  await backend.script(`CREATE TABLE IF NOT EXISTS kpi_report_snapshots (
      month       TEXT NOT NULL,
      country     TEXT NOT NULL,
      asset_type  TEXT NOT NULL,
      total       INTEGER DEFAULT 0,
      active      INTEGER DEFAULT 0,
      broken      INTEGER DEFAULT 0,
      stock       INTEGER DEFAULT 0,
      checked     INTEGER DEFAULT 0,               -- assets checked for missing info (exempt types left out)
      missing     INTEGER DEFAULT 0,               -- checked assets with at least one missing item
      no_serial   INTEGER DEFAULT 0,
      no_code     INTEGER DEFAULT 0,
      no_pc_ad    INTEGER DEFAULT 0,
      dup_serial  INTEGER DEFAULT 0,
      updated_at  TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (month, country, asset_type));`);

  // "My devices": a personal link IT sends to a staff member, who checks (by their work email) and confirms
  // the assets registered to them (routes/confirm.js). Only a hash of the link's secret is stored.
  await backend.script(`CREATE TABLE IF NOT EXISTS confirm_links (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      person_id     INTEGER NOT NULL,
      email         TEXT    NOT NULL,
      token_hash    TEXT    NOT NULL UNIQUE,
      created_by    TEXT    DEFAULT '',
      created_at    TEXT    DEFAULT (datetime('now')),
      expires_at    TEXT    NOT NULL,
      opened_at     TEXT    DEFAULT NULL,
      verified_at   TEXT    DEFAULT NULL,
      confirmed_at  TEXT    DEFAULT NULL,
      attempts      INTEGER NOT NULL DEFAULT 0,
      revoked       INTEGER NOT NULL DEFAULT 0,
      ip            TEXT    DEFAULT '');
    CREATE INDEX IF NOT EXISTS idx_confirm_links_person ON confirm_links(person_id);
    CREATE TABLE IF NOT EXISTS asset_confirmations (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      link_id       INTEGER NOT NULL,
      person_id     INTEGER NOT NULL,
      email         TEXT    DEFAULT '',
      asset_id      INTEGER NOT NULL,
      asset_label   TEXT    DEFAULT '',
      result        TEXT    NOT NULL,                -- 'have' | 'not_have'
      note          TEXT    DEFAULT '',
      signed_name   TEXT    DEFAULT '',
      confirmed_at  TEXT    DEFAULT (datetime('now')),
      ip            TEXT    DEFAULT '',
      user_agent    TEXT    DEFAULT '');
    CREATE INDEX IF NOT EXISTS idx_asset_conf_person ON asset_confirmations(person_id);
    CREATE INDEX IF NOT EXISTS idx_asset_conf_asset ON asset_confirmations(asset_id);`);
  // Phones / tablets (Intune) answered on My devices: asset_id 0 + the device's stable key.
  const accols = (await backend.all('PRAGMA table_info(asset_confirmations)')).map(c => c.name);
  if (!accols.includes('device_key')) await backend.run("ALTER TABLE asset_confirmations ADD COLUMN device_key TEXT DEFAULT ''");
  // Phones / tablets on My devices: '' = decide by name (Turkish staff have company phones / tablets),
  // 'company' = they must confirm them, 'personal' = shown as "also signed in on" only.
  const pcolsM = (await backend.all('PRAGMA table_info(personnel)')).map(c => c.name);
  if (!pcolsM.includes('mobile_policy')) await backend.run("ALTER TABLE personnel ADD COLUMN mobile_policy TEXT DEFAULT ''");
  // Second email from the AD list ("Email Address": market domain, e.g. …@hayat.vn) — My devices accepts it too.
  if (!pcolsM.includes('ad_email')) await backend.run("ALTER TABLE personnel ADD COLUMN ad_email TEXT DEFAULT ''");
  // My devices "open link": one link for everyone (or one country) — the person types their email.
  await backend.script(`CREATE TABLE IF NOT EXISTS confirm_campaigns (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    DEFAULT '',
      country     TEXT    DEFAULT '',               -- '' = every country
      token       TEXT    NOT NULL UNIQUE,          -- shared on purpose (sent to everyone), so kept readable
      created_by  TEXT    DEFAULT '',
      created_at  TEXT    DEFAULT (datetime('now')),
      expires_at  TEXT    NOT NULL,
      revoked     INTEGER NOT NULL DEFAULT 0);`);
  const clcols = (await backend.all('PRAGMA table_info(confirm_links)')).map(c => c.name);
  if (!clcols.includes('campaign_id')) await backend.run('ALTER TABLE confirm_links ADD COLUMN campaign_id INTEGER DEFAULT NULL');

  // Network map (routes/netmap.js): devices of a site, every port with what it connects to, VLANs, change log.
  await backend.script(`CREATE TABLE IF NOT EXISTS net_devices (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      site      TEXT NOT NULL DEFAULT '',
      hostname  TEXT NOT NULL,
      alias     TEXT DEFAULT '',
      role      TEXT DEFAULT '',
      model     TEXT DEFAULT '',
      serial    TEXT DEFAULT '',
      mgmt_ip   TEXT DEFAULT '',
      location  TEXT DEFAULT '',
      notes     TEXT DEFAULT '',
      x         REAL DEFAULT NULL,
      y         REAL DEFAULT NULL,
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(site, hostname));
    CREATE TABLE IF NOT EXISTS net_ports (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL,
      port      TEXT NOT NULL,
      sort      INTEGER DEFAULT 0,
      peer_host TEXT DEFAULT '',
      peer_port TEXT DEFAULT '',
      cable     TEXT DEFAULT '',
      mode      TEXT DEFAULT '',
      vlan      TEXT DEFAULT '',
      grp       TEXT DEFAULT '',
      patch     TEXT DEFAULT '',
      note      TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      updated_by TEXT DEFAULT '',
      UNIQUE(device_id, port));
    CREATE TABLE IF NOT EXISTS net_vlans (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL DEFAULT '', vlan TEXT NOT NULL, name TEXT DEFAULT '',
      network TEXT DEFAULT '', gateway TEXT DEFAULT '', UNIQUE(site, vlan));
    CREATE TABLE IF NOT EXISTS net_port_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT DEFAULT '', device TEXT DEFAULT '', port TEXT DEFAULT '',
      before TEXT DEFAULT '', after TEXT DEFAULT '', by_user TEXT DEFAULT '', at TEXT DEFAULT (datetime('now')));`);

  // Network map ↔ Server Inventory: IPs per function (iDRAC, vMotion, ESXi …), services, service tag, link.
  const ndcols = (await backend.all('PRAGMA table_info(net_devices)')).map(c => c.name);
  for (const [col, type] of [['ips', "TEXT DEFAULT ''"], ['services', "TEXT DEFAULT ''"], ['service_tag', "TEXT DEFAULT ''"], ['server_id', 'INTEGER DEFAULT NULL']]) {
    if (!ndcols.includes(col)) await backend.run(`ALTER TABLE net_devices ADD COLUMN ${col} ${type}`);
  }
  const svcols = (await backend.all('PRAGMA table_info(servers)')).map(c => c.name);
  if (!svcols.includes('net_info')) await backend.run("ALTER TABLE servers ADD COLUMN net_info TEXT DEFAULT ''");
  // IT / OT split of the Server Inventory (OT = Operation Technology: access control, PLCs, gateways, kiosks …) and the OT
  // device list's network details: MAC, VLAN, OT system (ACS / PMS / OEE / MMS) and the switch port it hangs off.
  for (const col of ['it_ot', 'mac', 'vlan', 'ot_system', 'switch_port', 'extra']) if (!svcols.includes(col)) await backend.run(`ALTER TABLE servers ADD COLUMN ${col} TEXT DEFAULT ''`);
  // Picture of a Server Inventory device (CCTV camera snapshot from the camera list, …): one per device, replaced on re-import.
  await backend.script(`CREATE TABLE IF NOT EXISTS server_photos (
      server_id INTEGER PRIMARY KEY, mime TEXT DEFAULT 'image/jpeg', data_b64 TEXT DEFAULT '', size INTEGER DEFAULT 0,
      source TEXT DEFAULT '', uploaded_by TEXT DEFAULT '', uploaded_at TEXT DEFAULT (datetime('now')));`);

  // Racks (front view) and their contents; drawings (rack / topology / floor-plan pictures from the document).
  await backend.script(`CREATE TABLE IF NOT EXISTS net_racks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, kind TEXT DEFAULT 'rack',
      units INTEGER NOT NULL DEFAULT 42, sort INTEGER DEFAULT 0, area TEXT DEFAULT '', notes TEXT DEFAULT '', UNIQUE(site, name));
    CREATE TABLE IF NOT EXISTS net_rack_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, rack_id INTEGER NOT NULL, device_id INTEGER DEFAULT NULL, kind TEXT DEFAULT 'device',
      label TEXT DEFAULT '', u INTEGER NOT NULL DEFAULT 1, height INTEGER NOT NULL DEFAULT 1, auto INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS net_patch_ports (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL DEFAULT '', panel TEXT NOT NULL, port INTEGER NOT NULL, outlet TEXT DEFAULT '',
      note TEXT DEFAULT '', UNIQUE(site, panel, port));
    CREATE TABLE IF NOT EXISTS net_equipment (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL DEFAULT '', part TEXT DEFAULT '', description TEXT DEFAULT '', qty INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS net_drawings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, category TEXT DEFAULT '',
      mime TEXT DEFAULT 'image/png', size INTEGER DEFAULT 0, data_b64 TEXT DEFAULT '', pins TEXT DEFAULT '',
      uploaded_by TEXT DEFAULT '', uploaded_at TEXT DEFAULT (datetime('now')));`);

  // Factory Info workbook import: retired devices (still in the rack, no longer in use), VLAN description / DHCP range.
  const ndcols2 = (await backend.all('PRAGMA table_info(net_devices)')).map(c => c.name);
  if (!ndcols2.includes('state')) await backend.run("ALTER TABLE net_devices ADD COLUMN state TEXT DEFAULT ''");
  if (!ndcols2.includes('source')) await backend.run("ALTER TABLE net_devices ADD COLUMN source TEXT DEFAULT ''");
  if (!ndcols2.includes('mac')) await backend.run("ALTER TABLE net_devices ADD COLUMN mac TEXT DEFAULT ''");
  // OT view of the Network map: NULL = automatic (Kabin / CCTV / card-reader switches), 1 = always shown to OT, 0 = never.
  if (!ndcols2.includes('ot')) await backend.run('ALTER TABLE net_devices ADD COLUMN ot INTEGER DEFAULT NULL');
  // OT activity log: every change to an OT device (Server Inventory, it_ot = 'OT') or a port of an OT switch, with the row
  // before / after (JSON) so an OT admin / IT admin can restore it (lib/ot-activity.js, /ot-activity.html).
  await backend.run(`CREATE TABLE IF NOT EXISTS ot_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT DEFAULT (datetime('now')), by_user TEXT DEFAULT '', by_team TEXT DEFAULT '',
      kind TEXT DEFAULT '', ref_type TEXT DEFAULT '', ref_id INTEGER, label TEXT DEFAULT '', summary TEXT DEFAULT '', site TEXT DEFAULT '',
      before TEXT DEFAULT '', after TEXT DEFAULT '', restored_at TEXT DEFAULT NULL, restored_by TEXT DEFAULT '', restore_of INTEGER DEFAULT NULL)`);

  // Snipe-IT check (lib/snipeit-sync.js): what Snipe-IT holds = the last exported upload file, per asset tag, moved on
  // by IT's "Snipe-IT updated" confirmations; and the list of exports.
  await backend.script(`CREATE TABLE IF NOT EXISTS snipeit_sync (
      tag TEXT PRIMARY KEY, country TEXT DEFAULT '', row_json TEXT NOT NULL, how TEXT DEFAULT 'export',
      updated_at TEXT DEFAULT (datetime('now')), updated_by TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS snipeit_exports (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT DEFAULT (datetime('now')), by_user TEXT DEFAULT '', kind TEXT DEFAULT '',
      rows INTEGER DEFAULT 0, scope TEXT DEFAULT '');
    -- Records taken out of the Snipe-IT list only (the asset / server itself stays in the app).
    -- key: asset:<id> | server:<id> | old:<asset number>; tags: JSON list of its asset numbers (old draft rows too).
    -- The last accounting (SAP fixed asset) file, one row per Asset S4 code — Assets → SAP mapping.
    -- "Only in SAP" rows IT removed from the mapping (not IT assets: safe box, cleaning machine …). SAP is not changed.
    CREATE TABLE IF NOT EXISTS sap_ignored (s4 TEXT PRIMARY KEY, description TEXT DEFAULT '', reason TEXT DEFAULT '', at TEXT DEFAULT '', by_user TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS sap_assets (
      s4 TEXT PRIMARY KEY, description TEXT DEFAULT '', lines TEXT DEFAULT '[]', purchase_date TEXT DEFAULT '', currency TEXT DEFAULT '',
      cost_center TEXT DEFAULT '', quantity INTEGER DEFAULT 1, country TEXT DEFAULT '', imported_at TEXT DEFAULT '', imported_by TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS snipeit_excluded (
      key TEXT PRIMARY KEY, tags TEXT DEFAULT '[]', label TEXT DEFAULT '', country TEXT DEFAULT '',
      at TEXT DEFAULT (datetime('now')), by_user TEXT DEFAULT '');`);

  // HR review links (routes/hr-review.js): one shared link per country; HR ticks who no longer works here.
  await backend.script(`CREATE TABLE IF NOT EXISTS hr_review_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT, country TEXT NOT NULL, token TEXT NOT NULL UNIQUE, created_by TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL, closed_at TEXT DEFAULT NULL, closed_by TEXT DEFAULT '',
      opens INTEGER DEFAULT 0, last_open_at TEXT DEFAULT NULL);
    CREATE TABLE IF NOT EXISTS hr_review_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT, link_id INTEGER, country TEXT DEFAULT '', person_id INTEGER, person_name TEXT DEFAULT '',
      person_email TEXT DEFAULT '', leaving_date TEXT DEFAULT '', note TEXT DEFAULT '', reporter TEXT DEFAULT '', ip TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')), status TEXT DEFAULT 'open', decided_by TEXT DEFAULT '', decided_at TEXT DEFAULT NULL);
    CREATE INDEX IF NOT EXISTS idx_hrr_status ON hr_review_reports(status);
    CREATE INDEX IF NOT EXISTS idx_hrr_person ON hr_review_reports(person_id);`);

  // Write-once change log (lib/changelog.js): every change is ONE row of audit_log, with the structured parts the
  // Network map port history and the OT activity page need. net_port_log and ot_activity are no longer written; their
  // rows are copied once into audit_log (legacy = 'portlog' | 'ot') and the old tables stay as a read-only backup.
  const alcols = (await backend.all('PRAGMA table_info(audit_log)')).map(c => c.name);
  for (const [col, type] of [['kind', "TEXT DEFAULT ''"], ['ref_type', "TEXT DEFAULT ''"], ['ref_id', 'INTEGER DEFAULT NULL'], ['label', "TEXT DEFAULT ''"],
    ['summary', "TEXT DEFAULT ''"], ['site', "TEXT DEFAULT ''"], ['device', "TEXT DEFAULT ''"], ['port', "TEXT DEFAULT ''"], ['before_text', "TEXT DEFAULT ''"],
    ['after_text', "TEXT DEFAULT ''"], ['before_json', "TEXT DEFAULT ''"], ['after_json', "TEXT DEFAULT ''"], ['ot', 'INTEGER DEFAULT 0'], ['by_team', "TEXT DEFAULT ''"],
    ['restored_at', 'TEXT DEFAULT NULL'], ['restored_by', "TEXT DEFAULT ''"], ['restore_of', 'INTEGER DEFAULT NULL'], ['legacy', "TEXT DEFAULT ''"], ['legacy_id', 'INTEGER DEFAULT NULL']]) {
    if (!alcols.includes(col)) await backend.run(`ALTER TABLE audit_log ADD COLUMN ${col} ${type}`);
  }
  await backend.script(`CREATE INDEX IF NOT EXISTS idx_audit_site_dev ON audit_log(site, device);
    CREATE INDEX IF NOT EXISTS idx_audit_ot ON audit_log(ot);`);
  if (!(await backend.get("SELECT value FROM app_meta WHERE key = 'changelog_migrated'"))) {
    await backend.run(`INSERT INTO audit_log (username, action, details, created_at, ref_type, site, device, port, before_text, after_text, legacy, legacy_id)
      SELECT by_user, 'NETMAP', 'Network map "' || COALESCE(site, '') || '": ' || COALESCE(device, '') || CASE WHEN COALESCE(port, '') <> '' THEN ' ' || port ELSE '' END || ': '
          || CASE WHEN COALESCE(before, '') <> '' THEN before || ' → ' ELSE '' END || COALESCE(after, ''),
        at, CASE WHEN COALESCE(port, '') = '' THEN 'device' ELSE 'port' END, site, device, COALESCE(port, ''), COALESCE(before, ''), COALESCE(after, ''), 'portlog', id
      FROM net_port_log ORDER BY id`);
    await backend.run(`INSERT INTO audit_log (username, by_team, action, details, created_at, kind, ref_type, ref_id, label, summary, site, before_json, after_json, ot,
        restored_at, restored_by, restore_of, legacy, legacy_id)
      SELECT by_user, by_team, CASE WHEN ref_type = 'port' THEN 'NETMAP' WHEN kind = 'device_add' THEN 'CREATE' WHEN kind = 'device_delete' THEN 'DELETE' ELSE 'UPDATE' END,
        'OT ' || CASE WHEN ref_type = 'port' THEN 'port ' ELSE 'device ' END || COALESCE(label, '') || ': ' || COALESCE(summary, ''),
        at, kind, ref_type, ref_id, label, summary, site, COALESCE(before, ''), COALESCE(after, ''), 1, restored_at, restored_by, restore_of, 'ot', id
      FROM ot_activity ORDER BY id`);
    // restore_of pointed at ot_activity ids → point it at the copied rows.
    await backend.run(`UPDATE audit_log SET restore_of = (SELECT a2.id FROM audit_log a2 WHERE a2.legacy = 'ot' AND a2.legacy_id = audit_log.restore_of)
      WHERE legacy = 'ot' AND restore_of IS NOT NULL`);
    await backend.run("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('changelog_migrated', datetime('now'))");
  }
  // Videos with a public link (/v/<token>): the file in 2 MB pieces (media_chunks), so it lives in the database like the
  // drawings and photos — on Turso, on the server's database file and in its backups (routes/media.js).
  await backend.run(`CREATE TABLE IF NOT EXISTS media_videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE NOT NULL, title TEXT DEFAULT '', note TEXT DEFAULT '', mime TEXT DEFAULT 'video/mp4',
      size INTEGER DEFAULT 0, chunk_size INTEGER DEFAULT 0, chunks INTEGER DEFAULT 0, duration REAL DEFAULT 0, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0,
      poster_b64 TEXT DEFAULT '', ready INTEGER DEFAULT 0, public INTEGER DEFAULT 1, views INTEGER DEFAULT 0,
      uploaded_by TEXT DEFAULT '', uploaded_at TEXT DEFAULT (datetime('now')))`);
  await backend.run(`CREATE TABLE IF NOT EXISTS media_chunks (video_id INTEGER NOT NULL, n INTEGER NOT NULL, data_b64 TEXT NOT NULL, PRIMARY KEY (video_id, n))`);
  // Switch port owner: NULL = automatic (OT device / OT switch → OT, else IT), 1 = OT, 0 = IT (set by the IT team).
  const npcols = (await backend.all('PRAGMA table_info(net_ports)')).map(c => c.name);
  if (!npcols.includes('ot')) await backend.run('ALTER TABLE net_ports ADD COLUMN ot INTEGER DEFAULT NULL');
  // Cables drawn on a floor plan (fibre between cabinets): JSON [{ a, b, name, cores, len, path: [[x %, y %] …] }].
  const ndwcols = (await backend.all('PRAGMA table_info(net_drawings)')).map(c => c.name);
  if (!ndwcols.includes('links')) await backend.run("ALTER TABLE net_drawings ADD COLUMN links TEXT DEFAULT ''");
  const nvcols = (await backend.all('PRAGMA table_info(net_vlans)')).map(c => c.name);
  for (const col of ['description', 'dhcp']) if (!nvcols.includes(col)) await backend.run(`ALTER TABLE net_vlans ADD COLUMN ${col} TEXT DEFAULT ''`);
  // Virtual servers (VMs and the hypervisor hosts they run on), Server Inventory → Virtual servers tab.
  await backend.script(`CREATE TABLE IF NOT EXISTS virtual_servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, country TEXT NOT NULL DEFAULT 'Vietnam', hostname TEXT NOT NULL, ref_key TEXT DEFAULT '',
      status TEXT DEFAULT 'Active', kind TEXT DEFAULT 'Virtual', ip TEXT DEFAULT '', infra_ip TEXT DEFAULT '', farm TEXT DEFAULT '',
      system_type TEXT DEFAULT '', it_ot TEXT DEFAULT '', platform TEXT DEFAULT '', os TEXT DEFAULT '', os_version TEXT DEFAULT '',
      domain TEXT DEFAULT '', sap TEXT DEFAULT '', usage TEXT DEFAULT '', description TEXT DEFAULT '', impact TEXT DEFAULT '',
      backup TEXT DEFAULT '', host_model TEXT DEFAULT '', serial TEXT DEFAULT '', cpu TEXT DEFAULT '', memory TEXT DEFAULT '',
      location TEXT DEFAULT '', notes TEXT DEFAULT '', server_id INTEGER DEFAULT NULL,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), UNIQUE(country, hostname));`);
  // Backup jobs of the virtual servers (NetBackup OpsCenter "Daily Backups" report e-mails, imported in the Virtual servers tab).
  const vscols = (await backend.all('PRAGMA table_info(virtual_servers)')).map(c => c.name);
  if (!vscols.includes('backup_client')) await backend.run("ALTER TABLE virtual_servers ADD COLUMN backup_client TEXT DEFAULT ''");
  await backend.script(`CREATE TABLE IF NOT EXISTS vm_backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT, country TEXT NOT NULL DEFAULT 'Vietnam', job_id TEXT NOT NULL, client TEXT NOT NULL, policy TEXT DEFAULT '',
      status TEXT DEFAULT '', status_code INTEGER DEFAULT NULL, started_at TEXT DEFAULT '', ended_at TEXT DEFAULT '', vm_id INTEGER DEFAULT NULL,
      report TEXT DEFAULT '', imported_by TEXT DEFAULT '', imported_at TEXT DEFAULT (datetime('now')), UNIQUE(country, job_id));
    CREATE INDEX IF NOT EXISTS idx_vm_backups_vm ON vm_backups(vm_id, started_at);`);

  // Model catalogue (Inventory → 📚 Models): one clean name per model with its asset type, warranty years and end of support.
  // Assets keep Brand/Model as text and match a catalogue row by name (case-insensitive).
  await backend.script(`CREATE TABLE IF NOT EXISTS asset_models (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL UNIQUE COLLATE NOCASE,
      maker          TEXT DEFAULT '',
      asset_type     TEXT DEFAULT '',
      warranty_years REAL DEFAULT NULL,
      eos_year       INTEGER DEFAULT NULL,
      note           TEXT DEFAULT '',
      updated_by     TEXT DEFAULT '',
      updated_at     TEXT DEFAULT (datetime('now')));`);
  // Where Warranty Expiry came from: '' typed by hand / imported, 'vendor' (vendor warranty file), 'estimated' (purchase date + model years).
  const wcols = (await backend.all('PRAGMA table_info(assets)')).map(c => c.name);
  if (!wcols.includes('warranty_source')) await backend.run("ALTER TABLE assets ADD COLUMN warranty_source TEXT DEFAULT ''");
  // Return → ready-to-reuse flow for Stock assets: '' (not in the flow) | returned | wiped | checked | ready, with a condition grade A/B/C.
  for (const [col, type] of [['reuse_state', "TEXT DEFAULT ''"], ['reuse_grade', "TEXT DEFAULT ''"], ['reuse_note', "TEXT DEFAULT ''"], ['reuse_at', 'TEXT DEFAULT NULL'], ['reuse_by', "TEXT DEFAULT ''"]])
    if (!wcols.includes(col)) await backend.run(`ALTER TABLE assets ADD COLUMN ${col} ${type}`);
  // Disposal & write-off: one row per disposed asset (the asset itself goes to the Recycle Bin). A copy of the asset's identity
  // and value is kept here so the Finance / SAP write-off list never depends on the asset row.
  await backend.script(`CREATE TABLE IF NOT EXISTS asset_disposals (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id      INTEGER NOT NULL,
      country       TEXT DEFAULT '',
      asset_s4      TEXT DEFAULT '', asset_code TEXT DEFAULT '', asset_type TEXT DEFAULT '', brand_model TEXT DEFAULT '', serial_no TEXT DEFAULT '',
      cost_center   TEXT DEFAULT '', cost TEXT DEFAULT '', purchase_date TEXT DEFAULT '', book_value TEXT DEFAULT '',
      disposed_on   TEXT NOT NULL,
      method        TEXT NOT NULL,
      reason        TEXT DEFAULT '',
      wiped         TEXT DEFAULT '',
      wipe_method   TEXT DEFAULT '',
      buyer         TEXT DEFAULT '',
      price         TEXT DEFAULT '',
      cert_name     TEXT DEFAULT '', cert_mime TEXT DEFAULT '', cert_b64 TEXT DEFAULT '',
      sap_done      INTEGER NOT NULL DEFAULT 0, sap_by TEXT DEFAULT '', sap_at TEXT DEFAULT NULL,
      created_by    TEXT DEFAULT '',
      created_at    TEXT DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_disposals_asset ON asset_disposals(asset_id);`);

  // Broken laptops: which parts can still be used as spares (JSON, see routes/maintenance.js PARTS).
  const acolsP = (await backend.all('PRAGMA table_info(assets)')).map(c => c.name);
  if (!acolsP.includes('parts')) await backend.run("ALTER TABLE assets ADD COLUMN parts TEXT DEFAULT ''");

  // Device Check (docs/DEVICE-CHECK.md): live Intune / Entra state compared with Asset Inventory.
  const dcols2 = (await backend.all('PRAGMA table_info(devices)')).map(c => c.name);
  for (const [col, type] of [['device_key', "TEXT DEFAULT ''"], ['compliance', "TEXT DEFAULT ''"], ['last_checkin', "TEXT DEFAULT ''"],
                             ['issues', "TEXT DEFAULT ''"], ['asset_values', "TEXT DEFAULT ''"]]) {
    if (!dcols2.includes(col)) await backend.run(`ALTER TABLE devices ADD COLUMN ${col} ${type}`);
  }
  // Differences IT accepted ("Mark as checked") — kept across uploads while the Intune value stays the same.
  await backend.script(`CREATE TABLE IF NOT EXISTS device_ack (
      device_key TEXT NOT NULL, code TEXT NOT NULL, value TEXT NOT NULL DEFAULT '',
      by_user TEXT DEFAULT '', at TEXT DEFAULT (datetime('now')), PRIMARY KEY (device_key, code));`);

  // System Health ← on-site collectors (router / switch / server / web-app checks pushed every minute).
  await backend.script(`
    CREATE TABLE IF NOT EXISTS health_collectors (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT    NOT NULL DEFAULT '',
      site         TEXT    DEFAULT '',
      country      TEXT    DEFAULT '',
      token_hash   TEXT    NOT NULL,
      created_by   TEXT    DEFAULT '',
      created_at   TEXT    DEFAULT (datetime('now')),
      last_seen_at TEXT    DEFAULT NULL,
      last_ip      TEXT    DEFAULT '',
      version      TEXT    DEFAULT '',
      revoked      INTEGER NOT NULL DEFAULT 0,
      offline_notified INTEGER NOT NULL DEFAULT 0   -- 1 once IT was told it stopped reporting
    );
    CREATE TABLE IF NOT EXISTS health_checks (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      collector_id  INTEGER NOT NULL,
      check_key     TEXT    NOT NULL,
      name          TEXT    DEFAULT '',
      kind          TEXT    DEFAULT '',        -- snmp | ping | http
      target        TEXT    DEFAULT '',
      status        TEXT    DEFAULT 'unknown', -- up | warn | down | unknown
      summary       TEXT    DEFAULT '',
      latency_ms    INTEGER DEFAULT NULL,
      detail        TEXT    DEFAULT '',        -- JSON (uptime, interfaces, …)
      status_since  TEXT    DEFAULT (datetime('now')),
      last_seen_at  TEXT    DEFAULT (datetime('now')),
      UNIQUE (collector_id, check_key)
    );
    CREATE TABLE IF NOT EXISTS health_events (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      collector_id INTEGER,
      check_key    TEXT,
      name         TEXT,
      from_status  TEXT,
      to_status    TEXT,
      summary      TEXT,
      created_at   TEXT DEFAULT (datetime('now'))
    );
  `);
  const hcols = (await backend.all('PRAGMA table_info(health_collectors)')).map(c => c.name);
  if (!hcols.includes('offline_notified')) await backend.run('ALTER TABLE health_collectors ADD COLUMN offline_notified INTEGER NOT NULL DEFAULT 0');
  // A check that comes from a Server Inventory device (auto-monitored network devices, e.g. Cisco switches) keeps its record id.
  const ckcols = (await backend.all('PRAGMA table_info(health_checks)')).map(c => c.name);
  if (!ckcols.includes('server_id')) await backend.run('ALTER TABLE health_checks ADD COLUMN server_id INTEGER DEFAULT NULL');
  await backend.run('CREATE INDEX IF NOT EXISTS idx_health_events_check ON health_events (collector_id, check_key, id)');
  // Server Inventory devices each collector monitors by SNMP (picked by IT on the Monitoring page). The SNMP
  // passwords never come here: "profile" names a set of SNMP settings kept in the collector's own config.json.
  await backend.script(`
    CREATE TABLE IF NOT EXISTS health_targets (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      collector_id INTEGER NOT NULL,
      server_id    INTEGER NOT NULL,
      profile      TEXT    DEFAULT '',
      added_by     TEXT    DEFAULT '',
      added_at     TEXT    DEFAULT (datetime('now')),
      UNIQUE (collector_id, server_id)
    );
    -- Internet lines (Network map devices with role "ISP / external") each collector pings, with the IP picked for it
    -- (usually the ISP gateway of that line).
    CREATE TABLE IF NOT EXISTS health_lines (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      collector_id INTEGER NOT NULL,
      device_id    INTEGER NOT NULL,
      ip           TEXT    NOT NULL DEFAULT '',
      added_by     TEXT    DEFAULT '',
      added_at     TEXT    DEFAULT (datetime('now')),
      UNIQUE (collector_id, device_id)
    );
  `);
  if (!ckcols.includes('net_device_id')) await backend.run('ALTER TABLE health_checks ADD COLUMN net_device_id INTEGER DEFAULT NULL');
}

// Create a notification for a given audience/country/scope.
async function notify({ audience = 'all', country = null, scope = 'system', level = 'info', message }) {
  try {
    await run('INSERT INTO notifications (audience, country, scope, level, message) VALUES (?, ?, ?, ?, ?)',
              [audience, country, scope, level, message]);
  } catch (e) { console.error('notify failed:', e.message); }
}

async function getMeta(key) {
  const r = await get('SELECT value FROM app_meta WHERE key = ?', [key]);
  return r ? r.value : null;
}
async function setMeta(key, value) {
  await run('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
            [key, String(value)]);
}

// On first boot with empty personnel, load db/personnel-seed.json if present.
async function seedPersonnel() {
  const { c } = await backend.get('SELECT COUNT(*) AS c FROM personnel');
  if (Number(c) > 0) {
    // Backfill the import timestamp for databases seeded before this field existed.
    await backend.run("INSERT INTO app_meta (key, value) VALUES ('personnel_last_import', datetime('now')) ON CONFLICT(key) DO NOTHING");
    return;
  }
  const seedPath = path.join(__dirname, 'personnel-seed.json');
  if (!fs.existsSync(seedPath)) return;
  let rows;
  try { rows = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[seed] personnel-seed.json parse failed:', e.message); return; }
  for (const r of rows) {
    await backend.run(
      `INSERT INTO personnel (country, display_name, email, user_type, status, company_name, position, leaving_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.country || 'Vietnam', r.display_name || '', r.email || '', r.user_type || '',
       r.status || 'Active', r.company_name || '', r.position || '', r.leaving_date || '']
    );
  }
  // Record the initial import time (only if not already set) for the IT reminder.
  await backend.run(
    "INSERT INTO app_meta (key, value) VALUES ('personnel_last_import', datetime('now')) ON CONFLICT(key) DO NOTHING"
  );
  console.log(`[seed] Loaded ${rows.length} personnel records`);
}

// Seed the team's accounts on first run (only if no users exist).
// The app owner's login (lib/owner.js) is always there and always a global admin in the IT team: fixed on every start,
// recreated with ADMIN_PASS if it was ever removed.
async function ensureOwner() {
  const { OWNER } = require('../lib/owner');
  const u = await backend.get('SELECT id, role, country, team, asset_access FROM users WHERE LOWER(username) = ?', [OWNER]);
  if (u) {
    if (u.role !== 'admin' || (u.country || '') !== '' || u.team !== 'IT' || Number(u.asset_access) !== 1) {
      await backend.run("UPDATE users SET role = 'admin', country = NULL, team = 'IT', asset_access = 1 WHERE id = ?", [u.id]);
      console.log(`  [owner] "${OWNER}" restored to global admin (IT)`);
    }
    return;
  }
  if (!process.env.ADMIN_PASS) { console.warn(`  [owner] "${OWNER}" is missing and ADMIN_PASS is not set — not recreated`); return; }
  await backend.run("INSERT INTO users (username, full_name, password_hash, role, team, asset_access) VALUES (?, ?, ?, 'admin', 'IT', 1)",
    [OWNER, OWNER.charAt(0).toUpperCase() + OWNER.slice(1), hashPassword(process.env.ADMIN_PASS)]);
  console.log(`  [owner] "${OWNER}" was missing — recreated with ADMIN_PASS`);
}

async function seedUsers() {
  const { c } = await backend.get('SELECT COUNT(*) AS c FROM users');
  if (Number(c) > 0) return;
  // A brand-new database gets ONE login: the app owner (lib/owner.js), a global IT admin. Its password is ADMIN_PASS,
  // or — if that is not set — a random one printed once in the log. Every other login is made in Users & access.
  // (Accounts are never re-created on start: a deleted login stays deleted.)
  const { OWNER } = require('../lib/owner');
  const pass = process.env.ADMIN_PASS || require('crypto').randomBytes(9).toString('base64url');
  await backend.run("INSERT INTO users (username, full_name, password_hash, role, team, asset_access) VALUES (?, ?, ?, 'admin', 'IT', 1)",
    [OWNER, OWNER.charAt(0).toUpperCase() + OWNER.slice(1), hashPassword(pass)]);
  console.log(process.env.ADMIN_PASS ? `\n  [seed] Created the owner login "${OWNER}" (password = ADMIN_PASS)\n`
    : `\n  [seed] Created the owner login "${OWNER}" with the one-time password: ${pass}\n         Sign in and change it (and set up two-step login) right away.\n`);
}

// Logins that still use an old default password ("<name>123", from the early seeds): flagged on Users & access and
// reported to IT in the Inbox until each one is changed. Runs on start; a password change clears the flag.
async function checkDefaultPasswords() {
  const { verifyPassword } = require('./auth-utils');
  const users = await backend.all('SELECT id, username, password_hash FROM users');
  const weak = [];
  for (const u of users) {
    const name = String(u.username || '').toLowerCase();
    const isWeak = [`${name}123`, name, '123456', 'password'].some(p => verifyPassword(p, u.password_hash));
    await backend.run('UPDATE users SET weak_password = ? WHERE id = ?', [isWeak ? 1 : 0, u.id]);
    if (isWeak) weak.push(u.username);
  }
  if (weak.length) {
    console.warn(`  [security] ${weak.length} login(s) still use a default password: ${weak.join(', ')} — change them in Users & access`);
    const msg = `${weak.length} login(s) still use a default password: ${weak.join(', ')}. Change them in Users & access now.`;
    const last = await backend.get("SELECT id FROM notifications WHERE message = ? AND created_at > datetime('now', '-1 day')", [msg]).catch(() => null);
    if (!last) await backend.run("INSERT INTO notifications (audience, country, scope, level, message) VALUES ('IT', NULL, 'system', 'warning', ?)", [msg]).catch(() => {});
  }
}

// On first boot with an empty assets table, load db/seed-data.json if present.
async function seedAssets() {
  const { c } = await backend.get('SELECT COUNT(*) AS c FROM assets');
  if (Number(c) > 0) return;

  const seedPath = path.join(__dirname, 'seed-data.json');
  if (!fs.existsSync(seedPath)) return;

  let rows;
  try { rows = JSON.parse(fs.readFileSync(seedPath, 'utf8')); }
  catch (e) { console.error('[seed] Could not parse seed-data.json:', e.message); return; }

  for (const r of rows) {
    await backend.run(`
      INSERT INTO assets
        (location, department, computer_no, brand_model, date_assigned,
         serial_no, mk, asset_code, user_name, ad_name, history_usage, remark, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.location || '', r.department || '', r.computer_no || '', r.brand_model || '',
       r.date_assigned || '', r.serial_no || '', r.mk || '', r.asset_code || '',
       r.user_name || '', r.ad_name || '', r.history_usage || '', r.remark || '',
       r.status || 'Active']
    );
  }
  console.log(`[seed] Loaded ${rows.length} assets from seed-data.json`);
}

// Write an audit entry. Safe to await on every mutation.
// The request being served (set in server.js): its IP, and whether the route already wrote an audit
// entry — so the activity log adds a generic "what was called" entry only when nothing else was recorded.
const { AsyncLocalStorage } = require('async_hooks');
const auditCtx = new AsyncLocalStorage();

async function audit(user, action, assetId, details) {
  const ctx = auditCtx.getStore();
  if (ctx) ctx.audited = true;
  try {
    await run(
      'INSERT INTO audit_log (user_id, username, action, asset_id, details, ip) VALUES (?, ?, ?, ?, ?, ?)',
      [user ? user.id || null : null, user ? user.username : 'system', action, assetId || null, String(details || '').slice(0, 2000),
        (ctx && ctx.ip) || '']
    );
  } catch (e) {
    console.error('audit failed:', e.message);
  }
}

module.exports = { init, get, all, run, script, batch, splitBatches, errorText, audit, auditCtx, notify, getMeta, setMeta, USE_TURSO };
