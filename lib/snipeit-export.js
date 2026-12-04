/* Snipe-IT export — our assets in the Hayat Snipe-IT draft layout ("SnipeIT_CSVDraft_ENG_5_1_1.xlsx").

   The draft has 18 columns (below) and, per category, a green heading row ("Mobile phone", "Printer", …) followed by
   that category's assets. We build two files from the live data:
     xlsx  →  sheet "Snipe-IT draft": the same layout (headings, widths, $ price, date text)
              sheet "Import (flat)":  the same 18 columns, no heading rows — the rows Snipe-IT's CSV importer reads
              sheet "Check":          rows with something Snipe-IT needs that we don't have (no asset number, serial …)
     csv   →  the flat rows only (UTF-8, comma), ready for Snipe-IT → Admin → Import (no Source column)
   Excel columns A "Source" and B "Our asset code" (ECC · S4). With the old draft uploaded: the same asset (ECC/S4 number
   or serial) becomes one row "Old + our system" that keeps the old Asset Number(SAP); "Old only"; "Our system".

   Mapping (our field → draft column):
     Asset Number(SAP)  asset_code (ECC — as in the draft), else asset_s4      Device Definition  asset_description, else brand_model
     Model              brand_model                         Producer           known brand found in brand_model (blank if none)
     Category           asset_type (Screen → Monitor, IP phone → Desk Phone, …); no type → guessed from the model words
     Username           ad_name, else user_name             Employee Number.   personnel.employee_id (by AD name / name)
     Serial Number      serial_no                           Status             Active → In Use, Stock → Ready to Deploy, Broken → Broken
     Cost Center / Cost Center Definition  cost_center / cost_center_desc
     ITJSM Number/Ticket Number  (empty — we don't hold it)  Purchasing Price   cost when in USD (the draft is USD); other
                                                            currencies blank + Check sheet; merged rows take the old draft's price
     Purchasing Date    purchase_date (YYYY-MM-DD)          Retirement Date    (empty)
     Company            "Hayat <country>"                   Vendor             vendor
     Company Code(SAP)  the asset's site: Location → "Factory" / "Office" (blank location → blank, on the Check sheet)
     Employee Number. = the person's User ID: personnel.employee_id (AD / Entra Employee ID), found by AD name (email
     before @, AD account, AD email) or by name; merged rows keep the old draft's number when we have none. */
const ExcelJS = require('exceljs');
const { parseCost } = require('./finance');

const COLUMNS = [
  ['Asset Number(SAP)', 21], ['Device Definition', 28], ['Model', 28], ['Producer', 18], ['Category', 14],
  ['Username', 23], ['Employee Number.', 18], ['Serial Number', 29], ['Status', 10], ['Cost Center', 13],
  ['Cost Center Definition', 39], ['ITJSM Number/Ticket Number', 28], ['Purchasing Price', 29], ['Purchasing Date', 15],
  ['Retirement Date', 15], ['Company', 14], ['Vendor', 37], ['Company Code(SAP)', 19],
];
const HEADERS = COLUMNS.map(c => c[0]);

// Company Code(SAP) column = Factory or Office (the asset's Location).
const siteOf = (loc) => { const v = String(loc || '').trim(); if (!v || v === '0') return '';
  if (/factory|plant|nh[aà] m[aá]y|warehouse/i.test(v)) return 'Factory'; if (/office|v[aă]n ph[oò]ng|\bhq\b/i.test(v)) return 'Office'; return v; };
const SITE_OK = /^(factory|office)$/i;
const STATUS = { Active: 'In Use', Stock: 'Ready to Deploy', Broken: 'Broken' };
const CATEGORY = { 'Screen': 'Monitor', 'IP phone': 'Desk Phone', 'Hand terminals': 'Hand Terminal' };
// Draft order first (Mobile phone, Printer, Monitor, Desk Phone), then the rest by size; "Not set" last.
const FIRST = ['Mobile phone', 'Printer', 'Monitor', 'Desk Phone', 'Laptop', 'Desktop', 'Tablet'];

