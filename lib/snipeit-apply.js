/* Update app records from an edited Snipe-IT upload file ("Upload (check)" sheet, or the plain 18-column sheet).

   Each row is matched to our asset (column "Our asset code": the app record "ID n", else ECC · S4, else Asset Number(SAP) = our ECC / S4, else the
   serial). The row is compared with what the app exports for that asset NOW, so only cells you edited count — values
   the export fills itself (the old draft's asset number, a guessed category …) are never written back.
   Edited cells → asset fields:
     Asset Number(SAP) → Asset Code (ECC)     Device Definition → Asset Description   Model → Brand/Model
     Category → Asset Type                    Username → AD Name (User Name when the asset has no AD name and the
     Serial Number → Serial                     value has a space)
     Status: In Use → Active, Ready to Deploy → Stock, Broken → Broken
     Cost Center / Cost Center Definition     Purchasing Price → Cost ("<n> USD")      Purchasing Date → Purchase Date
     Company "Hayat <country>" → Country      Vendor → Vendor                          Company Code(SAP) → Location (Factory / Office)
   Not saved (shown as such): Producer (from the model), Employee Number. (from User Inventory), ITJSM ticket, Retirement Date.
   Saving goes through PUT /api/assets/:id as the signed-in user (same locks, history line and audit as an edit by hand). */
const XLSX = require('xlsx');
const { HEADERS } = require('./snipeit-export');

const str = (v) => (v == null ? '' : String(v)).replace(/\s*[\r\n]+\s*/g, ' / ').trim();
const up = (v) => str(v).replace(/\s+/g, '').toUpperCase();
const CAT_BACK = { 'monitor': 'Screen', 'desk phone': 'IP phone', 'hand terminal': 'Hand terminals' };
const STATUS_BACK = { 'in use': 'Active', 'ready to deploy': 'Stock', 'broken': 'Broken', 'active': 'Active', 'stock': 'Stock' };
const NOT_SAVED = { 3: 'comes from the model', 6: 'comes from User Inventory (Employee ID)', 11: 'not kept in the app', 14: 'not kept in the app' };

// Cell → { field, value } or { error }
function toField(i, v, asset) {
  const s = str(v);
  switch (i) {
    case 0: return { field: 'asset_code', value: s };
    case 1: return { field: 'asset_description', value: s };
    case 2: return { field: 'brand_model', value: s };
    case 4: return { field: 'asset_type', value: CAT_BACK[s.toLowerCase()] || s };
    case 5: return (!str(asset.ad_name) && /\s/.test(s)) ? { field: 'user_name', value: s } : { field: 'ad_name', value: s };
    case 7: return { field: 'serial_no', value: s };
    case 8: { const st = STATUS_BACK[s.toLowerCase()]; return st ? { field: 'status', value: st } : { error: `Status "${s}" — use In Use, Ready to Deploy or Broken` }; }
    case 9: return { field: 'cost_center', value: s };
    case 10: return { field: 'cost_center_desc', value: s };
    case 12: { if (!s) return { field: 'cost', value: '' }; const n = Number(s.replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? { field: 'cost', value: `${n} USD` } : { error: `Purchasing Price "${s}" is not a number` }; }
    case 13: { if (!s) return { field: 'purchase_date', value: '' }; if (/^\d+(\.\d+)?$/.test(s)) { const d = XLSX.SSF.parse_date_code(Number(s)); if (d) return { field: 'purchase_date', value: `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` }; }
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? { field: 'purchase_date', value: s } : { error: `Purchasing Date "${s}" — use YYYY-MM-DD` }; }
    case 15: { const c = s.replace(/^hayat\s+/i, ''); return ['Vietnam', 'Thailand', 'Malaysia'].includes(c) ? { field: 'country', value: c } : { error: `Company "${s}" — use Hayat Vietnam / Thailand / Malaysia` }; }
    case 16: return { field: 'vendor', value: s };
    case 17: { if (!s) return { field: 'location', value: '' }; const l = /^factory$/i.test(s) ? 'Factory' : /^office$/i.test(s) ? 'Office' : null; return l ? { field: 'location', value: l } : { error: `Company Code(SAP) "${s}" — use Factory or Office` }; }
    default: return null;
  }
}

// Rows of the edited file: { line, source, codes, vals[18] }
function readFile(buf) {
  const wb = XLSX.read(buf, { type: 'buffer' });
  const names = [...wb.SheetNames].sort((a, b) => (/upload \(check\)/i.test(b) ? 1 : 0) - (/upload \(check\)/i.test(a) ? 1 : 0));
  for (const name of names) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
    const hi = grid.findIndex(r => r.some(c => /^asset number\(sap\)$/i.test(str(c))));
    if (hi < 0 || /not in upload|price not/i.test(name)) continue;
    const head = grid[hi].map(h => str(h).toLowerCase());
    const col = HEADERS.map(h => head.indexOf(h.toLowerCase()));
    const si = head.indexOf('source'), ci = head.indexOf('our asset code');
    const rows = [];
    grid.slice(hi + 1).forEach((r, k) => {
      const vals = col.map(i => (i < 0 ? undefined : (typeof r[i] === 'number' && (i === col[0] || i === col[7]) ? String(r[i]) : r[i])));
      const filled = vals.filter(v => str(v) !== '').length;
      if (!filled || (filled === 1 && str(vals[0]) && !str(r[si] || ''))) return;   // blank or category heading row
      rows.push({ line: hi + k + 2, source: si >= 0 ? str(r[si]) : '', codes: ci >= 0 ? str(r[ci]) : '', vals });
    });
    return { sheet: name, rows, columns: col.map((i, j) => (i < 0 ? null : HEADERS[j])).filter(Boolean) };
  }
  return null;
}

