/* Budget page → "Finance control": what IT paid for, from the Finance team's SAP postings.
   Only IT's rows (PIC = IT). Main level: S4 GL; an item is titled by its Name in SAP (column Q of sheet "SAP data").
   Tabs: Items (S4 GL → item → postings → full details) · All postings · Compare with the Turkey report (financeReconcile in budget.js).
   Uses budget.js (st, DATA, esc, USD, LOC, MON, usedBar …) and finance-items.js (what an item is, the checks). */
const FX = window.FinanceItems;
let finQ = '', finOpenRows = new Set(), finB = {}, finOnly = null;      // finOnly: the postings behind one highlight { c, ids, title }
const FIN_KEYS = ['finMonth', 'finCc', 'finGl', 'finLine', 'finType'];
const finClear = () => { finQ = ''; finOnly = null; FIN_KEYS.forEach(k => { st[k] = ''; }); };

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
const finCells = (b) => b.cells.filter(c => (!st.finCc || c.cc === st.finCc) && (!st.finLine || c.lkey === st.finLine) && (!st.finGl || c.gl === st.finGl));
const finNarrow = () => !!(finQ.trim() || st.finType || finOnly);        // filters below the budget line: a budget next to them would mislead
function finPosts(b) {
  const words = FX.plain(finQ).split(/\s+/).filter(Boolean), [x, y] = finRange(b);
  return b.posts.filter(p => p.period - 1 >= x && p.period - 1 <= y && (!st.finCc || p.cc === st.finCc) && (!st.finLine || p.lkey === st.finLine) && (!st.finGl || (p.s4_gl || '(none)') === st.finGl) && (!finOnly || finOnly.c !== b.country || finOnly.ids.has(p.id)) && (!st.finType || p.type === st.finType))
    .filter(p => { if (!words.length) return true; const t = FX.plain([p.item, p.vendor, p.s4_gl, p.gl_desc, p.local_gl, p.text, p.header_text, p.reference, p.doc_no, p.line, p.cc, p.cc_name, p.io, p.io_name, p.posting_date].join(' ')); return words.every(w => t.includes(w)); });
}