// Producer = the brand at the start of "Brand/Model". Known names are written the usual way.
const BRANDS = ['Fuji Xerox', 'Hewlett Packard Enterprise', 'HPE', 'HP', 'Dell', 'Lenovo', 'Apple', 'Cisco', 'Zebra', 'Ricoh', 'Epson',
  'Samsung', 'Asus', 'Acer', 'LG', 'Microsoft', 'Honeywell', 'Canon', 'Brother', 'Yealink', 'Logitech', 'Xiaomi', 'Oppo', 'Huawei',
  'Fortinet', 'Ubiquiti', 'Synology', 'APC', 'Hikvision', 'Dahua', 'Philips', 'ViewSonic', 'AOC', 'BenQ', 'Kyocera', 'Toshiba',
  'Panasonic', 'Sony', 'Datalogic', 'Urovo', 'Unitech', 'Bixolon', 'TSC', 'Godex', 'Polycom', 'Jabra', 'Avaya', 'MSI', 'Gigabyte', 'Intel'];
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BRAND_RE = BRANDS.map(b => [b, new RegExp(`(^|[^a-z0-9])${esc(b.toLowerCase())}($|[^a-z0-9])`)]);
const FAMILY = [[/\b(iphone|ipad|macbook|imac|mac ?mini|airpods)/i, 'Apple'], [/\b(latitude|optiplex|precision|vostro|inspiron)\b/i, 'Dell'],
  [/\b(thinkpad|thinkcentre|thinkvision|ideapad|yoga|x1 ?carbon|x1)\b/i, 'Lenovo'], [/\b(elitebook|probook|elitedesk|prodesk|laserjet|zbook|deskjet)\b/i, 'HP'],
  [/\bsurface\b/i, 'Microsoft'], [/\bgalaxy\b/i, 'Samsung'], [/\b(redmi|mi pad)\b/i, 'Xiaomi'], [/\bapeosport\b/i, 'Fuji Xerox']];
// Producer = a known brand anywhere in "Brand/Model" (or a product family that belongs to one); blank when unknown.
function producerOf(model) {
  const low = String(model || '').trim().toLowerCase();
  if (!low) return '';
  for (const [b, re] of BRAND_RE) if (re.test(low)) return b;
  for (const [re, b] of FAMILY) if (re.test(low)) return b;
  return '';
}
// No asset type → guess the category from the model words; else "Not set".
const GUESS = [[/\b(monitor|screen|display)\b/i, 'Monitor'], [/\b(ip ?phone|desk ?phone|cisco 78|cisco 88|yealink)/i, 'Desk Phone'],
  [/\b(iphone|mobile|cell ?phone|smartphone|galaxy s|redmi)\b/i, 'Mobile phone'], [/\b(ipad|tablet|surface go|tab )/i, 'Tablet'],
  [/\b(printer|laserjet|photocopy|copier|apeosport|label print)/i, 'Printer'], [/\b(hand ?terminal|handheld|pda|scanner)\b/i, 'Hand Terminal'],
  [/\b(desktop|optiplex|thinkcentre|elitedesk|prodesk|all[- ]in[- ]one|aio)\b/i, 'Desktop'],
  [/\b(laptop|notebook|thinkpad|latitude|elitebook|probook|macbook|ideapad|yoga|x1|t4\d\d|t14|zbook|vostro|surface (laptop|pro))\b/i, 'Laptop'],
  [/\b(tv|television)\b/i, 'TV'], [/\bups\b/i, 'UPS'], [/\b(camera|webcam)\b/i, 'Camera'], [/\b(projector|projection)\b/i, 'Projector']];
const categoryOf = (t, model) => {
  const v = String(t || '').trim();
  if (v) return CATEGORY[v] || v;
  const m = String(model || '');
  for (const [re, c] of GUESS) if (re.test(m)) return c;
  return 'Not set';
};
const num = (v) => { const n = Number(String(v == null ? '' : v).replace(/[^0-9.-]/g, '')); return String(v || '').trim() !== '' && Number.isFinite(n) ? n : ''; };
// Text on one line: line breaks inside a cell (e.g. serial + IMEI) become " / ".
const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s*[\r\n]+\s*/g, ' / ').trim() : v);
const dateOf = (v) => { const s = String(v || '').trim(); const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[0] : s; };

/* raw: asset rows (SELECT * FROM assets) · people: personnel rows (id, display_name, email, employee_id)
   → { sections: [{ category, rows: [[18 values]] }], flat: [[…]], issues: [{ row, problem }] } */
