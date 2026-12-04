/* SAP mapping — the accounting file (SAP fixed assets, e.g. report S_ALR_87011966) against the IT assets of the app.

   File columns (by header, any order; first sheet with an "Asset S4" header):
     Asset S4 (main code) · Description SAP · Purchase Date · Currency · Cost Center SAP · Quantity
   One S4 code can be on several lines (sub-numbers: a PC + its screen + RAM, a server package split in parts): they are
   one SAP record, the descriptions are joined. Quantity > 1 = one SAP record for several devices (Hand Terminal × 10).

   compare(sap, assets, servers) → { rows, counts }   kinds:
     match    — S4 found on app asset(s); `diffs` lists what differs (count vs quantity, purchase date, cost center,
                SAP description changed since the last import)
     server   — S4 found on a server / network device (Servers & network)
     suggest  — not in the app by S4, but a serial / PC no. in the SAP description matches an app asset → link it
     sapOnly  — in SAP, not in the app
     notInSap — app asset with an S4 code that SAP does not have (disposed in SAP? wrong code?)
     noS4     — app asset with no S4 code (not a fixed asset in SAP, or the code is missing)
   Only the countries of the file are compared on the app side (cost center VN… = Vietnam, TH… = Thailand, MY… = Malaysia). */
const XLSX = require('xlsx');

const str = (v) => (v == null ? '' : String(v)).trim();
const code = (v) => str(v).replace(/\s+/g, '').replace(/\.0+$/, '');
const key = (v) => code(v).toUpperCase();
const COUNTRY = { VN: 'Vietnam', TH: 'Thailand', MY: 'Malaysia' };
const fromImport = (a) => /Imported from Accounting/i.test(str(a.history_usage)) && !str(a.serial_no) && !str(a.user_name);
const countryOfCc = (cc) => COUNTRY[str(cc).slice(0, 2).toUpperCase()] || '';

function toDate(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : ''; }
  const s = str(v);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s);   // SAP prints DD.MM.YYYY
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return s;
}

// → { sheet, lines, records: [{ s4, description, lines: [desc], purchase_date, currency, cost_center, quantity, country }] }
function readFile(buf) {
  const wb = XLSX.read(buf, { type: 'buffer' });
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
    const hi = grid.findIndex(r => r.some(c => /asset\s*s4/i.test(str(c))));
    if (hi < 0) continue;
    const head = grid[hi].map(h => str(h).toLowerCase());
    const col = (re, fallback) => { const i = head.findIndex(h => re.test(h)); return i >= 0 ? i : fallback; };
    const C = { s4: col(/asset\s*s4/, 0), desc: col(/desc/, 1), date: col(/date/, 2), cur: col(/curr/, 3), cc: col(/cost\s*cent/, 4), qty: col(/quant|qty/, 5) };
    const by = new Map(); let lines = 0;
    for (const r of grid.slice(hi + 1)) {
      const s4 = code(r[C.s4]);
      if (!s4 || !/\d/.test(s4)) continue;
      lines++;
      const q = Number(r[C.qty]) || 1, desc = str(r[C.desc]);
      if (!by.has(s4)) by.set(s4, { s4, lines: [], purchase_date: toDate(r[C.date]), currency: str(r[C.cur]), cost_center: str(r[C.cc]), quantity: q });
      const rec = by.get(s4);
      if (desc && !rec.lines.includes(desc)) rec.lines.push(desc);
      rec.quantity = Math.max(rec.quantity, q);   // sub-number lines are parts of one record, not more devices
      if (!rec.purchase_date) rec.purchase_date = toDate(r[C.date]);
      if (!rec.cost_center) rec.cost_center = str(r[C.cc]);
    }
    const records = [...by.values()].map(r => ({ ...r, description: r.lines.join(' · '), country: countryOfCc(r.cost_center) }));
    return { sheet: name, lines, records };
  }
  return null;
}

// Serial-like words of a SAP description ("Laptop Lenovo T14-PF2FB390" → PF2FB390): 6+ letters/digits with a digit.
function tokens(desc) {
  return [...new Set(str(desc).toUpperCase().split(/[^A-Z0-9]+/).filter(t => t.length >= 6 && /\d/.test(t) && /[A-Z]/.test(t) || /^\d{8,}$/.test(t)))];
}