function finCountry(b) {
  const src = (DATA.meta.finSources || []).find(x => x.country === b.country && x.year === st.year) || {};
  const act = b.fin.filter(FX.isActual), vnd = act.reduce((t, f) => t + (f.usd ? f.amount : 0), 0), usd = act.reduce((t, f) => t + f.usd, 0), rate = usd ? Math.round(vnd / usd) : 0;
  const old = !b.fin.some(f => f.reference);
  const opt = (list, cur, all) => `<option value="">${all}</option>` + list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const gls = [...new Map(b.cells.map(c => [c.gl, `${c.gl} · ${c.gl_name}`])).entries()].sort((p, q) => p[0].localeCompare(q[0])), ccs = [...new Map(b.lines.map(l => [l.cc, `${l.cc_name || l.cc}`])).entries()], types = [...new Set(b.posts.map(p => p.type))].sort();
  return `<div class="fin-c" data-c="${esc(b.country)}" style="margin-bottom:22px">
    <div class="src-strip" style="margin:0 0 10px"><span class="src-pill finance">${COUNTRY_FLAG[b.country]} <b>${b.country} ${st.year}</b> · actual Jan–${MON[b.months - 1]} · IT only (PIC = IT) · ${b.posts.length} postings${rate ? ` · rate ${rate.toLocaleString('en-US')} ${esc(b.cur)}/USD (budget and forecast in USD use this rate)` : ''} · ${esc(src.source_file || '')}</span></div>
    ${old ? '<p class="hint" style="margin:0 0 10px;color:#92400e">⚠ This file was loaded before invoice numbers, forecast, explanations and Finance comments were read. Upload the same file again below to see them.</p>' : ''}
    <div class="fin-bar">
      <input type="search" class="form-control" id="fin-q" data-f="q" placeholder="Name, S4 GL, supplier, invoice…" aria-label="Search postings" value="${esc(finQ)}">
      <select class="form-control" data-f="finMonth" aria-label="Month">${opt(MON.slice(0, b.months).map((m, i) => [i, `${m} ${st.year}`]), st.finMonth, `Jan–${MON[b.months - 1]} (year to date)`)}</select>
      <select class="form-control" data-f="finGl" aria-label="S4 GL">${opt(gls, st.finGl, 'All S4 GL')}</select>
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
  const [x, y] = finRange(b), posts = finPosts(b), cells = finCells(b), narrow = finNarrow(), fmt = b.fmt;
  const per = x === y ? `${MON[x]} ${st.year}` : `Jan–${MON[y]} ${st.year}`;
  const A = Array(12).fill(0); finPosts2(b).forEach(p => { A[p.period - 1] += p.v; });
  const B = Array(12).fill(0); if (!narrow) cells.forEach(l => l.B.forEach((v, i) => { B[i] += v; }));
  const a = posts.reduce((t, p) => t + p.v, 0), bd = fSum(B, x, y), fy = fSum(B, 0, 11);
  const fcs = cells.filter(l => l.forecast != null), fc = fcs.reduce((t, l) => t + l.forecast, 0);
  const checks = FX.checks(b, b.short), accr = checks.find(c => c.code === 'accrual');
  const card = (c, l, v, s) => `<div class="bk" style="--c:${c}"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
  const nInv = new Set(posts.filter(p => p.type === 'Invoice').map(p => p.doc_no)).size;
  const cards = `<div class="bk-grid">
    ${card('#f59e0b', `Actual · ${per}`, b.short(a), narrow ? '<span>only what the filters show</span>' : bd ? `<span><b>${pct(a, bd)}%</b> of budget ${b.short(bd)}</span>` : '<span>no budget</span>')}
    ${card('#3b82f6', `Budget · full year ${st.year}`, narrow ? '–' : b.short(fy), narrow ? '<span>clear search and type to see it</span>' : `<span><b>${pct(a, fy)}%</b> used</span><span>${b.short(fy - a)} left</span>`)}
    ${card('#8b5cf6', 'Finance forecast · full year', narrow || !fcs.length ? '–' : b.short(fc), narrow ? '' : fcs.length ? `<span><b>${pct(fc, fy)}%</b> of budget</span><span>${b.short(Math.abs(fc - fy))} ${fc > fy ? 'over' : 'under'}</span>` : '<span>not in the loaded file</span>')}
    ${card('#0d9488', 'Items · invoices', `${new Set(posts.map(p => p.vendor + '|' + p.item)).size} · ${nInv}`, `<span>${posts.length} postings</span>`)}
    ${card('#dc2626', 'Estimates without invoice', accr ? b.short(accr.amount) : '0', '<span>whole country, year to date</span>')}</div>`;
  const items = finItems(posts), allGl = finGroups(b, cells, posts, 'gl'), minus = allGl.filter(g => g.v < -1), gls = allGl.filter(g => g.v > 0).sort((p, q) => q.v - p.v);
  const show = (o, i, k) => (o.ids && o.ids.length ? ` <button class="btn btn-ghost btn-sm" data-show="${k}${i}" style="padding:0 6px" title="Show the postings behind this">show ${o.ids.length}</button>` : '');
  const good = finHighlights(b);      // highlights and questions are about the whole country and year, not the filters
  b.shown = { h: good, c: checks };
  const boxes = `<div class="twocol"><div class="fin-box"><h4>Actual by month vs budget <span class="hint">(${st.finCur === 'loc' ? esc(b.cur) : 'USD'} · click a month to see it alone)</span></h4>${finMonthChart(b, A, B, x, y)}</div>
    <div class="fin-box"><h4>Spending by S4 GL · ${per} <span class="hint">(click to open)</span></h4>${finBars(b, gls.map(g => ({ k: 'gl:' + g.key, t: g.key, s: g.name, v: g.v })), a)}${minus.length ? `<p class="hint" style="margin:6px 0 0">Moved out (minus, so the shares add up to more than 100%): ${minus.map(g => `${esc(g.key)} ${b.short(g.v)}`).join(', ')}</p>` : ''}</div></div>
    <div class="twocol" style="margin-top:12px"><div class="fin-box"><h4>Biggest items · ${per} <span class="hint">(name in SAP · click to open)</span></h4>${finBars(b, items.filter(i => i.v > 0).map(i => ({ k: 'it:' + i.key, t: i.title, s: finSub(i), v: i.v })), a)}</div>
    <div class="fin-box"><h4>What stands out <span class="hint">(year to date, all lines)</span></h4><ul class="fin-pts">${good.map((o, i) => `<li>${o.t}${show(o, i, 'h')}</li>`).join('')}</ul></div></div>
    <div class="fin-box" style="margin-top:12px"><h4>To check with Finance <span class="hint">(found automatically, please confirm)</span></h4>${checks.length ? `<ul class="fin-pts">${checks.map((c, i) => `<li><b>${esc(c.title)}:</b> ${esc(c.text)}${show(c, i, 'c')}</li>`).join('')}</ul>` : '<p class="hint">Nothing found.</p>'}</div>`;
  const tabs = `<div class="fin-bar"><div class="seg" role="tablist">${[['items', 'Items'], ['posts', `All postings (${posts.length})`], ['tr', 'Compare with Turkey report']].map(([v, t]) => `<button role="tab" aria-selected="${st.finTab === v}" class="${st.finTab === v ? 'on' : ''}" data-tab="${v}">${t}</button>`).join('')}</div>
    ${st.finTab === 'items' ? `<span class="hint">Group:</span><div class="seg">${[['gl', 'By S4 GL'], ['line', 'By budget line'], ['item', 'By item']].map(([v, t]) => `<button class="${st.finBy === v ? 'on' : ''}" data-by="${v}">${t}</button>`).join('')}</div><button class="btn btn-ghost btn-sm" data-act="all">Open / close all</button><span class="hint">Click any row to see what is behind it, down to the SAP posting</span>` : ''}</div>
    ${finOnly && finOnly.c === b.country ? `<p style="margin:0 0 10px"><span class="src-pill finance">Showing only: <b>${esc(finOnly.title)}</b> · ${posts.length} postings <button class="btn btn-ghost btn-sm" data-act="clear" style="padding:0 6px">✕ show all</button></span></p>` : ''}`;
  const body = st.finTab === 'tr' ? financeReconcile(b.country, b.fin) : st.finTab === 'posts' ? `<div class="bdg-scroll fin-all" style="max-height:640px;overflow:auto">${finPostTable(b, posts, 'all')}</div>` : finTree(b, posts, cells, x, y, narrow);
  host.innerHTML = cards + boxes + tabs + body + '<p class="hint" style="margin:10px 0 0">Dashboard owner: Vietnam Ecom Team - Hayat · Item names are the names in SAP (column “Name” of the Finance file), without the month; invoice and estimate of the same service are one item.</p>';
}
const finPosts2 = (b) => { const m = st.finMonth; st.finMonth = ''; try { return finPosts(b); } finally { st.finMonth = m; } };      // all months, for the chart