function build(raw, people, servers) {
  const byAd = new Map(), byName = new Map();
  for (const p of people || []) {
    const id = String(p.employee_id || '').trim();
    if (!id) continue;
    for (const k of [String(p.email || '').split('@')[0], p.ad_sam, String(p.ad_email || '').split('@')[0]]) {
      const key = String(k || '').trim().toLowerCase();
      if (key && !byAd.has(key)) byAd.set(key, id);
    }
    if (p.display_name) byName.set(String(p.display_name).trim().toLowerCase(), id);
  }
  // User ID of an AD name / username / full name.
  const userId = (v) => { const k = String(v || '').trim().toLowerCase(); return k ? (byAd.get(k) || byName.get(k) || '') : ''; };
  const groups = new Map();
  const issues = [];
  for (const a of raw) {
    const cat = categoryOf(a.asset_type, `${a.brand_model || ''} ${a.asset_description || ''}`);
    const guessed = !String(a.asset_type || '').trim() && cat !== 'Not set';
    const user = String(a.ad_name || '').trim() || String(a.user_name || '').trim();
    const emp = userId(a.ad_name) || userId(a.user_name);
    const tag = realTag(a.asset_code) || realTag(a.asset_s4);   // the draft uses the ECC code
    // The draft's price is in USD: only a USD cost goes in; another currency is left blank and listed on the Check sheet.
    const pc = parseCost(a.cost, a.country);
    const usd = pc && pc.currency === 'USD' ? pc.amount : '';
    const otherCost = pc && pc.amount && pc.currency !== 'USD' ? String(a.cost).trim() : '';
    const row = [
      tag, String(a.asset_description || '').trim() || String(a.brand_model || '').trim(), String(a.brand_model || '').trim(),
      producerOf(a.brand_model), cat, user, emp, String(a.serial_no || '').trim(), STATUS[a.status] || a.status || '',
      a.cost_center || '', a.cost_center_desc || '', '', usd, dateOf(a.purchase_date), '',
      a.country ? `Hayat ${a.country}` : '', a.vendor || '', siteOf(a.location),
    ].map(oneLine);
    row._src = 'ours'; row._id = a.id; row._kind = 'asset';
    row._tags = [realTag(a.asset_s4), realTag(a.asset_code)].map(normTag).filter(Boolean);
    row._otherCost = otherCost;
    row._codes = [a.asset_code && `ECC ${String(a.asset_code).trim()}`, a.asset_s4 && `S4 ${String(a.asset_s4).trim()}`, `ID ${a.id}`].filter(Boolean).join(' · ');   // ID = the app record (the upload back matches on it)
    row._serials = serialKeys(a.serial_no);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(row);
    const miss = [];
    if (!tag) miss.push('no asset number (ECC / S4) — Snipe-IT needs one');
    if (!row[7]) miss.push('no serial');
    if (cat === 'Not set') miss.push('no asset type → no category');
    else if (guessed) miss.push(`no asset type — category guessed from the model as "${cat}"`);
    if (!row[2]) miss.push('no model');
    if (otherCost) miss.push(`price not in USD (${otherCost}) — Purchasing Price left blank`);
    if (!row[17]) miss.push('no location — Company Code(SAP) needs Factory or Office');
    if (user && !emp) miss.push(`no User ID (Employee ID) found for ${user}`);
    if (miss.length) issues.push({ id: a.id, tag, model: row[2], serial: row[7], country: a.country || '', problem: miss.join('; ') });
  }
  // IT servers & network devices (Server Inventory, not OT): same 18 columns; Device Definition = hostname.
  for (const v of servers || []) {
    const tag = realTag(v.asset_code);
    const cat = String(v.category || '').trim() || 'Server';
    const pc = parseCost(v.cost, v.country);
    const usd = pc && pc.currency === 'USD' ? pc.amount : '';
    const otherCost = pc && pc.amount && pc.currency !== 'USD' ? String(v.cost).trim() : '';
    const row = [
      tag, String(v.hostname || '').trim() || String(v.brand_model || '').trim(), String(v.brand_model || '').trim(),
      String(v.producer || '').trim() || producerOf(v.brand_model), cat, '', '', String(v.serial_no || '').trim(), STATUS[v.status] || v.status || '',
      '', '', '', usd, dateOf(v.purchase_date), '', v.country ? `Hayat ${v.country}` : '', v.vendor || '', siteOf(v.location),
    ].map(oneLine);
    row._src = 'ours'; row._id = v.id; row._kind = 'server';
    row._tags = tag ? [normTag(tag)] : [];
    row._otherCost = otherCost;
    row._codes = [tag && `ECC ${tag}`, `SRV ${v.id}`].filter(Boolean).join(' · ');   // SRV = the Server Inventory record
    row._serials = serialKeys(v.serial_no);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(row);
    const miss = [];
    if (!tag) miss.push('no asset number — Snipe-IT needs one');
    if (!row[7]) miss.push('no serial');
    if (otherCost) miss.push(`price not in USD (${otherCost}) — Purchasing Price left blank`);
    if (!row[17]) miss.push('no location — Company Code(SAP) needs Factory or Office');
    if (miss.length) issues.push({ id: `server ${v.id}`, tag, model: row[2], serial: row[7], country: v.country || '', problem: miss.join('; ') });
  }
  return { ...arrange(groups), issues, merged: false, userId };
}

