/* Snipe-IT check — "what changed in our app since Snipe-IT was last updated", IT assets only (the assets table).

   The upload file IT downloads (Reports → Snipe-IT upload file, CSV or Excel) is what goes into Snipe-IT, so each
   download by the IT team is recorded: every row becomes the Snipe-IT copy of that asset (table snipeit_sync, key =
   Asset Number(SAP)) and the download is listed in snipeit_exports.

   The check compares the current upload rows with those copies:
     new      — an asset tag in the app that Snipe-IT has not got yet
     changed  — the same tag with different values (the list of columns: Snipe-IT value → app value)
     gone     — a tag Snipe-IT has that the app no longer exports (asset deleted, or its asset number changed)
   When IT has updated Snipe-IT, it confirms the rows ("Snipe-IT updated"): the copy becomes the app's values (gone:
   the copy is removed), so the row no longer shows in the next check. Users limited to some countries only see and
   confirm their countries. */
const { all, batch, audit } = require('../db/database');
const { HEADERS } = require('./snipeit-export');

const str = (v) => (v == null ? '' : String(v)).trim();
const tagKey = (v) => str(v).replace(/\s+/g, '').toUpperCase();
const countryOf = (row) => str(row[15]).replace(/^hayat\s+/i, '');
const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const inList = (list, country) => !list || list.some(c => str(c).toLowerCase() === country.toLowerCase());

// Every downloaded upload row becomes the Snipe-IT copy of that asset.
async function recordExport(user, rows, kind, scope) {
  const at = nowSql(), by = user.full_name || user.username;
  const stmts = rows.filter(r => tagKey(r[0])).map(r => ({
    sql: `INSERT INTO snipeit_sync (tag, country, row_json, how, updated_at, updated_by) VALUES (?, ?, ?, 'export', ?, ?)
          ON CONFLICT(tag) DO UPDATE SET country = excluded.country, row_json = excluded.row_json, how = 'export',
            updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    args: [tagKey(r[0]), countryOf(r), JSON.stringify(r.map(str)), at, by] }));
  stmts.push({ sql: 'INSERT INTO snipeit_exports (at, by_user, kind, rows, scope) VALUES (?, ?, ?, ?, ?)', args: [at, by, kind, stmts.length, scope || ''] });
  await batch(stmts);
}

/* current: { rows (18 values), full (rows with _codes, _src) } from uploadRows(); list: countries of the user or null.
   → { lastExport, changes: [{ tag, kind, country, model, user, codes, fields: [{ col, snipe, app }], app, snipe }], counts } */
async function compare(current, list) {
  const copies = (await all('SELECT tag, country, row_json, how, updated_at, updated_by FROM snipeit_sync'))
    .filter(c => inList(list, c.country || ''));
  const byTag = new Map(copies.map(c => [c.tag, c]));
  const exports = await all('SELECT at, by_user, kind, rows, scope FROM snipeit_exports ORDER BY id DESC LIMIT 1');
  const changes = [], seen = new Set();
  current.rows.forEach((r, i) => {
    const tag = tagKey(r[0]); if (!tag) return;
    seen.add(tag);
    const app = r.map(str), full = current.full[i] || {};
    const base = { tag: str(r[0]), country: countryOf(r), model: app[2] || app[1], user: app[5], codes: full._codes || '', app };
    const c = byTag.get(tag);
    if (!c) { changes.push({ ...base, kind: 'new', fields: [] }); return; }
    let snipe; try { snipe = JSON.parse(c.row_json); } catch { snipe = []; }
    const fields = [];
    HEADERS.forEach((h, j) => { if (str(snipe[j]) !== app[j]) fields.push({ col: h, snipe: str(snipe[j]), app: app[j] }); });
    if (fields.length) changes.push({ ...base, kind: 'changed', fields, snipe, since: c.updated_at, sinceBy: c.updated_by, how: c.how });
  });
  for (const c of copies) {
    if (seen.has(c.tag)) continue;
    let snipe; try { snipe = JSON.parse(c.row_json); } catch { snipe = []; }
    changes.push({ tag: str(snipe[0]) || c.tag, kind: 'gone', country: c.country, model: str(snipe[2]) || str(snipe[1]), user: str(snipe[5]),
      codes: '', fields: [], snipe, since: c.updated_at, sinceBy: c.updated_by });
  }
  const order = { changed: 0, new: 1, gone: 2 };
  changes.sort((a, b) => order[a.kind] - order[b.kind] || a.country.localeCompare(b.country) || a.tag.localeCompare(b.tag));
  const counts = { new: 0, changed: 0, gone: 0, inSnipe: copies.length };
  for (const c of changes) counts[c.kind]++;
  return { lastExport: exports[0] || null, changes, counts };
}

// IT confirms Snipe-IT was updated for these tags: the copy takes the app's values (gone → removed).
async function confirm(user, tags, current, list) {
  const want = new Set((tags || []).map(tagKey).filter(Boolean));
  const at = nowSql(), by = user.full_name || user.username;
  const { changes } = await compare(current, list);
  const stmts = [], done = [];
  for (const c of changes) {
    const tag = tagKey(c.tag);
    if (!want.has(tag)) continue;
    if (c.kind === 'gone') stmts.push({ sql: 'DELETE FROM snipeit_sync WHERE tag = ?', args: [tag] });
    else stmts.push({ sql: `INSERT INTO snipeit_sync (tag, country, row_json, how, updated_at, updated_by) VALUES (?, ?, ?, 'confirmed', ?, ?)
          ON CONFLICT(tag) DO UPDATE SET country = excluded.country, row_json = excluded.row_json, how = 'confirmed',
            updated_at = excluded.updated_at, updated_by = excluded.updated_by`, args: [tag, c.country, JSON.stringify(c.app), at, by] });
    done.push(`${c.tag} (${c.kind})`);
  }
  if (stmts.length) await batch(stmts);
  if (done.length) await audit(user, 'UPDATE', null, `Snipe-IT updated — confirmed ${done.length} asset(s): ${done.slice(0, 30).join(', ')}${done.length > 30 ? ' …' : ''}`);
  return done.length;
}

module.exports = { recordExport, compare, confirm };