function finItems(posts) {
  const m = new Map();
  for (const p of posts) { const k = p.vendor + '|' + p.item; if (!m.has(k)) m.set(k, { key: k, item: p.item, vendor: p.vendor, M: Array(12).fill(0), v: 0, posts: [] }); const i = m.get(k); i.M[p.period - 1] += p.v; i.v += p.v; i.posts.push(p); }
  for (const i of m.values()) { const n = FX.names(i.posts); i.title = n[0]; i.also = n.slice(1); }
  return [...m.values()].sort((p, q) => q.v - p.v);
}
const finSub = (i) => (i.vendor && !i.item.startsWith(i.vendor) && !/^Finance reclass/.test(i.item) ? i.vendor + ' · ' : '') + i.item;

// Budget, forecast and postings added up by S4 GL ('gl') or by budget line ('line').
function finGroups(b, cells, posts, by) {
  const m = new Map();
  for (const c of cells) {
    const k = by === 'gl' ? c.gl : c.lkey;
    if (!m.has(k)) m.set(k, { key: k, name: by === 'gl' ? c.gl_name : c.line, local: c.local, cc: new Set(), types: new Set(), gls: new Set(), cts: new Set(), B: Array(12).fill(0), M: Array(12).fill(0), v: 0, forecast: null, explain: [], hints: [], posts: [] });
    const g = m.get(k); c.B.forEach((v, i) => { g.B[i] += v; }); if (c.forecast != null) g.forecast = (g.forecast || 0) + c.forecast;
    g.cc.add(c.cc_name || c.cc); g.types.add(c.line); g.gls.add(c.gl); g.cts.add(c.cost_type); if (c.explain) g.explain.push(c.explain); if (c.hint && by === 'gl') g.hints.push(c.hint);
  }
  for (const p of posts) { const g = m.get(by === 'gl' ? p.s4_gl || '(none)' : p.lkey); if (g) { g.posts.push(p); g.M[p.period - 1] += p.v; g.v += p.v; } }
  return [...m.values()].sort((p, q) => q.v + fSum(q.B, 0, 11) - p.v - fSum(p.B, 0, 11));
}

// ── charts ───────────────────────────────────────────────────────────────────
function finMonthChart(b, A, B, x, y) {
  const n = b.months, W = 620, H = 220, L = 8, T = 22, BT = 24, max = Math.max(1, ...A, ...B), min = Math.min(0, ...A), h = H - T - BT, Y = (v) => T + h - (v - min) / (max - min) * h, gw = (W - 2 * L) / n, bw = Math.min(34, gw * 0.62);
  let g = `<line x1="${L}" x2="${W - L}" y1="${Y(0)}" y2="${Y(0)}" stroke="#cbd5e1"/>`;
  for (let i = 0; i < n; i++) {
    const cx = L + gw * i + gw / 2, v = A[i], top = Math.min(Y(v), Y(0)), dim = i < x || i > y;
    g += `<g data-month="${i}" style="cursor:pointer"><title>${MON[i]}: actual ${b.fmt(v)}${B[i] ? ` · budget ${b.fmt(B[i])} · ${pct(v, B[i])}%` : ''}</title><rect x="${cx - gw / 2}" y="0" width="${gw}" height="${H}" fill="transparent"/>`
      + `<rect x="${cx - bw / 2}" y="${top}" width="${bw}" height="${Math.max(1, Math.abs(Y(v) - Y(0)))}" rx="3" fill="#f59e0b" opacity="${dim ? 0.35 : 1}"/>`
      + (B[i] ? `<line x1="${cx - bw / 2 - 4}" x2="${cx + bw / 2 + 4}" y1="${Y(B[i])}" y2="${Y(B[i])}" stroke="#1e3a8a" stroke-width="2.5"/>` : '')
      + `<text x="${cx}" y="${Math.min(top, B[i] ? Y(B[i]) : 1e9) - 6}" text-anchor="middle" font-size="12" font-weight="600" fill="#0f172a">${b.short(v)}</text>`
      + `<text x="${cx}" y="${H - 7}" text-anchor="middle" font-size="12" fill="#475569">${MON[i]}</text></g>`;
  }
  return `<div class="bdg-scroll"><svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:480px" role="img" aria-label="Actual by month against budget">${g}</svg></div>
    <div class="hint" style="display:flex;gap:16px"><span><i style="display:inline-block;width:12px;height:12px;border-radius:3px;background:#f59e0b;vertical-align:-2px"></i> Actual</span>${B.some(v => v) ? '<span><i style="display:inline-block;width:16px;height:3px;background:#1e3a8a;vertical-align:3px"></i> Budget</span>' : ''}</div>`;
}
// Bars with label and share; each one opens its group in the table below. list: { k, t (title), s (second line), v }
function finBars(b, list, total) {
  const top = list.slice(0, 8), rest = list.slice(8), max = Math.max(1, ...top.map(i => i.v));
  if (!top.length) return '<p class="hint">Nothing in this selection.</p>';
  const row = (i, tag) => `<${tag} class="fbar" ${i.k ? `data-open="${esc(i.k)}"` : ''} title="${esc(i.t)}: ${b.fmt(i.v)}"><span><b>${esc(i.t)}</b>${i.s ? `<span class="en">${esc(i.s)}</span>` : ''}</span><span class="bar" style="margin:0;height:12px"><i style="width:${Math.max(1, i.v / max * 100)}%;background:#f59e0b"></i></span><b class="n">${b.short(i.v)} · ${pct(i.v, total)}%</b></${tag}>`;
  return top.map(i => row(i, 'button')).join('') + (rest.length ? row({ t: `${rest.length} smaller, in the table below`, v: rest.reduce((t, i) => t + i.v, 0) }, 'div') : '');
}