/* Which records belong in Snipe-IT (the Snipe-IT list):
   assets — Vietnam: only with an asset code (ECC or S4); Thailand and Malaysia: all; other countries: none.
   servers — every IT server & network device (Server Inventory, not OT), in the same countries. */
const SNIPE_COUNTRIES = ['Vietnam', 'Thailand', 'Malaysia'];
function realTag(v) { const t = String(v || '').trim(); return /^(missing|lost\b.*|n\/?a|none|null|tbd|no|-+|0+)$/i.test(t) ? '' : t; }
const assetInSnipe = (a) => (a.country === 'Vietnam' ? !!(realTag(a.asset_code) || realTag(a.asset_s4)) : SNIPE_COUNTRIES.includes(a.country));
const serverInSnipe = (v) => String(v.it_ot || '').toUpperCase() !== 'OT' && SNIPE_COUNTRIES.includes(v.country);

// Category sections in the draft order. In each: old + our system, then old only, then our system only; then cost
// center, asset number.
const GROUP = { both: 0, old: 1, ours: 2 };
function cmpRows(p, q) {
  return ((GROUP[p._src] || 0) - (GROUP[q._src] || 0)) || String(p[9]).localeCompare(String(q[9])) || String(p[0]).localeCompare(String(q[0]));
}
function arrange(groups) {
  const order = [...groups.keys()].sort((x, y) => {
    const ix = FIRST.indexOf(x), iy = FIRST.indexOf(y);
    if (x === 'Not set') return 1; if (y === 'Not set') return -1;
    if (ix !== -1 || iy !== -1) return (ix === -1 ? 99 : ix) - (iy === -1 ? 99 : iy);
    return groups.get(y).length - groups.get(x).length || x.localeCompare(y);
  });
  const sections = order.map(category => ({
    category,
    rows: groups.get(category).sort(cmpRows),
  }));
  return { sections, flat: sections.flatMap(s => s.rows) };
}

// ── Old draft (the file filled by hand before) ───────────────────────────────
const normTag = (v) => String(v == null ? '' : v).replace(/\s+/g, '').replace(/\.0+$/, '').toUpperCase();
// A serial cell can hold two values (serial + IMEI): each part is a key, and the whole without separators too.
function serialKeys(v) {
  const s = String(v == null ? '' : v).toUpperCase();
  const parts = s.split(/[\/\r\n,;]+/).map(x => x.replace(/[^A-Z0-9]/g, '')).filter(x => x.length >= 4 && !/^(NONE|NA|N\/A|0+)$/.test(x));
  const whole = s.replace(/[^A-Z0-9]/g, '');
  return [...new Set([...parts, whole].filter(x => x.length >= 4 && !/^(NONE|0+)$/.test(x)))];
}
/* Rows of an old draft workbook: every sheet, the row with "Asset Number(SAP)" is the header; category heading rows
   (only the first cell filled) set the category of the rows below. → [[18 values]] */
