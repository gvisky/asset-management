/* Budget page → "Finance control": what IT paid for, from the Finance team's SAP postings.
   Tabs: Items (budget line → item → postings) · All postings · Compare with the Turkey report (financeReconcile in budget.js).
   Uses budget.js (st, DATA, esc, USD, LOC, MON, usedBar …) and finance-items.js (what an item is, the checks). */
const FX = window.FinanceItems;
let finQ = '', finOpenRows = new Set(), finB = {};

function renderFinance() {
  const el = document.getElementById('fin-body'); if (!el) return;
  const rows = (DATA.finance || []).filter(f => f.year === st.year && (!st.country || f.country === st.country));
  seg('seg-fincur', null, st.finCur, v => { st.finCur = v; renderAll(); });
  finB = {};
  if (!rows.length) {
    el.innerHTML = `<p class="hint" style="margin:0">No Finance control loaded for ${st.country ? esc(st.country) + ' ' : ''}${st.year}. Upload the Finance team's <b>IT_Opex_Control_Table_&lt;Mon&gt;&lt;YY&gt;.xlsb</b> below (the newest month is enough: it contains every month so far).</p>`;
    return;
  }
  const loc = st.finCur === 'loc';
  el.innerHTML = C.COUNTRIES.filter(c => rows.some(f => f.country === c)).map(c => {
    const fin = rows.filter(f => f.country === c), cur = (fin.find(f => f.currency) || {}).currency || 'VND';
    const b = finB[c] = Object.assign(FX.build(fin, f => (loc ? f.amount : f.usd)), { country: c, fin, cur });
    b.fmt = (n) => (loc ? LOC(n, cur) : USD(n));
    b.short = (n) => { if (!loc) return USDk(n); const a = Math.abs(n); return (n < 0 ? '−' : '') + (a >= 1e9 ? (a / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (a / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M' : a >= 1e3 ? Math.round(a / 1e3) + 'K' : Math.round(a)); };
    return finCountry(b);
  }).join('');
  wireFinance(el);
}

const fSum = (a, x, y) => a.slice(x, y + 1).reduce((t, v) => t + v, 0);
const finRange = (b) => (st.finMonth !== '' && +st.finMonth < b.months ? [+st.finMonth, +st.finMonth] : [0, b.months - 1]);
const finLineOk = (l) => (!st.finCc || l.cc === st.finCc) && (!st.finLine || l.key === st.finLine);
const finNarrow = () => !!(finQ.trim() || st.finType);        // filters below the budget line: a budget next to them would mislead
function finPosts(b) {
  const words = FX.plain(finQ).split(/\s+/).filter(Boolean), [x, y] = finRange(b);
  return b.posts.filter(p => p.period - 1 >= x && p.period - 1 <= y && (!st.finCc || p.cc === st.finCc) && (!st.finLine || p.lkey === st.finLine) && (!st.finType || p.type === st.finType))
    .filter(p => { if (!words.length) return true; const t = FX.plain([p.item, p.vendor, p.text, p.header_text, p.reference, p.doc_no, p.line, p.cc, p.cc_name, p.io, p.io_name, p.posting_date].join(' ')); return words.every(w => t.includes(w)); });
}

function finCountry(b) {
  const src = (DATA.meta.finSources || []).find(x => x.country === b.country && x.year === st.year) || {};
  const act = b.fin.filter(FX.isActual), vnd = act.reduce((t, f) => t + (f.usd ? f.amount : 0), 0), usd = act.reduce((t, f) => t + f.usd, 0), rate = usd ? Math.round(vnd / usd) : 0;
  const old = !b.fin.some(f => f.reference);
  const opt = (list, cur, all) => `<option value="">${all}</option>` + list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const ccs = [...new Map(b.lines.map(l => [l.cc, `${l.cc_name || l.cc}`])).entries()], types = [...new Set(b.posts.map(p => p.type))].sort();
  return `<div class="fin-c" data-c="${esc(b.country)}" style="margin-bottom:22px">
    <div class="src-strip" style="margin:0 0 10px"><span class="src-pill finance">${COUNTRY_FLAG[b.country]} <b>${b.country} ${st.year}</b> · actual Jan–${MON[b.months - 1]} · ${b.posts.length} postings${rate ? ` · rate ${rate.toLocaleString('en-US')} ${esc(b.cur)}/USD (budget and forecast in USD use this rate)` : ''} · ${esc(src.source_file || '')}</span></div>
    ${old ? '<p class="hint" style="margin:0 0 10px;color:#92400e">⚠ This file was loaded before invoice numbers, forecast, explanations and Finance comments were read. Upload the same file again below to see them.</p>' : ''}
    <div class="fin-bar">
      <input type="search" class="form-control" id="fin-q" data-f="q" placeholder="Search item, supplier, invoice, text…" aria-label="Search postings" value="${esc(finQ)}">
      <select class="form-control" data-f="finMonth" aria-label="Month">${opt(MON.slice(0, b.months).map((m, i) => [i, `${m} ${st.year}`]), st.finMonth, `Jan–${MON[b.months - 1]} (year to date)`)}</select>
      <select class="form-control" data-f="finCc" aria-label="Cost center">${opt(ccs, st.finCc, 'All cost centers')}</select>
      <select class="form-control" data-f="finLine" aria-label="Budget line">${opt(b.lines.map(l => [l.key, `${l.name} · ${l.cc_name.replace(/^HV - /, '')}`]), st.finLine, 'All budget lines')}</select>
      <select class="form-control" data-f="finType" aria-label="Type of posting">${opt(types.map(t => [t, t]), st.finType, 'All types of posting')}</select>
      <button class="btn btn-ghost btn-sm" data-act="clear">Clear</button>
      <span style="flex:1"></span><button class="btn btn-ghost btn-sm" data-act="xlsx">⬇ Excel (what is shown)</button>
    </div>
    <div class="fin-dyn"></div></div>`;
}

// Everything below the filter bar (the search box keeps the focus while typing).
function finDyn(b, host) {
  const [x, y] = finRange(b), posts = finPosts(b), lines = b.lines.filter(finLineOk), narrow = finNarrow(), fmt = b.fmt;
  const per = x === y ? `${MON[x]} ${st.year}` : `Jan–${MON[y]} ${st.year}`;
  const A = Array(12).fill(0); finPosts2(b).forEach(p => { A[p.period - 1] += p.v; });
  const B = Array(12).fill(0); if (!narrow) lines.forEach(l => l.B.forEach((v, i) => { B[i] += v; }));
  const a = posts.reduce((t, p) => t + p.v, 0), bd = fSum(B, x, y), fy = fSum(B, 0, 11);
  const fcs = lines.filter(l => l.forecast != null), fc = fcs.reduce((t, l) => t + l.forecast, 0);
  const checks = FX.checks(b, b.short), accr = checks.find(c => c.code === 'accrual');
  const card = (c, l, v, s) => `<div class="bk" style="--c:${c}"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
  const nInv = new Set(posts.filter(p => p.type === 'Invoice').map(p => p.doc_no)).size;
  const cards = `<div class="bk-grid">
    ${card('#f59e0b', `Actual · ${per}`, b.short(a), narrow ? '<span>only what the filters show</span>' : bd ? `<span><b>${pct(a, bd)}%</b> of budget ${b.short(bd)}</span>` : '<span>no budget</span>')}
    ${card('#3b82f6', `Budget · full year ${st.year}`, narrow ? '–' : b.short(fy), narrow ? '<span>clear search and type to see it</span>' : `<span><b>${pct(a, fy)}%</b> used</span><span>${b.short(fy - a)} left</span>`)}
    ${card('#8b5cf6', 'Finance forecast · full year', narrow || !fcs.length ? '–' : b.short(fc), narrow ? '' : fcs.length ? `<span><b>${pct(fc, fy)}%</b> of budget</span><span>${b.short(Math.abs(fc - fy))} ${fc > fy ? 'over' : 'under'}</span>` : '<span>not in the loaded file</span>')}
    ${card('#0d9488', 'Items · invoices', `${new Set(posts.map(p => p.vendor + '|' + p.item)).size} · ${nInv}`, `<span>${posts.length} postings</span>`)}
    ${card('#dc2626', 'Estimates without invoice', accr ? b.short(accr.amount) : '0', '<span>whole country, year to date</span>')}</div>`;
  const items = finItems(posts);
  const charts = `<div class="twocol"><div class="fin-box"><h4>Actual by month vs budget <span class="hint">(${st.finCur === 'loc' ? esc(b.cur) : 'USD'})</span></h4>${finMonthChart(b, A, B, x, y)}</div>
    <div class="fin-box"><h4>Biggest items · ${per}</h4>${finItemBars(b, items, a)}</div></div>`;
  // Highlights and questions: of the whole country and year, not of the filters.
  const good = finHighlights(b);
  const boxes = `<div class="twocol" style="margin-top:12px"><div class="fin-box"><h4>What stands out <span class="hint">(year to date, all lines)</span></h4><ul class="fin-pts">${good.map(t => `<li>${t}</li>`).join('')}</ul></div>
    <div class="fin-box"><h4>To check with Finance <span class="hint">(found automatically, please confirm)</span></h4>${checks.length ? `<ul class="fin-pts">${checks.map((c, i) => `<li><b>${esc(c.title)}:</b> ${esc(c.text)}${c.q ? ` <button class="btn btn-ghost btn-sm" data-check="${i}" style="padding:0 6px">show</button>` : ''}</li>`).join('')}</ul>` : '<p class="hint">Nothing found.</p>'}</div></div>`;
  const tabs = `<div class="fin-bar"><div class="seg" role="tablist">${[['items', 'Items'], ['posts', `All postings (${posts.length})`], ['tr', 'Compare with Turkey report']].map(([v, t]) => `<button role="tab" aria-selected="${st.finTab === v}" class="${st.finTab === v ? 'on' : ''}" data-tab="${v}">${t}</button>`).join('')}</div>
    ${st.finTab === 'items' ? `<span class="hint">Group:</span><div class="seg">${[['line', 'By budget line'], ['item', 'By item']].map(([v, t]) => `<button class="${st.finBy === v ? 'on' : ''}" data-by="${v}">${t}</button>`).join('')}</div><button class="btn btn-ghost btn-sm" data-act="all">Open / close all</button><span class="hint">Click a row to see what is behind it</span>` : ''}</div>`;
  const body = st.finTab === 'tr' ? financeReconcile(b.country, b.fin) : st.finTab === 'posts' ? `<div class="bdg-scroll fin-all" style="max-height:640px;overflow:auto">${finPostTable(b, posts, true)}</div>` : finTree(b, posts, lines, x, y, narrow);
  host.innerHTML = cards + charts + boxes + tabs + body + '<p class="hint" style="margin:10px 0 0">Dashboard owner: Vietnam Ecom Team - Hayat · Items are recognised from the posting text; the text itself is always in the postings.</p>';
}
const finPosts2 = (b) => { const m = st.finMonth; st.finMonth = ''; try { return finPosts(b); } finally { st.finMonth = m; } };      // all months, for the chart

function finItems(posts) {
  const m = new Map();
  for (const p of posts) { const k = p.vendor + '|' + p.item; if (!m.has(k)) m.set(k, { key: k, item: p.item, vendor: p.vendor, M: Array(12).fill(0), v: 0, posts: [] }); const i = m.get(k); i.M[p.period - 1] += p.v; i.v += p.v; i.posts.push(p); }
  return [...m.values()].sort((p, q) => q.v - p.v);
}

// ── charts ───────────────────────────────────────────────────────────────────
function finMonthChart(b, A, B, x, y) {
  const n = b.months, W = 620, H = 220, L = 8, T = 22, BT = 24, max = Math.max(1, ...A, ...B), min = Math.min(0, ...A), h = H - T - BT, Y = (v) => T + h - (v - min) / (max - min) * h, gw = (W - 2 * L) / n, bw = Math.min(34, gw * 0.62);
  let g = `<line x1="${L}" x2="${W - L}" y1="${Y(0)}" y2="${Y(0)}" stroke="#cbd5e1"/>`;
  for (let i = 0; i < n; i++) {
    const cx = L + gw * i + gw / 2, v = A[i], top = Math.min(Y(v), Y(0)), dim = i < x || i > y;
    g += `<g><title>${MON[i]}: actual ${b.fmt(v)}${B[i] ? ` · budget ${b.fmt(B[i])} · ${pct(v, B[i])}%` : ''}</title><rect x="${cx - gw / 2}" y="0" width="${gw}" height="${H}" fill="transparent"/>`
      + `<rect x="${cx - bw / 2}" y="${top}" width="${bw}" height="${Math.max(1, Math.abs(Y(v) - Y(0)))}" rx="3" fill="#f59e0b" opacity="${dim ? 0.35 : 1}"/>`
      + (B[i] ? `<line x1="${cx - bw / 2 - 4}" x2="${cx + bw / 2 + 4}" y1="${Y(B[i])}" y2="${Y(B[i])}" stroke="#1e3a8a" stroke-width="2.5"/>` : '')
      + `<text x="${cx}" y="${Math.min(top, B[i] ? Y(B[i]) : 1e9) - 6}" text-anchor="middle" font-size="12" font-weight="600" fill="#0f172a">${b.short(v)}</text>`
      + `<text x="${cx}" y="${H - 7}" text-anchor="middle" font-size="12" fill="#475569">${MON[i]}</text></g>`;
  }
  return `<div class="bdg-scroll"><svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:480px" role="img" aria-label="Actual by month against budget">${g}</svg></div>
    <div class="hint" style="display:flex;gap:16px"><span><i style="display:inline-block;width:12px;height:12px;border-radius:3px;background:#f59e0b;vertical-align:-2px"></i> Actual</span>${B.some(v => v) ? '<span><i style="display:inline-block;width:16px;height:3px;background:#1e3a8a;vertical-align:3px"></i> Budget</span>' : ''}</div>`;
}
function finItemBars(b, items, total) {
  const list = items.filter(i => i.v > 0).slice(0, 8), rest = items.filter(i => i.v > 0).slice(8), max = Math.max(1, ...list.map(i => i.v));
  if (!list.length) return '<p class="hint">Nothing in this selection.</p>';
  const row = (n, v, t) => `<div style="display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr) 104px;gap:8px;align-items:center;margin:5px 0;font-size:12px" title="${esc(t)}: ${b.fmt(v)}"><span style="overflow-wrap:anywhere">${n}</span><span class="bar" style="margin:0;height:12px"><i style="width:${Math.max(1, v / max * 100)}%;background:#f59e0b"></i></span><b style="font-variant-numeric:tabular-nums;white-space:nowrap">${b.short(v)} · ${pct(v, total)}%</b></div>`;
  const nm = (i) => (i.vendor && i.vendor !== i.item.split(' ')[0] ? i.vendor + ' · ' : '') + i.item;
  return list.map(i => row(esc(nm(i)), i.v, nm(i))).join('') + (rest.length ? row(`<span class="hint">${rest.length} smaller items</span>`, rest.reduce((t, i) => t + i.v, 0), 'Smaller items') : '');
}

function finHighlights(b) {
  const m = b.months, out = [], s = b.short, tot = (f) => b.lines.reduce((t, l) => t + f(l), 0);
  const A = tot(l => fSum(l.A, 0, 11)), Y = tot(l => fSum(l.B, 0, m - 1)), FY = tot(l => fSum(l.B, 0, 11)), F = tot(l => l.forecast || 0), items = finItems(b.posts);
  if (Y) out.push(`Spending is <b>${pct(A, Y)}%</b> of the budget for Jan–${MON[m - 1]} (${s(A)} of ${s(Y)}).${F ? ` Finance expects <b>${s(F)}</b> for the year, ${pct(F, FY)}% of the budget.` : ''}`);
  const top = items.slice(0, 4), short = (i) => i.vendor || i.item;
  const byV = new Map(); items.forEach(i => { if (i.v > 0) byV.set(short(i), (byV.get(short(i)) || 0) + i.v); });
  const v3 = [...byV].sort((p, q) => q[1] - p[1]).slice(0, 3); if (top.length) out.push(`Three suppliers are <b>${pct(v3.reduce((t, v) => t + v[1], 0), A)}%</b> of it: ${v3.map(([n, v]) => `${esc(n)} ${s(v)}`).join(', ')}.`);
  const M = Array.from({ length: m }, (_, i) => tot(l => l.A[i])), hi = M.indexOf(Math.max(...M)), avg = A / m;
  if (M[hi] > avg * 1.4) { const big = finItems(b.posts.filter(p => p.period === hi + 1))[0], n = big && big.posts.find(p => p.svc && p.svc.range); out.push(`Highest month: <b>${MON[hi]}</b>, ${s(M[hi])} (average ${s(avg)}). Mostly ${esc(big.item)}, ${s(big.v)}${n ? `, booked at once for ${esc(n.svc.range)}` : ''}.`); }
  const nob = b.lines.filter(l => !fSum(l.B, 0, 11) && fSum(l.A, 0, 11) > 0).sort((p, q) => fSum(q.A, 0, 11) - fSum(p.A, 0, 11));
  if (nob.length) out.push(`No budget line for: ${nob.map(l => `<b>${esc(l.name)}</b> ${s(fSum(l.A, 0, 11))}`).join(', ')}.`);
  FX.moves(b).slice(0, 3).forEach(x => out.push(`In ${MON[x.period - 1]}, Finance moved ${s(x.v)} from ${esc(x.from)} to ${esc(x.to)}.`));
  b.lines.filter(l => fSum(l.B, 0, m - 1) && fSum(l.A, 0, 11) > fSum(l.B, 0, m - 1) * 1.05).forEach(l => out.push(`Over budget: <b>${esc(l.name)}</b>, ${pct(fSum(l.A, 0, 11), fSum(l.B, 0, m - 1))}%.`));
  const un = b.lines.filter(l => fSum(l.B, 0, m - 1) > Y * 0.01 && fSum(l.A, 0, 11) < fSum(l.B, 0, m - 1) * 0.7).map(l => `${esc(l.name)} (${esc(l.cc_name.replace(/^HV - /, ''))}) ${pct(fSum(l.A, 0, 11), fSum(l.B, 0, m - 1))}%`);
  if (un.length) out.push(`Little used: ${un.join(', ')}.`);
  if (nob.length) out.push(`<b>Recommended:</b> ask Finance for budget lines for ${nob.slice(0, 2).map(l => esc(l.name)).join(' and ')} in ${st.year + 1}${un.length ? ', taken from the lines that are little used' : ''}.`);
  return out;
}

// ── tables ───────────────────────────────────────────────────────────────────
const finPt = (t) => `<span class="fxt ${/^Invoice/.test(t) ? 'fxt-inv' : /^Accrual/.test(t) ? 'fxt-acc' : /^Adj/.test(t) ? 'fxt-adj' : ''}">${esc(t)}</span>`;
function finPostTable(b, posts, full) {
  if (!posts.length) return '<p class="hint">No posting in this selection.</p>';
  return `<table><thead><tr><th>Month</th><th>Posted</th>${full ? '<th>Item</th><th>Budget line</th>' : ''}<th>Type</th><th>Text</th><th>For month</th><th>Invoice / reference</th><th>SAP document</th><th>Cost center</th><th class="num">${esc(b.cur)}</th><th class="num">USD</th></tr></thead><tbody>`
    + posts.slice().sort((p, q) => p.period - q.period || String(p.posting_date).localeCompare(q.posting_date)).map(p => `<tr><td>${MON[p.period - 1]}</td><td style="white-space:nowrap">${esc(p.posting_date)}</td>${full ? `<td>${esc(p.item)}<span class="en">${esc(p.vendor)}</span></td><td>${esc(p.line)}</td>` : ''}<td>${finPt(p.type)}</td>`
      + `<td>${esc(p.text)}${p.header_text ? `<span class="en">${esc(p.header_text)}</span>` : ''}</td><td>${p.svc ? esc(p.svc.range || p.svc.label) : ''}</td><td>${p.doc_type === 'KR' ? esc(p.reference) : `<span class="hint">${esc(p.reference)}</span>`}</td><td>${esc(p.doc_type)} ${esc(p.doc_no)}${p.doc_date ? `<span class="en">${esc(p.doc_date)}</span>` : ''}</td><td>${esc(p.cc)}<span class="en">${esc(p.cc_name)}${p.io ? ` · ${esc(p.io)}` : ''}</span></td><td class="num ${p.amount < 0 ? 'neg' : ''}">${LOC(p.amount, ' ').trim()}</td><td class="num">${USD(p.usd)}</td></tr>`).join('')
    + `<tr><td colspan="${full ? 10 : 8}"><b>Total</b></td><td class="num"><b>${LOC(posts.reduce((t, p) => t + p.amount, 0), ' ').trim()}</b></td><td class="num"><b>${USD(posts.reduce((t, p) => t + p.usd, 0))}</b></td></tr></tbody></table>`;
}

function finTree(b, posts, lines, x, y, narrow) {
  const cols = []; for (let i = x; i <= y; i++) cols.push(i);
  const dash = '<span class="text-muted">–</span>', c = (v) => (Math.abs(v) > 0.5 ? b.short(v) : dash), one = x === y;
  const td = (M, B) => cols.map(i => `<td class="num" title="${MON[i]}: ${b.fmt(M[i])}${B ? ` · budget ${b.fmt(B[i])}` : ''}">${c(M[i])}</td>`).join('');
  const span = cols.length + 7, total = posts.reduce((t, p) => t + p.v, 0);
  const open = (k) => finOpenRows.has(b.country + '|' + k), car = (k) => `<span class="car" aria-hidden="true">${open(k) ? '▾' : '▸'}</span>`;
  const btn = (k, label) => `<button class="tg" aria-expanded="${open(k)}">${car(k)} ${label}</button>`;
  const itemRow = (i, pre) => { const k = pre + i.key;
    return `<tr class="fi" data-k="${esc(k)}"><td>${btn(k, esc(i.item))}<span class="en">${esc([i.vendor, `${i.posts.length} posting${i.posts.length === 1 ? '' : 's'}`].filter(Boolean).join(' · '))}</span></td>${td(i.M)}<td class="num"><b title="${b.fmt(i.v)}">${c(i.v)}</b></td><td class="num">${total ? pct(i.v, total) + '%' : ''}</td><td></td><td></td><td></td><td></td></tr>`
      + (open(k) ? `<tr class="fxrow"><td colspan="${span}"><div class="fxin">${finPostTable(b, i.posts, false)}</div></td></tr>` : ''); };
  const nb = narrow || st.finBy === 'item';
  let rows = '';
  if (st.finBy === 'item') rows = finItems(posts).map(i => itemRow(i, 'i|')).join('');
  else for (const l of lines.map(l => ({ l, p: posts.filter(p => p.lkey === l.key) })).sort((p, q) => fSum(q.l.A, 0, 11) + fSum(q.l.B, 0, 11) - fSum(p.l.A, 0, 11) - fSum(p.l.B, 0, 11))) {
    if (narrow && !l.p.length) continue;
    const L = l.l, M = Array(12).fill(0); l.p.forEach(p => { M[p.period - 1] += p.v; }); const v = fSum(M, 0, 11), bd = fSum(L.B, x, y), k = 'l|' + L.key;
    const note = b.notes.filter(n => n.cost_type === L.cost_type).map(n => n.text).join(' · ');
    rows += `<tr class="fl" data-k="${esc(k)}"><td>${btn(k, esc(L.name))}<span class="en">${esc(L.cc_name || L.cc)} · ${esc(L.pl)}</span>${L.explain ? `<span class="en">📝 Budget for: ${esc(L.explain)}</span>` : ''}${note ? `<span class="en">💬 Finance: ${esc(note)}</span>` : ''}</td>${td(M, L.B)}<td class="num" title="${b.fmt(v)}">${c(v)}</td><td class="num">${total ? pct(v, total) + '%' : ''}</td>`
      + (nb ? '<td></td><td></td><td></td><td></td>' : `<td class="num" title="${b.fmt(bd)}">${c(bd)}</td><td>${usedBar({ B: bd, AF: v })}</td><td class="num" title="${b.fmt(fSum(L.B, 0, 11))}">${c(fSum(L.B, 0, 11))}</td><td class="num" title="${b.fmt(L.forecast || 0)}">${L.forecast == null ? dash : c(L.forecast)}</td>`) + '</tr>';
    if (open(k)) rows += finItems(l.p).map(i => itemRow(i, L.key + '|')).join('') || `<tr><td colspan="${span}" class="hint">Nothing booked on this line.</td></tr>`;
  }
  const M = Array(12).fill(0); posts.forEach(p => { M[p.period - 1] += p.v; });
  const tb = lines.reduce((t, l) => t + fSum(l.B, x, y), 0), ty = lines.reduce((t, l) => t + fSum(l.B, 0, 11), 0), tf = lines.reduce((t, l) => t + (l.forecast || 0), 0);
  const groupNotes = b.notes.filter(n => !b.lines.some(l => l.cost_type === n.cost_type));
  return `<div class="fin-tree"><table class="mgrid"><thead><tr><th>${st.finBy === 'item' ? 'Item' : 'Budget line → item → postings'}</th>${cols.map(i => `<th class="num">${MON[i]}</th>`).join('')}<th class="num">Actual ${one ? MON[x] : 'YTD'}</th><th class="num">Share</th><th class="num">Budget ${one ? MON[x] : 'YTD'}</th><th>Used</th><th class="num">Year budget</th><th class="num">Year forecast</th></tr></thead><tbody>${rows || `<tr><td colspan="${span}" class="hint">Nothing in this selection.</td></tr>`}`
    + `<tr class="tot"><td>Total</td>${td(M)}<td class="num" title="${b.fmt(total)}">${c(total)}</td><td></td>${narrow ? '<td></td><td></td><td></td><td></td>' : `<td class="num" title="${b.fmt(tb)}">${c(tb)}</td><td>${usedBar({ B: tb, AF: total })}</td><td class="num" title="${b.fmt(ty)}">${c(ty)}</td><td class="num" title="${b.fmt(tf)}">${c(tf)}</td>`}</tr></tbody></table></div>`
    + (groupNotes.length ? `<p class="hint" style="margin:8px 0 0">💬 Finance comments on cost groups: ${groupNotes.map(n => `<b>${esc(n.cost_type.replace(/^\d+_/, '').replace(/ Total$/, '').toLowerCase())}</b>: ${esc(n.text)}`).join(' | ')}</p>` : '');
}

// ── events ───────────────────────────────────────────────────────────────────
function wireFinance(root) {
  const redraw = (host) => { const b = finB[host.dataset.c]; finDyn(b, host.querySelector('.fin-dyn')); };
  root.querySelectorAll('.fin-c').forEach(host => {
    const b = finB[host.dataset.c]; let t = null;
    // A filter left over from another year or country that does not exist here would show an empty page.
    if (Object.keys(finB).length === 1) {
      if (st.finLine && !b.lines.some(l => l.key === st.finLine)) st.finLine = '';
      if (st.finCc && !b.lines.some(l => l.cc === st.finCc)) st.finCc = '';
      if (st.finType && !b.posts.some(p => p.type === st.finType)) st.finType = '';
      if (st.finMonth !== '' && +st.finMonth >= b.months) st.finMonth = '';
    }
    redraw(host);
    host.querySelectorAll('[data-f]').forEach(e => {
      if (e.dataset.f === 'q') e.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { finQ = e.value; redraw(host); }, 150); });
      else e.addEventListener('change', () => { st[e.dataset.f] = e.value; save(); renderFinance(); });
    });
    host.addEventListener('click', (e) => {
      const q = (s) => e.target.closest(s); let x;
      if ((x = q('[data-tab]'))) { st.finTab = x.dataset.tab; save(); redraw(host); }
      else if ((x = q('[data-by]'))) { st.finBy = x.dataset.by; save(); redraw(host); }
      else if ((x = q('[data-check]'))) { const c = FX.checks(b, b.short)[+x.dataset.check]; Object.assign(st, { finMonth: '', finCc: '', finLine: '', finType: '', finTab: 'posts' }); finQ = c.q; save(); renderFinance(); document.querySelector(`.fin-c[data-c="${b.country}"] [role=tablist]`).scrollIntoView({ block: 'center' }); }
      else if ((x = q('[data-act]'))) {
        if (x.dataset.act === 'clear') { finQ = ''; Object.assign(st, { finMonth: '', finCc: '', finLine: '', finType: '' }); save(); renderFinance(); }
        if (x.dataset.act === 'xlsx') finExport(b);
        if (x.dataset.act === 'all') { const ks = b.lines.map(l => `${b.country}|l|${l.key}`), any = [...finOpenRows].some(k => k.startsWith(b.country + '|')); if (any) finOpenRows = new Set([...finOpenRows].filter(k => !k.startsWith(b.country + '|'))); else if (st.finBy === 'line') ks.forEach(k => finOpenRows.add(k)); else finItems(finPosts(b)).forEach(i => finOpenRows.add(`${b.country}|i|${i.key}`)); redraw(host); }
      } else if ((x = q('tr[data-k]')) && !q('.fxin')) {
        const k = b.country + '|' + x.dataset.k, box = host.querySelector('.fin-tree'), top = box.scrollTop, left = box.scrollLeft;
        if (finOpenRows.has(k)) finOpenRows.delete(k); else finOpenRows.add(k);
        redraw(host); const n = host.querySelector('.fin-tree'); n.scrollTop = top; n.scrollLeft = left;
        const again = [...n.querySelectorAll('tr[data-k]')].find(r => r.dataset.k === x.dataset.k); if (again) again.querySelector('button').focus({ preventScroll: true });
      } else if ((x = q('tr.fin-tg'))) { const id = x.dataset.id, o = new Set(st.finOpen || []); if (o.has(id)) o.delete(id); else o.add(id); st.finOpen = [...o]; save(); redraw(host); }
      else if ((x = q('tr.line'))) openDetail(+x.dataset.id);
    });
  });
}

function finExport(b) {
  if (typeof XLSX === 'undefined') { showToast('Excel writer not loaded, refresh the page', 'error'); return; }
  const posts = finPosts(b), [x, y] = finRange(b), wb = XLSX.utils.book_new(), n = (v) => Math.round(v * 100) / 100, cur = st.finCur === 'loc' ? b.cur : 'USD';
  const months = MON.slice(x, y + 1), add = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  add('Items', [['Item', 'Supplier', ...months.map(m => `${m} ${cur}`), `Total ${cur}`, 'Postings'], ...finItems(posts).map(i => [i.item, i.vendor, ...i.M.slice(x, y + 1).map(n), n(i.v), i.posts.length])]);
  if (!finNarrow()) add('Budget lines', [['Budget line', 'Cost center', 'P&L', 'Budget for', `Actual ${cur}`, `Budget same months ${cur}`, `Year budget ${cur}`, `Year forecast ${cur}`], ...b.lines.filter(finLineOk).map(l => [l.name, l.cc_name || l.cc, l.pl, l.explain, n(fSum(l.A, x, y)), n(fSum(l.B, x, y)), n(fSum(l.B, 0, 11)), l.forecast == null ? '' : n(l.forecast)])]);
  add('Postings', [['Month', 'Posted', 'Document date', 'Item', 'Supplier', 'Budget line', 'Type', 'Text', 'Header text', 'For month', 'Reference / invoice', 'Doc type', 'SAP document', 'Cost center', 'Cost center name', 'Internal order', 'GL', 'GL name', b.cur, 'USD'],
    ...posts.map(p => [MON[p.period - 1], p.posting_date, p.doc_date, p.item, p.vendor, p.line, p.type, p.text, p.header_text, p.svc ? p.svc.range || p.svc.label : '', p.reference, p.doc_type, p.doc_no, p.cc, p.cc_name, p.io, p.s4_gl, p.gl_desc, p.amount, p.usd])]);
  XLSX.writeFile(wb, `Finance_control_${b.country}_${st.year}.xlsx`);
}