function finHighlights(b) {
  const add = (t, posts) => out.push({ t, ids: posts ? posts.map(p => p.id || p) : null });
  const m = b.months, out = [], s = b.short, tot = (f) => b.lines.reduce((t, l) => t + f(l), 0);
  const A = tot(l => fSum(l.A, 0, 11)), Y = tot(l => fSum(l.B, 0, m - 1)), FY = tot(l => fSum(l.B, 0, 11)), F = tot(l => l.forecast || 0), items = finItems(b.posts);
  if (Y) add(`Spending is <b>${pct(A, Y)}%</b> of the budget for Jan–${MON[m - 1]} (${s(A)} of ${s(Y)}).${F ? ` Finance expects <b>${s(F)}</b> for the year, ${pct(F, FY)}% of the budget.` : ''}`);
  const top = items.slice(0, 4), short = (i) => i.vendor || i.item;
  const byV = new Map(); items.forEach(i => { if (i.v > 0) byV.set(short(i), (byV.get(short(i)) || 0) + i.v); });
  const v3 = [...byV].sort((p, q) => q[1] - p[1]).slice(0, 3); if (top.length) add(`Three suppliers are <b>${pct(v3.reduce((t, v) => t + v[1], 0), A)}%</b> of it: ${v3.map(([n, v]) => `${esc(n)} ${s(v)}`).join(', ')}.`, items.filter(i => v3.some(v => v[0] === short(i))).flatMap(i => i.posts));
  const M = Array.from({ length: m }, (_, i) => tot(l => l.A[i])), hi = M.indexOf(Math.max(...M)), avg = A / m;
  if (M[hi] > avg * 1.4) { const big = finItems(b.posts.filter(p => p.period === hi + 1))[0], n = big && big.posts.find(p => p.svc && p.svc.range); add(`Highest month: <b>${MON[hi]}</b>, ${s(M[hi])} (average ${s(avg)}). Mostly ${esc(big.item)}, ${s(big.v)}${n ? `, booked at once for ${esc(n.svc.range)}` : ''}.`, b.posts.filter(p => p.period === hi + 1)); }
  b.split.forEach(x => add(`S4 GL corrected by Finance${x.month ? ` in ${MON[x.month - 1]}` : ''}: <b>${esc(x.line)}</b> from ${esc(x.from.join(', '))} to <b>${esc(x.to)}</b>. The budget is shown on the new GL.`, x.ids.map(id => ({ id }))));
  for (const f of b.families) {
    const a = f.lines.reduce((t, l) => t + fSum(l.A, 0, 11), 0), y = fSum(f.budget.B, 0, m - 1), fy = fSum(f.budget.B, 0, 11), fc = f.lines.reduce((t, l) => t + (l.forecast || 0), 0);
    add(`S4 GL corrected by Finance from ${MON[f.period - 1]}: costs of ${esc(f.budget.name)} are now on ${f.lines.filter(l => l !== f.budget).map(l => `<b>${esc(l.name)}</b>`).join(' and ')}. Together: ${s(a)}, <b>${pct(a, y)}%</b> of the ${esc(f.budget.name)} budget so far (${s(y)})${a > fy ? `, already over the full year (${s(fy)})` : ''}.${fc ? ` Year forecast: ${s(fc)}, ${pct(fc, fy)}%.` : ''}`, f.lines.flatMap(l => l.postings));
  }
  const fam = new Set(b.families.flatMap(f => f.lines.map(l => l.key)));
  const nob = b.lines.filter(l => !fam.has(l.key) && !fSum(l.B, 0, 11) && fSum(l.A, 0, 11) > 0).sort((p, q) => fSum(q.A, 0, 11) - fSum(p.A, 0, 11));
  if (nob.length) add(`No budget line for: ${nob.map(l => `<b>${esc(l.name)}</b> ${s(fSum(l.A, 0, 11))}`).join(', ')}.`, nob.flatMap(l => l.postings));
  b.lines.filter(l => fSum(l.B, 0, m - 1) && fSum(l.A, 0, 11) > fSum(l.B, 0, m - 1) * 1.05).forEach(l => add(`Over budget: <b>${esc(l.name)}</b>, ${pct(fSum(l.A, 0, 11), fSum(l.B, 0, m - 1))}%.`, l.postings));
  const un = b.lines.filter(l => !fam.has(l.key) && fSum(l.B, 0, m - 1) > Y * 0.01 && fSum(l.A, 0, 11) < fSum(l.B, 0, m - 1) * 0.7).map(l => `${esc(l.name)} (${esc(l.cc_name.replace(/^HV - /, ''))}) ${pct(fSum(l.A, 0, 11), fSum(l.B, 0, m - 1))}%`);
  if (un.length) add(`Little used: ${un.join(', ')}.`);
  const rec = b.families.map(f => `split the ${esc(f.budget.name)} budget over the corrected S4 GLs (${f.lines.filter(l => l !== f.budget).map(l => esc(l.name)).join(', ')})`).concat(b.split.map(x => `put the ${esc(x.line)} budget on S4 GL ${esc(x.to)}`));
  if (rec.length) add(`<b>Recommended for the ${st.year + 1} budget:</b> ${rec.join('; ')}.`);
  return out;
}