function readOld(buf) {
  const XLSX = require('xlsx');
  const wb = XLSX.read(buf, { type: 'buffer' });
  const out = [];
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
    const hi = grid.findIndex(r => r.some(c => /^asset number/i.test(String(c).trim())));
    if (hi < 0) continue;
    const head = grid[hi].map(h => String(h).trim().toLowerCase());
    const col = HEADERS.map(h => head.indexOf(h.toLowerCase()));
    if (col[0] < 0) continue;
    let heading = '';
    for (const r of grid.slice(hi + 1)) {
      const vals = col.map(i => (i < 0 ? '' : r[i]));
      const filled = vals.filter(v => String(v).trim() !== '').length;
      if (!filled) continue;
      if (filled === 1 && String(vals[0]).trim()) { heading = String(vals[0]).trim(); continue; }   // category heading row
      const row = vals.map((v, i) => {
        if (i === 12) return num(v);
        if (typeof v === 'number' && (i === 0 || i === 7 || i === 6)) return v === 0 ? '' : String(Math.round(v) === v ? BigInt(Math.round(v)) : v);
        if (typeof v === 'number' && (i === 13 || i === 14)) { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : ''; }
        return oneLine(String(v));
      });
      if (!row[4]) row[4] = heading;
      out.push(row);
    }
  }
  return out;
}
/* Merge the old draft into our rows. Same asset (asset number = our ECC or S4, or the same serial) → ONE row
   "Old + our system": the old draft's Asset Number(SAP) is kept, the other columns are ours with blanks filled from
   the old row; column B keeps our own codes (ECC · S4) and says when the old number differs. Old rows we don't have
   → "Old only". */
function merge(data, oldRows) {
  const byTag = new Map(), bySerial = new Map();
  for (const r of data.flat) {
    for (const t of r._tags) if (!byTag.has(t)) byTag.set(t, r);
    for (const k of r._serials) if (!bySerial.has(k)) bySerial.set(k, r);
  }
  const groups = new Map(data.sections.map(s => [s.category, s.rows]));
  let both = 0, oldOnly = 0, again = 0;
  for (const o of oldRows) {
    const t = normTag(o[0]);
    let m = (t && byTag.get(t)) || null, how = m ? 'number' : '';
    if (!m) for (const k of serialKeys(o[7])) { m = bySerial.get(k); if (m) { how = 'serial'; break; } }
    if (m && m._src !== 'both') {
      m._src = 'both'; both++;
      o.forEach((v, i) => {
        if (i === 17 && !SITE_OK.test(String(v).trim())) return;   // the old draft's "VN40" is not a site
        if ((m[i] === '' || m[i] == null) && v !== '' && v != null) m[i] = v;
      });
      if (data.userId && m[5]) m[6] = data.userId(m[5]) || m[6];   // our User ID for the (old draft's) username
      if (String(o[0]).trim()) m[0] = String(o[0]).trim();                      // keep the old draft's asset code
      if (o[12] !== '' && o[12] != null) { m[12] = o[12]; m._otherCost = ''; }   // the old draft's price (USD)
      if (t && !m._tags.includes(t)) m._note = `old number ${o[0]} ≠ ours (same serial)`;
      else if (how === 'serial') m._note = 'matched by serial';
      continue;
    }
    if (m) { again++; m._note = [m._note, `also in the old draft again (${o[0] || o[7]})`].filter(Boolean).join('; '); continue; }
    const row = o.slice(); row._src = 'old'; row._tags = []; row._serials = []; row._codes = '';
    if (data.userId && row[5]) row[6] = data.userId(row[5]) || row[6];
    if (!SITE_OK.test(String(row[17]).trim())) row[17] = '';
    const cat = categoryOf(row[4], row[2] || row[1]);
    if (cat !== 'Not set') row[4] = cat;
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(row); oldOnly++;
  }
  const ours = data.flat.filter(r => r._src === 'ours').length;
  return { ...arrange(groups), issues: data.issues, merged: true, userId: data.userId, counts: { both, oldOnly, ours, again, old: oldRows.length } };
}

// Columns A-B of the Excel sheets: where the row comes from, and our own asset codes (ECC · S4) so none is lost.
const SOURCE = { ours: ['Our system', 'FFDBEAFE'], both: ['Old + our system', 'FFDCFCE7'], old: ['Old only', 'FFFEF3C7'] };
const LEAD = 2;
function styleSheet(ws) {
  ws.columns = [{ width: 17 }, { width: 34 }, ...COLUMNS.map(([, width]) => ({ width }))];
  const h = ws.getRow(1);
  h.values = ['Source', 'Our asset code', ...HEADERS];
  h.font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}
