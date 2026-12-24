/* Finance control: from SAP postings to "what did we pay for". Shared by the browser (Budget page) and the tests;
   no dependencies. Input = the rows of /api/budget → finance for ONE country + year.
   A posting's text is free text typed by accounting ("Internet leaseline/Phi internet NTT Tech HD2 01.26"), so the
   item (service / purchase) is recognised by RULES; anything unknown falls back to the text without its month. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FinanceItems = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const plain = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
  // [pattern on the text without accents, item, supplier]. First match wins.
  const RULES = [
    [/^adjust (.+?)(?: \d\d\.\d\d)?$/, (m) => `Finance reclass – ${m[1]}`, 'Finance'],
    [/ntt tech hd2|internet for factory.*trich phi/, 'Internet leased line – factory (HD2)', 'NTT'],
    [/ntt tech hd1|accrue internet for office/, 'Internet leased line – office (HD1)', 'NTT'],
    [/vntt pl ?(\d+)/, (m) => `Internet – factory (contract PL${m[1]})`, 'VNTT'],
    [/dich vu bao tri|\bhpt\b/, 'IT maintenance service', 'HPT'],
    [/cisco service|cisco.*(renew|maint)/, 'Cisco service / support', 'Cisco'],
    [/cooling server|phong lanh/, 'Server room cooling – HCM office', ''],
    [/data packet|goi du lieu/, 'Mobile data (4G SIM) for IT', ''],
    [/printing service|accrue printing/, 'Printer rental & printing service', 'Fujifilm'],
    [/printing exp|\bcp in an\b/, 'Printing expense (second supplier)', ''],
    [/drum|\bink\b|toner|cp vpp/, 'Toner, drum & IT supplies', ''],
    [/tai nghe|headset/, 'Headsets', ''], [/\bchuot\b|mouse/, 'Computer mice', ''],
    [/claude|chatgpt|openai/, 'AI tools (Claude)', ''], [/google drive/, 'Google Drive', 'Google'],
    [/thay pin|battery/, 'Battery replacement', ''],
    [/\bgrab\b/, 'Grab rides', 'Grab'], [/hotel|ksan|vntrip/, 'Hotel', ''], [/perdiem|per diem/, 'Per diem', ''],
  ];
  function itemOf(p) {
    const t = plain(p.text);
    for (const [re, name, vendor] of RULES) { const m = t.match(re); if (m) return { name: typeof name === 'function' ? name(m) : name, vendor }; }
    const s = String(p.text || '').replace(/^[_\s]+/, '').replace(/\b(\d\d[-.])*\d\d\.\d\d\b/g, '').split('/').map(x => x.trim()).filter(Boolean)[0];
    return { name: s || p.gl_desc || p.expense_type || '(no text)', vendor: '' };
  }

  // Month the cost is for: the last "MM.YY" in the text. range = "01-07.26" (one posting for several months).
  function serviceMonth(p) {
    for (const s of [p.text, p.header_text]) {
      const all = [...String(s || '').matchAll(/(?<!\d)(\d\d)\.(\d\d)(?![\d.])/g)].filter(m => +m[1] >= 1 && +m[1] <= 12);
      if (!all.length) continue;
      const m = all[all.length - 1], r = String(s).match(/(?<![\d.])(\d\d)-(\d\d)\.(\d\d)(?![\d.])/);
      return { label: `${m[1]}.${m[2]}`, idx: (2000 + +m[2]) * 12 + +m[1] - 1, range: r ? r[0] : '' };
    }
    return null;
  }

  // The item name as accounting typed it (column "Name" of sheet SAP data), without its month, so all months share one name.
  const nameOf = (p) => String(p.text || '').replace(/(?<!\d)(\d\d[-.])*\d\d\.\d\d(?!\d)/g, '').replace(/^[_\s]+/, '').replace(/\s*\/\s*/g, ' / ').replace(/\s+/g, ' ').replace(/[\s\-/]+$/, '').trim() || p.gl_desc || '(no name)';
  // The names of a group of postings, most telling first: invoices before accruals, then by number of postings.
  function names(posts) {
    const m = new Map();
    for (const p of posts) { const k = plain(p.name); if (!m.has(k)) m.set(k, { t: p.name, n: 0 }); m.get(k).n += p.type === 'Invoice' || p.type === 'Allocation' ? 1000 : 1; }
    return [...m.values()].sort((x, y) => y.n - x.n).map(x => x.t);
  }

  // What kind of booking: a supplier's invoice, an estimate (accrual) or a correction.
  function typeOf(p) {
    const r = plain(p.reference) + ' ' + plain(p.header_text);
    if (/^kr|^re$/i.test(p.doc_type || '')) return p.amount < 0 ? 'Invoice cancelled' : 'Invoice';
    if (/\brev|\bacc/.test(r)) return p.amount < 0 || /\brev/.test(r) ? 'Accrual reversed' : 'Accrual';
    if (/\badj/.test(r) || /^adjust/.test(plain(p.text))) return 'Adjustment';
    if (/allo/.test(r)) return 'Allocation';
    return 'Journal';
  }

  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const isActual = (f) => f.kind === 'Actual' || f.kind === 'Adj';
  const lineKey = (f) => [f.cc, f.expense_type || f.cost_type].join('|');

  // Postings with item / type / service month + the budget lines (cost center + type of expense) they belong to.
  function build(fin, val) {
    val = val || ((f) => f.amount);
    const lines = new Map();
    const line = (f) => {
      const k = lineKey(f);
      if (!lines.has(k)) lines.set(k, { key: k, name: f.expense_type || f.cost_type || '(none)', cost_type: f.cost_type, cost_group: f.cost_group, cc: f.cc, cc_name: '',
        pl: f.pl_criteria, B: Array(12).fill(0), A: Array(12).fill(0), forecast: null, explain: '', postings: [] });
      const l = lines.get(k); if (!l.cc_name && f.cc_name) l.cc_name = f.cc_name; return l;
    };
    const posts = [], notes = [], cells = new Map(), glName = {}, fcs = [];
    // The smallest unit with a budget: budget line x S4 GL. Both views (by S4 GL, by budget line) add these up.
    const cell = (l, f) => {
      const gl = f.s4_gl || '(none)', k = l.key + '|' + gl;
      if (!cells.has(k)) cells.set(k, { lkey: l.key, line: l.name, gl, local: f.local_gl || '', cost_type: l.cost_type, cc: l.cc, pl: l.pl, B: Array(12).fill(0), a: 0, forecast: null, explain: '', hint: '' });
      return cells.get(k);
    };
    for (const f of fin) {
      if (f.kind === 'Note') { notes.push(f); continue; }
      const l = line(f);
      if (f.kind === 'Budget') { const c = cell(l, f); l.B[f.period - 1] += val(f); c.B[f.period - 1] += val(f); if (f.text) l.explain = c.explain = f.text; continue; }
      if (f.kind === 'Forecast') { l.forecast = (l.forecast || 0) + val(f); fcs.push([l, f]); continue; }
      const it = itemOf(f), sm = serviceMonth(f);
      const p = Object.assign({}, f, { v: val(f), name: nameOf(f), item: it.name, vendor: it.vendor, type: typeOf(f), svc: sm, line: l.name, lkey: l.key });
      l.A[f.period - 1] += p.v; l.postings.push(p); posts.push(p); cell(l, f).a += p.v; if (f.s4_gl && f.gl_desc) glName[f.s4_gl] = f.gl_desc;
    }
    // One name per cost center (budget rows have no name).
    const cc = {}; for (const l of lines.values()) if (l.cc_name) cc[l.cc] = l.cc_name;
    for (const l of lines.values()) l.cc_name = l.cc_name || cc[l.cc] || '';
    // The forecast has no GL in the file: it goes to the GL the line is really booked on (else the GL of its budget).
    const of = (l) => [...cells.values()].filter(c => c.lkey === l.key), sumB = (c) => c.B.reduce((x, y) => x + y, 0);
    for (const [l, f] of fcs) { const c = of(l).sort((x, y) => y.a - x.a || sumB(y) - sumB(x))[0] || cell(l, f); c.forecast = (c.forecast || 0) + val(f); }
    // Finance corrects the S4 GL during the year (the old postings are moved, the budget in the file is not). The same budget
    // line then has its budget on the old GL and its spending on the new one: show the budget on the new GL.
    const split = [];
    for (const l of lines.values()) {
      const cs = of(l), bg = cs.filter(c => sumB(c) > 0 && c.a <= 1), to = cs.filter(c => c.a > 1 && !sumB(c)).sort((x, y) => y.a - x.a)[0];
      if (!bg.length || !to) continue;
      const olds = bg.map(c => c.gl), mv = l.postings.find(p => olds.includes(p.s4_gl) && p.v < 0 && typeOf(p) === 'Adjustment'), month = mv ? mv.period : 0;
      for (const c of bg) { c.B.forEach((v, i) => { to.B[i] += v; }); to.explain = to.explain || c.explain; c.B = Array(12).fill(0); c.explain = ''; }
      const when = month ? ` in ${MON[month - 1]}` : '';
      bg.forEach(c => { c.hint = `${l.name}: corrected by Finance to S4 GL ${to.gl}${when}`; });
      to.hint = `S4 GL corrected by Finance${when} (before: ${olds.join(', ')}); the budget is shown here`;
      split.push({ line: l.name, from: olds, to: to.gl, month, ids: l.postings.filter(p => olds.includes(p.s4_gl) || p.s4_gl === to.gl).map(p => p.id) });
    }
    for (const c of cells.values()) { c.cc_name = cc[c.cc] || ''; c.gl_name = glName[c.gl] || c.cost_type; }
    const b = { cells: [...cells.values()], split, lines: [...lines.values()], posts, notes, months: Math.max(0, ...posts.map(p => p.period)) };
    b.families = families(b);
    return b;
  }

  // Points worth a question to Finance. Each: { code, title, text, ids (the postings behind it) }. fmt = amount → text.
  function checks(b, fmt) {
    const out = [], group = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); if (k == null) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
    const total = (l) => l.reduce((t, p) => t + p.v, 0), near = (a, x) => Math.abs(a - x) <= Math.max(1e-6, Math.abs(x) * 0.02);
    // 1) Two different invoices with the same text (so the same month) and the same amount. Not: cancelled ones, travel (taxi rides).
    const cancelled = new Set(b.posts.filter(p => p.type === 'Invoice cancelled').map(p => p.reference));
    for (const l of group(b.posts.filter(p => p.type === 'Invoice' && p.svc && p.reference && !cancelled.has(p.reference) && !/travel/i.test(p.cost_group || p.cost_type)), p => plain(p.text) + '|' + p.amount).values()) {
      const refs = [...new Set(l.map(p => p.reference))];
      if (refs.length > 1) out.push({ code: 'dup', title: 'Possible double invoice', text: `${l[0].item} for ${l[0].svc.label}: ${refs.length} invoices with the same text and amount (${fmt(l[0].v)} each): ${refs.join(' and ')}.`, ids: l.map(p => p.id) });
    }
    // 2) A monthly service where one month is charged twice and the month next to it is missing.
    for (const [item, l] of group(b.posts.filter(p => p.svc && !p.svc.range), p => (p.vendor || '') + '|' + p.item)) {
      const by = [...group(l, p => p.svc.idx).entries()].map(([i, x]) => [i, total(x), x[0].svc.label]).filter(x => Math.abs(x[1]) > 1e-6);
      if (by.length < 5) continue;
      const med = by.map(x => x[1]).sort((x, y) => x - y)[Math.floor(by.length / 2)], have = new Set(by.map(x => x[0]));
      if (by.filter(x => near(x[1], med)).length < by.length - 2) continue;       // not a fixed monthly fee
      for (const [i, v, label] of by) if (near(v, med * 2) && !have.has(i + 1)) {
        out.push({ code: 'month', title: 'Month charged twice', text: `${item.split('|').filter(Boolean).join(' · ')}: the text says ${label} on two charges, and no charge says ${String((i + 1) % 12 + 1).padStart(2, '0')}.${String(Math.floor((i + 1) / 12)).slice(2)}. Probably a typing mistake.`, ids: l.map(p => p.id) });
      }
    }
    // 3) Estimates (accruals) that were not taken back yet: they are, once the invoice is booked.
    const open = [...group(b.posts.filter(p => /^Accrual/.test(p.type) && p.svc), p => p.item + '|' + p.svc.label).values()].filter(l => total(l) > 1 && !l.some(p => p.v < 0));
    if (open.length) out.push({ code: 'accrual', title: 'Estimates not yet replaced by an invoice', amount: open.reduce((t, l) => t + total(l), 0),
      text: open.sort((x, y) => total(y) - total(x)).map(l => `${[l[0].vendor, l[0].item].filter(Boolean).join(' · ')} ${l[0].svc.range || l[0].svc.label}: ${fmt(total(l))}`).join('; ') + '.', ids: open.flat().map(p => p.id) });
    // 4) Another team's cost on IT's budget.
    for (const p of b.posts) { const m = plain(p.text).match(/\bfor (mkt|marketing|hr|sales|finance|logistics|legal)\b/); if (m) out.push({ code: 'team', title: 'Cost of another team', text: `“${p.text}” (${fmt(p.v)}) is for ${m[1].toUpperCase()} but is on IT's cost center.`, ids: [p.id] }); }
    // 5) The forecast for the year is lower than what is already booked.
    for (const l of b.lines) { const a = l.A.reduce((x, y) => x + y, 0); if (l.forecast != null && l.forecast < a - 1) out.push({ code: 'fcst', title: 'Forecast lower than actual', text: `${l.name}: Finance expects ${fmt(l.forecast)} for the full year, but ${fmt(a)} is already booked.`, ids: l.postings.map(p => p.id) }); }
    return out;
  }

  // Amounts Finance moved between cost types: one document, several types, sum 0.
  function moves(b) {
    const docs = new Map(), out = new Map();
    for (const p of b.posts) if (p.type === 'Adjustment') { const k = p.doc_no + '|' + p.period; if (!docs.has(k)) docs.set(k, []); docs.get(k).push(p); }
    for (const l of docs.values()) {
      const t = new Map(); for (const p of l) t.set(p.lkey, (t.get(p.lkey) || 0) + p.v);
      const nz = [...t].filter(([, v]) => Math.abs(v) > 1);
      if (nz.length < 2 || Math.abs(nz.reduce((s, [, v]) => s + v, 0)) > 5) continue;
      const fk = nz.filter(x => x[1] < 0).map(x => x[0]), nm = (k) => (b.lines.find(q => q.key === k) || {}).name || k, from = fk.map(nm).join(' + ');
      for (const [tk, v] of nz) if (v > 0) { const to = nm(tk); const k = l[0].period + '|' + from + '|' + to; out.set(k, { period: l[0].period, from, to, fk, tk, v: ((out.get(k) || {}).v || 0) + v, ids: ((out.get(k) || {}).ids || []).concat(l.map(p => p.id)) }); }
    }
    return [...out.values()].sort((x, y) => y.v - x.v);
  }

  // Budget lines that Finance's corrections tie together: one has the budget, the others took over its costs.
  // Only together can they be compared with that budget. → [{ budget: line, lines: [line …], period }]
  function families(b) {
    const mv = moves(b), out = [], total = (a) => a.reduce((x, y) => x + y, 0);
    for (const l of b.lines.filter(q => total(q.B) > 0)) {
      const keys = new Set([l.key]); let first = 0;
      for (let grew = true; grew;) { grew = false; for (const m of mv) if (m.fk.some(k => keys.has(k)) && !keys.has(m.tk) && !total(b.lines.find(q => q.key === m.tk).B)) { keys.add(m.tk); first = first ? Math.min(first, m.period) : m.period; grew = true; } }
      if (keys.size > 1) out.push({ budget: l, lines: b.lines.filter(q => keys.has(q.key)), period: first });
    }
    for (const f of out) for (const c of b.cells) if (c.lkey !== f.budget.key && f.lines.some(q => q.key === c.lkey) && !c.hint) c.hint = `S4 GL corrected by Finance from ${MON[f.period - 1]}; its budget is still under ${f.budget.name}`;
    return out;
  }

  return { families, plain, nameOf, names, itemOf, serviceMonth, typeOf, isActual, lineKey, build, checks, moves };
}));