// ── tables ───────────────────────────────────────────────────────────────────
const finPt = (t) => `<span class="fxt ${/^Invoice/.test(t) ? 'fxt-inv' : /^Accrual/.test(t) ? 'fxt-acc' : /^Adj/.test(t) ? 'fxt-adj' : ''}">${esc(t)}</span>`;
// where: a key for this table, so an opened posting stays open. Click a posting → every SAP field + the postings that belong to it.
function finPostTable(b, posts, where) {
  if (!posts.length) return '<p class="hint">No posting in this selection.</p>';
  const gl = !String(where).startsWith('gl|');       // under an S4 GL row the column would repeat the row's title
  return `<table class="fin-pts-t"><thead><tr><th>Month</th><th>Name (SAP)</th>${gl ? '<th>S4 GL</th>' : ''}<th>Type</th><th>For month</th><th>Invoice / reference</th><th>SAP document</th><th>Cost center</th><th class="num">${esc(b.cur)}</th><th class="num">USD</th></tr></thead><tbody>`
    + posts.slice().sort((p, q) => p.period - q.period || String(p.posting_date).localeCompare(q.posting_date)).map(p => { const k = `p|${where}|${p.id}`, o = finOpenRows.has(b.country + '|' + k);
      return `<tr class="fpost" data-k="${esc(k)}"><td>${MON[p.period - 1]}<span class="en" style="white-space:nowrap">${esc(p.posting_date)}</span></td><td><button class="tg" aria-expanded="${o}"><span class="car" aria-hidden="true">${o ? '▾' : '▸'}</span> <b>${esc(p.text)}</b></button>${p.header_text ? `<span class="en">${esc(p.header_text)}</span>` : ''}</td>${gl ? `<td><code>${esc(p.s4_gl)}</code><span class="en">${esc(p.gl_desc)}</span></td>` : ''}<td>${finPt(p.type)}</td>`
      + `<td>${p.svc ? esc(p.svc.range || p.svc.label) : ''}</td><td>${p.doc_type === 'KR' ? esc(p.reference) : `<span class="hint">${esc(p.reference)}</span>`}</td><td style="white-space:nowrap">${esc(p.doc_type)} ${esc(p.doc_no)}</td><td>${esc(p.cc)}<span class="en">${esc(p.cc_name)}</span></td><td class="num ${p.amount < 0 ? 'neg' : ''}">${LOC(p.amount, ' ').trim()}</td><td class="num">${USD(p.usd)}</td></tr>${o ? `<tr class="fdet"><td colspan="${gl ? 10 : 9}">${finDetail(b, p)}</td></tr>` : ''}`; }).join('')
    + `<tr><td colspan="${gl ? 8 : 7}"><b>Total</b></td><td class="num"><b>${LOC(posts.reduce((t, p) => t + p.amount, 0), ' ').trim()}</b></td><td class="num"><b>${USD(posts.reduce((t, p) => t + p.usd, 0))}</b></td></tr></tbody></table>`;
}
function finDetail(b, p) {
  const f = [['Name (SAP)', p.text], ['Item · supplier', [p.item, p.vendor].filter(Boolean).join(' · ')], ['S4 GL', `${p.s4_gl} · ${p.gl_desc}`], ['Local GL', p.local_gl], ['Cost type', p.cost_type], ['Type of expense', p.line], ['P&L', p.pl_criteria],
    ['Cost center', [p.cc, p.s4_cc, p.cc_name].filter(Boolean).join(' · ')], ['Internal order', [p.io, p.io_name].filter(Boolean).join(' · ')], ['SAP document', `${p.doc_type} ${p.doc_no}`], ['Invoice / reference', p.reference], ['Header text', p.header_text],
    ['Document date', p.doc_date], ['Posting date', p.posting_date], ['Amount', `${LOC(p.amount, b.cur)} · ${USD(p.usd)}`], ['Review note', p.review_note]].filter(x => x[1] && x[1] !== ' · ');
  const rel = p.svc ? b.posts.filter(q => q.id !== p.id && q.svc && q.svc.idx === p.svc.idx && q.item === p.item && q.vendor === p.vendor) : [];
  const net = rel.reduce((t, q) => t + q.amount, p.amount);
  return `<div class="fdet-in"><dl class="kv">${f.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`
    + (rel.length ? `<div><b>Same item, same month (${esc(p.svc.range || p.svc.label)})</b><table><tbody>${[p, ...rel].sort((q, r) => q.period - r.period).map(q => `<tr${q === p ? ' style="font-weight:600"' : ''}><td>${MON[q.period - 1]}</td><td>${finPt(q.type)}</td><td>${esc(q.reference)}</td><td>${esc(q.s4_gl)}</td><td class="num ${q.amount < 0 ? 'neg' : ''}">${LOC(q.amount, ' ').trim()}</td></tr>`).join('')}<tr><td colspan="4"><b>Real cost of the month</b></td><td class="num"><b>${LOC(net, ' ').trim()}</b></td></tr></tbody></table></div>` : '') + '</div>';
}