function addAsset(ws, r) {
  const [label, color] = SOURCE[r._src] || SOURCE.ours;
  const row = ws.addRow([label, [r._codes, r._note].filter(Boolean).join(' — '), ...r]);
  row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
  if (r._note && /≠|again/.test(r._note)) row.getCell(2).font = { bold: true, color: { argb: 'FF991B1B' } };
  row.getCell(LEAD + 8).numFmt = '@';                // serials stay text (no 3.5E+14)
  row.getCell(LEAD + 1).numFmt = '@';
  if (r[12] !== '') row.getCell(LEAD + 13).numFmt = '"$"#,##0.00';
  return row;
}

async function xlsx(data, meta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hayat IT Asset Management';
  const draft = wb.addWorksheet('Snipe-IT draft');
  styleSheet(draft);
  for (const s of data.sections) {
    const hr = draft.addRow(['', '', s.category]);
    for (let c = 1; c <= HEADERS.length + LEAD; c++) hr.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC2F1C8' } };
    hr.font = { bold: true };
    for (const r of s.rows) addAsset(draft, r);
  }
  const flat = wb.addWorksheet('Import (flat)');
  styleSheet(flat);
  for (const r of data.flat) addAsset(flat, r);
  flat.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: HEADERS.length + LEAD } };

  const chk = wb.addWorksheet('Check');
  chk.columns = [{ header: 'Our ID', width: 9 }, { header: 'Asset Number(SAP)', width: 20 }, { header: 'Model', width: 30 },
    { header: 'Serial Number', width: 24 }, { header: 'Country', width: 12 }, { header: 'To fix before import', width: 70 }];
  chk.getRow(1).font = { bold: true };
  chk.views = [{ state: 'frozen', ySplit: 1 }];
  for (const i of data.issues) chk.addRow([i.id, i.tag, i.model, i.serial, i.country, i.problem]);
  chk.addRow([]);
  chk.addRow(['', `Generated ${meta.generated}${meta.by ? ' by ' + meta.by : ''} · ${meta.scope} · ${data.flat.length} assets, ${data.issues.length} to check`]);
  if (data.merged) {
    const c = data.counts;
    chk.addRow(['', `Old draft: ${c.old} rows → ${c.both} merged with our asset ("Old + our system", old asset number kept), ${c.oldOnly} only in the old draft ("Old only")${c.again ? `, ${c.again} listed twice in the old draft` : ''}; ${c.ours} only in our system.`]);
  }
  return wb.xlsx.writeBuffer();
}

/* Upload file for Snipe-IT → Admin → Import: exactly the 18 draft columns, one row per asset. Left out (listed on the
   "Not in upload" sheet): rows with no Asset Number(SAP) — Snipe-IT needs the asset tag — and a second row with the same
   asset number (Snipe-IT would overwrite the first). → { rows, left: [{ reason, row }] } */