/* file rows + our assets + current export rows (by asset id) → preview items
   { line, asset_id, tag, model, changes: [{ col, field, app, file }], notSaved: [col], problems: [text], skip } */
function preview(file, assets, exportById) {
  const byEcc = new Map(), byS4 = new Map(), bySerial = new Map(), byId = new Map();
  for (const a of assets) {
    byId.set(a.id, a);
    if (str(a.asset_code)) byEcc.set(up(a.asset_code), a);
    if (str(a.asset_s4)) byS4.set(up(a.asset_s4), a);
    if (str(a.serial_no)) bySerial.set(up(a.serial_no), a);
  }
  const items = [], used = new Set();
  for (const r of file.rows) {
    const tag = str(r.vals[0]), model = str(r.vals[2]) || str(r.vals[1]);
    if (/^old only$/i.test(r.source)) { items.push({ line: r.line, tag, model, skip: 'Only in the old draft — not in the app (add it in Asset Inventory)', changes: [] }); continue; }
    let a = null;
    const idm = r.codes.match(/\bID\s+(\d+)/i);
    if (idm) a = byId.get(Number(idm[1])) || null;                  // the app record ID — exact
    const ecc = (r.codes.match(/ECC\s+([^·—]+)/i) || [])[1], s4 = (r.codes.match(/S4\s+([^·—]+)/i) || [])[1];
    if (!a && ecc) a = byEcc.get(up(ecc)); if (!a && s4) a = byS4.get(up(s4));
    if (!a && tag) a = byEcc.get(up(tag)) || byS4.get(up(tag));
    if (!a && str(r.vals[7])) a = bySerial.get(up(r.vals[7]));
    if (!a) { items.push({ line: r.line, tag, model, skip: 'No asset in the app with this asset code or serial', changes: [] }); continue; }
    if (used.has(a.id)) { items.push({ line: r.line, tag, model, asset_id: a.id, skip: 'The same asset is on an earlier row of the file', changes: [] }); continue; }
    used.add(a.id);
    const cur = exportById.get(a.id);
    if (!cur) { items.push({ line: r.line, tag, model, asset_id: a.id, skip: 'Not in your countries', changes: [] }); continue; }
    const changes = [], notSaved = [], problems = [];
    r.vals.forEach((v, i) => {
      if (v === undefined) return;                                  // column not in the file
      if (str(v) === str(cur[i])) return;                           // not edited
      if (NOT_SAVED[i]) { notSaved.push(`${HEADERS[i]} (${NOT_SAVED[i]})`); return; }
      const f = toField(i, v, a);
      if (!f) return;
      if (f.error) { problems.push(f.error); return; }
      if (str(a[f.field]) === f.value) return;                      // the app already has it
      changes.push({ col: HEADERS[i], field: f.field, app: str(a[f.field]), file: f.value });
    });
    if (changes.length || notSaved.length || problems.length)
      items.push({ line: r.line, asset_id: a.id, tag: str(a.asset_code) || str(a.asset_s4) || tag, model: str(a.brand_model) || model, changes, notSaved, problems });
  }
  return items;
}

module.exports = { readFile, preview };