function finTree(b, posts, cells, x, y, narrow) {
  const cols = []; for (let i = x; i <= y; i++) cols.push(i);
  const dash = '<span class="text-muted">–</span>', c = (v) => (Math.abs(v) > 0.5 ? b.short(v) : dash), one = x === y, gl = st.finBy === 'gl', noB = narrow || st.finBy === 'item';
  const td = (M, B) => cols.map(i => `<td class="num" title="${MON[i]}: ${b.fmt(M[i])}${B ? ` · budget ${b.fmt(B[i])}` : ''}">${c(M[i])}</td>`).join('');
  const span = cols.length + (noB ? 3 : 7), total = posts.reduce((t, p) => t + p.v, 0), fill = noB ? '' : '<td></td><td></td><td></td><td></td>';
  const open = (k) => finOpenRows.has(b.country + '|' + k);
  const btn = (k, label) => `<button class="tg" aria-expanded="${open(k)}"><span class="car" aria-hidden="true">${open(k) ? '▾' : '▸'}</span> ${label}</button>`;
  const budget = (B, f, v) => { const bd = fSum(B, x, y), yb = fSum(B, 0, 11); return `<td class="num" title="${b.fmt(bd)}">${c(bd)}</td><td>${usedBar({ B: bd, AF: v })}</td><td class="num" title="${b.fmt(yb)}">${c(yb)}</td><td class="num" title="${b.fmt(f || 0)}">${f == null ? dash : c(f)}</td>`; };
  const itemRow = (i, pre) => { const k = pre + i.key, gs = [...new Set(i.posts.map(p => p.s4_gl))];
    return `<tr class="fi" data-k="${esc(k)}"><td>${btn(k, `<b>${esc(i.title)}</b>`)}${i.also.length ? `<span class="en">also: ${esc(i.also.join(' | '))}</span>` : ''}<span class="en">${esc(finSub(i))} · ${i.posts.length} posting${i.posts.length === 1 ? '' : 's'}${st.finBy === 'item' || !gl ? ` · S4 GL ${esc(gs.join(', '))}` : ''}</span></td>${td(i.M)}<td class="num"><b title="${b.fmt(i.v)}">${c(i.v)}</b></td><td class="num">${total ? pct(i.v, total) + '%' : ''}</td>${fill}</tr>`
      + (open(k) ? `<tr class="fxrow"><td colspan="${span}"><div class="fxin">${finPostTable(b, i.posts, k)}</div></td></tr>` : ''); };
  let rows = '';
  if (st.finBy === 'item') rows = finItems(posts).map(i => itemRow(i, 'item|')).join('');
  else for (const g of finGroups(b, cells, posts, st.finBy)) {
    if (narrow && !g.posts.length) continue;
    const k = st.finBy + '|' + g.key, note = b.notes.filter(n => g.cts.has(n.cost_type)).map(n => n.text).join(' · ');
    const sub = gl ? `${[...g.types].join(', ')} · ${[...g.cc].join(', ')}${g.local ? ` · local GL ${g.local}` : ''}` : `${[...g.cc].join(', ')} · S4 GL ${[...g.gls].join(', ')}`;
    rows += `<tr class="fl" data-k="${esc(k)}"><td>${btn(k, gl ? `<span class="glno">${esc(g.key)}</span> ${esc(g.name)}` : esc(g.name))}<span class="en">${esc(sub)}</span>${g.explain.length ? `<span class="en">📝 Budget for: ${esc(g.explain.join(' · '))}</span>` : ''}${note ? `<span class="en">💬 Finance: ${esc(note)}</span>` : ''}${g.hints.length ? `<span class="en" style="color:#92400e">↪ ${esc([...new Set(g.hints)].join('; '))}</span>` : ''}</td>${td(g.M, g.B)}<td class="num" title="${b.fmt(g.v)}">${c(g.v)}</td><td class="num">${total ? pct(g.v, total) + '%' : ''}</td>${noB ? '' : budget(g.B, g.forecast, g.v)}</tr>`;
    if (open(k)) rows += finItems(g.posts).map(i => itemRow(i, k + '|')).join('') || `<tr><td colspan="${span}" class="hint">Nothing booked here.</td></tr>`;
  }
  const M = Array(12).fill(0), TB = Array(12).fill(0); posts.forEach(p => { M[p.period - 1] += p.v; }); cells.forEach(q => q.B.forEach((v, i) => { TB[i] += v; }));
  const groupNotes = b.notes.filter(n => !b.lines.some(l => l.cost_type === n.cost_type));
  return `<div class="fin-tree"><table class="mgrid"><thead><tr><th>${gl ? 'S4 GL → item → postings' : st.finBy === 'item' ? 'Item (name in SAP)' : 'Budget line → item → postings'}</th>${cols.map(i => `<th class="num">${MON[i]}</th>`).join('')}<th class="num">Actual ${one ? MON[x] : 'YTD'}</th><th class="num">Share</th>${noB ? '' : `<th class="num">Budget ${one ? MON[x] : 'YTD'}</th><th>Used</th><th class="num">Year budget</th><th class="num">Year forecast</th>`}</tr></thead><tbody>${rows || `<tr><td colspan="${span}" class="hint">Nothing in this selection.</td></tr>`}`
    + `<tr class="tot"><td>Total</td>${td(M)}<td class="num" title="${b.fmt(total)}">${c(total)}</td><td></td>${noB ? '' : budget(TB, cells.reduce((t, q) => t + (q.forecast || 0), 0), total)}</tr></tbody></table></div>`
    + (groupNotes.length ? `<p class="hint" style="margin:8px 0 0">💬 Finance comments on cost groups: ${groupNotes.map(n => `<b>${esc(n.cost_type.replace(/^\d+_/, '').replace(/ Total$/, '').replace(/_/g, ', ').toLowerCase())}</b>: ${esc(n.text)}`).join(' | ')}</p>` : '');
}