function uploadRows(data) {
  const seen = new Set(), rows = [], full = [], left = [], price = [];
  for (const r of data.flat) {
    const tag = normTag(r[0]);
    const clean = r.slice(0, HEADERS.length);
    if (!tag) { left.push({ reason: 'No Asset Number(SAP) — add the ECC/S4 code in the app', row: r }); continue; }
    if (seen.has(tag)) { left.push({ reason: `Asset number ${r[0]} is on another row already`, row: r }); continue; }
    seen.add(tag); rows.push(clean); full.push(r);
    if (r._otherCost) price.push([r[0], r[2], r[7], r[15], r._otherCost]);
  }
  return { rows, full, left, price };
}
// Rows → category heading rows + rows (the order of data.flat is already by category).
function addSections(ws, list) {
  let cat = null;
  for (const r of list) {
    if (r[4] !== cat) {
      cat = r[4];
      const hr = ws.addRow(['', '', cat || 'Not set']);
      for (let c = 1; c <= HEADERS.length + LEAD; c++) hr.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC2F1C8' } };
      hr.font = { bold: true };
    }
    addAsset(ws, r);
  }
}
async function uploadXlsx(up, meta, info) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hayat IT Asset Management';
  // 1) To read and check: like the merged file — Source, our codes, category headings.
  const ck = wb.addWorksheet('Upload (check)');
  styleSheet(ck);
  addSections(ck, up.full);
  ck.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: HEADERS.length + LEAD } };
  // 2) What Snipe-IT reads: the 18 columns only (= the CSV).
  const ws = wb.addWorksheet('Snipe-IT upload');
  ws.columns = COLUMNS.map(([, width]) => ({ width }));
  ws.getRow(1).values = HEADERS; ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of up.rows) {
    const row = ws.addRow(r);
    row.getCell(1).numFmt = '@'; row.getCell(8).numFmt = '@';
    if (r[12] !== '') row.getCell(13).numFmt = '0.00';
  }
  // 3) Left out, same look, with the reason first.
  const lw = wb.addWorksheet('Not in upload');
  lw.columns = [{ width: 46 }, { width: 17 }, { width: 34 }, ...COLUMNS.map(([, width]) => ({ width }))];
  lw.getRow(1).values = ['Why not in upload', 'Source', 'Our asset code', ...HEADERS]; lw.getRow(1).font = { bold: true };
  lw.views = [{ state: 'frozen', ySplit: 1 }];
  for (const l of up.left) {
    const r = l.row, [label, color] = SOURCE[r._src] || SOURCE.ours;
    const row = lw.addRow([l.reason, label, [r._codes, r._note].filter(Boolean).join(' — '), ...r.slice(0, HEADERS.length)]);
    row.getCell(1).font = { color: { argb: 'FF991B1B' } };
    row.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
    row.getCell(4).numFmt = '@'; row.getCell(11).numFmt = '@';
  }
  lw.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: HEADERS.length + 3 } };
  if (up.price.length) {
    const pw = wb.addWorksheet('Price not in USD');
    pw.columns = [{ header: 'Asset Number(SAP)', width: 20 }, { header: 'Model', width: 34 }, { header: 'Serial Number', width: 24 },
      { header: 'Company', width: 16 }, { header: 'Our cost (left out of Purchasing Price)', width: 36 }];
    pw.getRow(1).font = { bold: true };
    for (const r of up.price) pw.addRow(r);
  }
  const iw = wb.addWorksheet('How to upload');
  iw.columns = [{ width: 110 }];
  [`Snipe-IT upload file — generated ${meta.generated}${meta.by ? ' by ' + meta.by : ''} · ${meta.scope}`,
    `${up.rows.length} assets in the upload, ${up.left.length} left out (sheet "Not in upload").`,
    up.price.length ? `${up.price.length} assets have a cost in another currency than USD: Purchasing Price is blank for them (sheet "Price not in USD").` : 'All prices are in USD.',
    info ? `Old draft included: ${info.name} (${info.rows} rows, uploaded ${info.at} by ${info.by}).` : 'No old draft on the server — our system only.',
    '',
    'Sheet "Upload (check)": the rows of the upload, to read and check — Source (Old + our system / Old only / Our system),',
    '   our asset codes (ECC · S4) and a heading per category. Sheet "Snipe-IT upload": the same rows, only the 18 columns Snipe-IT reads.',
    '',
    '1. Snipe-IT needs CSV: use the 🧾 CSV button of this report (same rows), or File → Save As → CSV UTF-8 from sheet "Snipe-IT upload".',
    '2. Snipe-IT → Admin → Import → Select import file → choose the CSV → Process.',
    '3. Import type: Asset. Tick "Update existing values" to update assets with the same Asset Tag.',
    '4. Map the columns: Asset Number(SAP) → Asset Tag, Device Definition → Item Name, Model → Model Name, Producer → Manufacturer,',
    '   Category → Category, Username → Username, Serial Number → Serial Number, Status → Status, Purchasing Price → Purchase Cost,',
    '   Purchasing Date → Purchase Date, Company → Company, Vendor → Supplier; Employee Number., Cost Center, Cost Center Definition,',
    '   ITJSM Number, Retirement Date and Company Code(SAP) → the custom fields of the same name (create them in Snipe-IT first).',
    '5. Take a Snipe-IT backup before importing (Admin → Backups).',
  ].forEach(t => iw.addRow([t]));
  iw.getRow(1).font = { bold: true, size: 13 };
  return wb.xlsx.writeBuffer();
}
const csvRows = (rows) => {
  const q = (v) => { const s = String(v == null ? '' : v).replace(/\r?\n/g, ' ').trim(); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\uFEFF' + [HEADERS, ...rows].map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
};

function csv(data) {
  const q = (v) => { const s = String(v == null ? '' : v).replace(/\r?\n/g, ' ').trim(); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + [HEADERS, ...data.flat].map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
}

module.exports = { normTag, build, merge, readOld, xlsx, csv, uploadRows, uploadXlsx, csvRows, producerOf, categoryOf, siteOf, HEADERS, assetInSnipe, serverInSnipe, SNIPE_COUNTRIES };