function compare(sap, assets, servers, ignored) {
  const ign = ignored instanceof Map ? ignored : new Map();
  const sapBy = new Map(sap.map(r => [key(r.s4), r]));
  const countries = new Set(sap.map(r => r.country).filter(Boolean));
  if (!countries.size) countries.add('Vietnam');
  const live = assets.filter(a => countries.has(a.country));
  const byS4 = new Map();
  for (const a of assets) { const k = key(a.asset_s4); if (k) { if (!byS4.has(k)) byS4.set(k, []); byS4.get(k).push(a); } }
  const srvBy = new Map();
  for (const v of servers || []) { const k = key(v.asset_code); if (k) { if (!srvBy.has(k)) srvBy.set(k, []); srvBy.get(k).push(v); } }
  // For suggestions: app assets without an S4 SAP knows, by serial / PC no.
  const free = live.filter(a => !key(a.asset_s4) || !sapBy.has(key(a.asset_s4)));
  const bySerial = new Map();
  for (const a of free) for (const v of [a.serial_no, a.computer_no]) { const k = key(v).replace(/[^A-Z0-9]/g, ''); if (k.length >= 6 && !bySerial.has(k)) bySerial.set(k, a); }

  const rows = [], used = new Set();
  const appInfo = (a) => ({ id: a.id, asset_code: a.asset_code, asset_s4: a.asset_s4, type: a.asset_type, model: a.brand_model, serial: a.serial_no,
    pc: a.computer_no, user: a.user_name, status: a.status, country: a.country, location: a.location, purchase_date: a.purchase_date,
    cost_center: a.cost_center, asset_description: a.asset_description, sap_description: a.sap_description || '', fromImport: fromImport(a) });
  for (const r of sap) {
    const k = key(r.s4), list = byS4.get(k) || [];
    const sapInfo = { s4: r.s4, description: r.description, parts: r.lines.length, purchase_date: r.purchase_date, currency: r.currency,
      cost_center: r.cost_center, quantity: r.quantity, country: r.country };
    if (list.length) {
      list.forEach(a => used.add(a.id));
      const diffs = [];
      if (list.length !== r.quantity) diffs.push({ what: 'count', text: `SAP quantity ${r.quantity}, app has ${list.length}` });
      // The first accounting import (2025) added SAP-only records; next to the real asset they are duplicates.
      if (list.length > r.quantity) {
        const auto = list.filter(fromImport), real = list.filter(a => !fromImport(a));
        if (auto.length && real.length) auto.forEach(a => diffs.push({ what: 'dup', id: a.id, keep: real[0].id,
          text: `#${a.id} was made by the first accounting import (no serial / user) — probably a duplicate of #${real[0].id}: merge it into #${real[0].id}` }));
      }
      for (const a of list) {
        const tag = list.length > 1 ? ` (#${a.id})` : '';
        if (r.purchase_date && str(a.purchase_date) !== r.purchase_date) diffs.push({ what: 'date', id: a.id, text: `Purchase date${tag}: app ${str(a.purchase_date) || 'empty'} → SAP ${r.purchase_date}`, app: str(a.purchase_date), sap: r.purchase_date });
        if (r.cost_center && str(a.cost_center) !== r.cost_center) diffs.push({ what: 'cc', id: a.id, text: `Cost center${tag}: app ${str(a.cost_center) || 'empty'} · SAP ${r.cost_center}` });
        if (a.sap_description && a.sap_description !== r.description) diffs.push({ what: 'desc', id: a.id, text: `SAP description changed${tag}: ${a.sap_description} → ${r.description}` });
      }
      rows.push({ kind: 'match', sap: sapInfo, app: list.map(appInfo), diffs });
      continue;
    }
    const srv = srvBy.get(k);
    if (srv) { rows.push({ kind: 'server', sap: sapInfo, servers: srv.map(v => ({ id: v.id, hostname: v.hostname, model: v.brand_model, category: v.category, serial: v.serial_no })), diffs: [] }); continue; }
    // S4 typed in the ECC field?
    const inEcc = live.filter(a => key(a.asset_code) === k);
    let hit = inEcc[0] || null, how = hit ? 'S4 code is in the Asset Code (ECC) field' : '';
    if (!hit) for (const t of tokens(r.description)) { const a = bySerial.get(t); if (a) { hit = a; how = `serial / PC no. ${t} is in the SAP description`; break; } }
    if (hit && !used.has(hit.id)) { used.add(hit.id); rows.push({ kind: 'suggest', sap: sapInfo, app: [appInfo(hit)], how, diffs: [] }); continue; }
    if (ign.has(k)) { const g = ign.get(k); rows.push({ kind: 'ignored', sap: sapInfo, app: [], diffs: [], ignored: { reason: g.reason, at: g.at, by: g.by_user } }); continue; }
    rows.push({ kind: 'sapOnly', sap: sapInfo, app: [], diffs: [] });
  }
  for (const a of live) {
    if (used.has(a.id)) continue;
    if (key(a.asset_s4)) rows.push({ kind: 'notInSap', sap: null, app: [appInfo(a)], diffs: [] });
    else rows.push({ kind: 'noS4', sap: null, app: [appInfo(a)], diffs: [] });
  }
  const counts = { sap: sap.length, ignored: 0, match: 0, matchDiff: 0, server: 0, suggest: 0, sapOnly: 0, notInSap: 0, noS4: 0, appAssets: live.length };
  for (const r of rows) { counts[r.kind]++; if (r.kind === 'match' && r.diffs.length) counts.matchDiff++; }
  return { rows, counts, countries: [...countries] };
}

module.exports = { readFile, compare, tokens, toDate };