// ── events ───────────────────────────────────────────────────────────────────
function wireFinance(root) {
  const redraw = (host) => { const b = finB[host.dataset.c]; finDyn(b, host.querySelector('.fin-dyn')); };
  root.querySelectorAll('.fin-c').forEach(host => {
    const b = finB[host.dataset.c]; let t = null;
    // A filter left over from another year or country that does not exist here would show an empty page.
    if (Object.keys(finB).length === 1) {
      if (st.finLine && !b.lines.some(l => l.key === st.finLine)) st.finLine = '';
      if (st.finGl && !b.cells.some(l => l.gl === st.finGl)) st.finGl = '';
      if (st.finCc && !b.lines.some(l => l.cc === st.finCc)) st.finCc = '';
      if (st.finType && !b.posts.some(p => p.type === st.finType)) st.finType = '';
      if (st.finMonth !== '' && +st.finMonth >= b.months) st.finMonth = '';
    }
    redraw(host);
    host.querySelectorAll('[data-f]').forEach(e => {
      if (e.dataset.f === 'q') e.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { finQ = e.value; redraw(host); }, 150); });
      else e.addEventListener('change', () => { st[e.dataset.f] = e.value; save(); renderFinance(); });
    });
    const again = () => { save(); renderFinance(); document.querySelector(`.fin-c[data-c="${b.country}"] [role=tablist]`).scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); };
    host.addEventListener('click', (e) => {
      const q = (s) => e.target.closest(s); let x;
      if ((x = q('[data-tab]'))) { st.finTab = x.dataset.tab; save(); redraw(host); }
      else if ((x = q('[data-by]'))) { st.finBy = x.dataset.by; save(); redraw(host); }
      else if ((x = q('[data-show]'))) { const o = b.shown[x.dataset.show[0]][+x.dataset.show.slice(1)], d = document.createElement('i'); d.innerHTML = o.t || ''; finClear(); finOnly = { c: b.country, ids: new Set(o.ids), title: o.title || d.textContent.split(':')[0].slice(0, 90) }; st.finTab = 'posts'; again(); }
      else if ((x = q('[data-month]'))) { st.finMonth = String(st.finMonth) === x.dataset.month ? '' : x.dataset.month; save(); renderFinance(); }
      else if ((x = q('[data-open]'))) { const i = x.dataset.open.indexOf(':'), it = x.dataset.open.slice(0, i) === 'it'; st.finTab = 'items'; st.finBy = it ? 'item' : 'gl'; const k = `${st.finBy}|${x.dataset.open.slice(i + 1)}`; finOpenRows.add(b.country + '|' + k); save(); redraw(host);
        const box = host.querySelector('.fin-tree'), tr = [...box.querySelectorAll('tr[data-k]')].find(n => n.dataset.k === k); box.scrollIntoView({ block: 'center' }); if (tr) { box.scrollTop = tr.offsetTop - 40; tr.querySelector('button').focus({ preventScroll: true }); } }
      else if ((x = q('[data-act]'))) {
        if (x.dataset.act === 'clear') { finClear(); save(); renderFinance(); }
        if (x.dataset.act === 'xlsx') finExport(b);
        if (x.dataset.act === 'all') { const ks = finGroups(b, b.cells, [], st.finBy === 'item' ? 'gl' : st.finBy).map(g => `${b.country}|${st.finBy}|${g.key}`), any = [...finOpenRows].some(k => k.startsWith(b.country + '|')); if (any) finOpenRows = new Set([...finOpenRows].filter(k => !k.startsWith(b.country + '|'))); else if (st.finBy !== 'item') ks.forEach(k => finOpenRows.add(k)); else finItems(finPosts(b)).forEach(i => finOpenRows.add(`${b.country}|item|${i.key}`)); redraw(host); }
      } else if ((x = q('tr[data-k]'))) {
        if (String(window.getSelection())) return;       // selecting text to copy is not a click
        const k = b.country + '|' + x.dataset.k, pos = [...host.querySelectorAll('.fin-tree, .fin-all')].map(n => [n.scrollTop, n.scrollLeft]);
        if (finOpenRows.has(k)) finOpenRows.delete(k); else finOpenRows.add(k);
        redraw(host); host.querySelectorAll('.fin-tree, .fin-all').forEach((n, i) => { if (pos[i]) [n.scrollTop, n.scrollLeft] = pos[i]; });
        const row = [...host.querySelectorAll('tr[data-k]')].find(n => n.dataset.k === x.dataset.k); if (row) row.querySelector('button').focus({ preventScroll: true });
      } else if ((x = q('tr.fin-tg'))) { const id = x.dataset.id, o = new Set(st.finOpen || []); if (o.has(id)) o.delete(id); else o.add(id); st.finOpen = [...o]; save(); redraw(host); }
      else if ((x = q('tr.line'))) openDetail(+x.dataset.id);
    });
  });
}

