// Check a database file (e.g. a nightly snapshot) without changing it: is it a healthy SQLite file, and what does it hold?
//   node scripts/db-check.js backups/assets-2026-12-20_0215.db          (on the server: inside the app container,
//   docker compose exec -T app node scripts/db-check.js /app/backups/<file>.db  — deploy/restore.sh --check does this)
// Prints the integrity check, the newest change and the row count of every table; exit code 1 if the file is not healthy.
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('Usage: node scripts/db-check.js <file.db>'); process.exit(1); }
let db;
try { db = new DatabaseSync(file, { readOnly: true }); } catch (e) { console.error('✗ Not a database file:', e.message); process.exit(1); }
try {
  const ok = db.prepare('PRAGMA integrity_check').all().map(r => Object.values(r)[0]);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
  const counts = Object.fromEntries(tables.map(t => [t, db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
  const last = (() => { try { return db.prepare('SELECT MAX(created_at) AS t FROM audit_log').get().t; } catch { return null; } })();
  const size = fs.statSync(file).size;
  console.log(`${ok[0] === 'ok' ? '✓' : '✗'} ${file} — ${(size / 1048576).toFixed(1)} MB, integrity: ${ok.slice(0, 3).join('; ')}`);
  console.log(`  last change in the audit log: ${last || '—'} UTC`);
  for (const k of ['assets', 'servers', 'personnel', 'users', 'licenses', 'asset_docs', 'devices', 'budget_item', 'net_devices', 'audit_log']) if (k in counts) console.log(`  ${k.padEnd(14)} ${counts[k]}`);
  console.log(`  (${tables.length} tables, ${Object.values(counts).reduce((s, n) => s + n, 0)} rows in all)`);
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: ok[0] === 'ok', counts }));
  process.exit(ok[0] === 'ok' && counts.users > 0 ? 0 : 1);
} catch (e) { console.error('✗ Could not read the database:', e.message); process.exit(1); }