function finExport(b) {
  if (typeof XLSX === 'undefined') { showToast('Excel writer not loaded, refresh the page', 'error'); return; }
  const posts = finPosts(b), [x, y] = finRange(b), wb = XLSX.utils.book_new(), n = (v) => Math.round(v * 100) / 100, cur = st.finCur === 'loc' ? b.cur : 'USD';
  const months = MON.slice(x, y + 1), add = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  const G = finGroups(b, finCells(b), posts, 'gl'), nar = finNarrow();
  add('S4 GL', [['S4 GL', 'GL name', 'Type of expense', 'Cost center', ...months.map(m => `${m} ${cur}`), `Actual ${cur}`, ...(nar ? [] : [`Budget same months ${cur}`, `Year budget ${cur}`, `Year forecast ${cur}`, 'Budget for'])], ...G.filter(g => !nar || g.posts.length).map(g => [g.key, g.name, [...g.types].join(', '), [...g.cc].join(', '), ...g.M.slice(x, y + 1).map(n), n(g.v), ...(nar ? [] : [n(fSum(g.B, x, y)), n(fSum(g.B, 0, 11)), g.forecast == null ? '' : n(g.forecast), g.explain.join(' · ')])])]);
  add('Items', [['Name (SAP)', 'S4 GL', 'Item', 'Supplier', ...months.map(m => `${m} ${cur}`), `Total ${cur}`, 'Postings'], ...finItems(posts).map(i => [[i.title, ...i.also].join(' | '), [...new Set(i.posts.map(p => p.s4_gl))].join(', '), i.item, i.vendor, ...i.M.slice(x, y + 1).map(n), n(i.v), i.posts.length])]);
  add('Postings', [['Month', 'Posted', 'Document date', 'Name (SAP)', 'S4 GL', 'GL name', 'Item', 'Supplier', 'Type of expense', 'Type', 'Header text', 'For month', 'Reference / invoice', 'Doc type', 'SAP document', 'Cost center', 'Cost center name', 'Internal order', 'Local GL', b.cur, 'USD'],
    ...posts.map(p => [MON[p.period - 1], p.posting_date, p.doc_date, p.text, p.s4_gl, p.gl_desc, p.item, p.vendor, p.line, p.type, p.header_text, p.svc ? p.svc.range || p.svc.label : '', p.reference, p.doc_type, p.doc_no, p.cc, p.cc_name, p.io, p.local_gl, p.amount, p.usd])]);
  XLSX.writeFile(wb, `Finance_control_${b.country}_${st.year}.xlsx`);
}
