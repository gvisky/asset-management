/* 📊 KPI Report — management summary of the asset register (routes/kpi-report.js).
   Filters (country, asset type, month) work in the browser on one answer from /api/kpi-report.
   All text from the data is written with textContent, never as HTML. */

(() => {
  const C = { util: '#2b5fd9', dq: '#3d8a4a', active: '#3d8a4a', stock: '#c99a2e', broken: '#c4554d', other: '#d6d3cb', bar: '#2b5fd9', reason: '#c99a2e', ref: '#1f1e1d', ok: '#3d7a1f', bad: '#b3261e' };
  const T = { util: 85, utilHigh: 90, dq: 98 };
  const MIN_GROUP = 20;   // groups smaller than this are left out of the best / lowest picks
  const REASONS = [
    ['no_pc_ad', 'Laptop / desktop without PC No or AD Name'],
    ['no_code', 'No asset code'],
    ['no_serial', 'No serial'],
    ['dup_serial', 'Serial used on two assets'],
  ];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let D = null;

  // ── small helpers ────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);
  const fInt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
  const fPct = (n) => (n == null ? '—' : n.toFixed(1) + '%');
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  const mLabel = (m) => (m ? MONTHS[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4) : '—');
  const utilCls = (v) => (v == null ? '' : v >= T.util ? 'kr-ok' : v >= 80 ? 'kr-warn' : 'kr-bad');
  const dqCls = (v) => (v == null ? '' : v >= T.dq ? 'kr-ok' : v >= 95 ? 'kr-warn' : 'kr-bad');
  const h = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else e.setAttribute(k, v); }
    for (const k of kids) if (k != null) e.append(k instanceof Node ? k : String(k));
    return e;
  };
  const S = (tag, attrs, text) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (text != null) e.textContent = String(text);
    return e;
  };
  const b = (text, cls) => h('b', cls ? { class: cls } : {}, text);
  const msg = (box, text) => box.replaceChildren(h('div', { class: 'kr-msg' }, text));
  const textW = (svg, strings, cls) => {
    let w = 0;
    for (const s of strings) { const t = S('text', { class: cls || 'ax' }, s); svg.append(t); w = Math.max(w, t.getComputedTextLength()); t.remove(); }
    return w;
  };
  const tip = (box) => {
    const t = h('div', { class: 'kr-tip' }); t.hidden = true; box.append(t);
    return {
      show(ev, lines) {
        t.replaceChildren(...lines.map((s) => h('div', {}, s))); t.hidden = false;
        const r = box.getBoundingClientRect(); const x = ev.clientX - r.left; const y = ev.clientY - r.top;
        t.style.left = Math.max(0, Math.min(box.clientWidth - t.offsetWidth, x + 12)) + 'px';
        t.style.top = Math.max(0, y - t.offsetHeight - 8) + 'px';
      },
      hide() { t.hidden = true; },
      bind(node, lines) { node.addEventListener('mousemove', (ev) => this.show(ev, lines)); node.addEventListener('mouseleave', () => this.hide()); },
    };
  };

  // ── data ─────────────────────────────────────────────────────────────────────
  const sel = () => ({ country: $('kr-country').value, type: $('kr-type').value, month: $('kr-month').value || D.month });
  const inSel = (r, s, opt = {}) => (opt.anyCountry || !s.country || r.country === s.country) && (opt.anyType || !s.type || r.asset_type === s.type);
  const prevMonth = (m) => { const i = D.months.indexOf(m); return i > 0 ? D.months[i - 1] : null; };
  const agg = (rows) => {
    const a = { total: 0, active: 0, broken: 0, stock: 0, checked: 0, missing: 0, no_serial: 0, no_code: 0, no_pc_ad: 0, dup_serial: 0 };
    for (const r of rows) for (const k of Object.keys(a)) a[k] += Number(r[k]) || 0;
    a.other = a.total - a.active - a.broken - a.stock;
    a.util = pct(a.active, a.total); a.dq = pct(a.checked - a.missing, a.checked);
    return a;
  };
  const pick = (month, s, opt) => D.rows.filter((r) => r.month === month && inSel(r, s, opt));

  // ── filters ──────────────────────────────────────────────────────────────────
  function fillFilters() {
    const now = D.rows.filter((r) => r.month === D.month);
    const countries = [...new Set(D.rows.map((r) => r.country))].sort((a, b2) => agg(now.filter((r) => r.country === b2)).total - agg(now.filter((r) => r.country === a)).total);
    const types = [...new Set(D.rows.map((r) => r.asset_type))].sort((a, b2) => agg(now.filter((r) => r.asset_type === b2)).total - agg(now.filter((r) => r.asset_type === a)).total);
    $('kr-country').append(...countries.map((c) => new Option(c, c)));
    $('kr-type').append(...types.map((t) => new Option(t, t)));
    $('kr-month').append(...[...D.months].reverse().map((m) => new Option(mLabel(m) + (m === D.month ? ' (today)' : ''), m)));
    $('kr-month').value = D.month;
    if (countries.length === 1) { $('kr-country').value = countries[0]; }
    ['kr-country', 'kr-type', 'kr-month'].forEach((id) => $(id).addEventListener('change', render));
    $('kr-reset').addEventListener('click', () => { $('kr-country').value = countries.length === 1 ? countries[0] : ''; $('kr-type').value = ''; $('kr-month').value = D.month; render(); });
  }

  // ── headline: takeaway + cards ───────────────────────────────────────────────
  function headline(s, el = {}) {
    const cur = agg(pick(s.month, s)); const pm = prevMonth(s.month); const prv = pm ? agg(pick(pm, s)) : null;
    const where = (s.country || 'all countries') + (s.type ? ' · ' + s.type : '');
    (el.take || $('kr-take')).replaceChildren('In ', b(mLabel(s.month)), ' (', where, '), ', b(fPct(cur.util), utilCls(cur.util)), ' of ', b(fInt(cur.total)),
      ' assets were in use against the 85–90% target, and data quality was ', b(fPct(cur.dq), dqCls(cur.dq)), ' against 98%.');
    const delta = (k, unit, good) => {
      if (!prv || !prv.total || cur[k] == null || prv[k] == null) return h('span', { class: 'd' }, pm ? '—' : 'no earlier month saved yet');
      const d = Math.round((cur[k] - prv[k]) * 10) / 10;
      const txt = (d > 0 ? '+' : d < 0 ? '−' : '±') + (unit === 'pts' ? Math.abs(d).toFixed(1) + ' pts' : fInt(Math.abs(d))) + ' vs ' + mLabel(pm);
      const cls = !good || !d ? 'd' : 'd ' + ((good === 'up') === (d > 0) ? 'kr-ok' : 'kr-bad');
      return h('span', { class: cls }, txt);
    };
    const card = (key, label, value, cls, color, dl, note) => ({ key, node: h('div', { class: 'kr-card', style: '--c:' + color },
      h('span', { class: 'l' }, label), h('span', { class: 'v ' + (cls || '') }, value), dl, h('span', { class: 't' }, note)) });
    const all = [
      card('total', 'Total assets', fInt(cur.total), '', '#1a56db', delta('total'), 'On the register'),
      card('util', 'Utilisation', fPct(cur.util), utilCls(cur.util), '#1a56db', delta('util', 'pts', 'up'), 'Active ÷ all · target 85–90%'),
      card('dq', 'Data quality', fPct(cur.dq), dqCls(cur.dq), '#16a34a', delta('dq', 'pts', 'up'), 'Target 98%'),
      card('missing', 'Needs attention', fInt(cur.missing), '', '#f59e0b', delta('missing', '', 'down'), 'Records missing info'),
      card('broken', 'Broken', fInt(cur.broken), '', '#ef4444', delta('broken', '', 'down'), 'Repair, keep for parts or dispose'),
      card('stock', 'In stock (idle)', fInt(cur.stock), '', '#0ea5e9', delta('stock', '', 'down'), 'Ready to redeploy'),
    ];
    (el.cards || $('kr-cards')).replaceChildren(...all.filter((c) => !el.only || el.only.includes(c.key)).map((c) => c.node));
  }

  // ── highlights / lowlights / recommendations ─────────────────────────────────
  function insights(s, target) {
    const cells = pick(s.month, s).map((r) => ({ ...r, util: pct(r.active, r.total) })).filter((c) => c.total >= MIN_GROUP).sort((a, b2) => a.util - b2.util);
    const all = agg(pick(s.month, s));
    const first = D.months[0]; const dq0 = agg(pick(first, s)).dq;
    const reasons = REASONS.map(([k, l]) => [l, all[k]]).sort((a, b2) => b2[1] - a[1]);
    const top = reasons[0] && reasons[0][1] ? reasons[0] : null;
    const below = cells.filter((c) => c.util < T.util);
    const best = cells[cells.length - 1]; const worst = cells[0];
    const box = (title, color, items) => h('div', { class: 'box' }, h('h3', {}, h('i', { style: 'background:' + color }), title),
      items.length ? h('ul', {}, ...items.map((parts) => h('li', {}, ...parts))) : h('p', { class: 'kr-note' }, 'Nothing to show for this selection.'));
    const hi = []; const lo = []; const rec = [];
    if (best) hi.push([b(best.asset_type), ' in ', b(best.country), ' has the best utilisation at ', b(fPct(best.util), 'kr-ok'), ' (' + fInt(best.active) + ' of ' + fInt(best.total) + ' Active).']);
    const okN = cells.filter((c) => c.util >= T.util).length;
    if (cells.length) hi.push([b(okN + ' of ' + cells.length), ' asset type × country groups meet the 85% utilisation target.']);
    if (first !== s.month && dq0 != null && all.dq != null) hi.push(['Data quality is ', b(fPct(all.dq)), all.dq >= dq0 ? ', up from ' : ', down from ', b(fPct(dq0)), ' in ' + mLabel(first) + '.']);
    if (worst && worst.util < T.util) lo.push([b(worst.asset_type), ' in ', b(worst.country), ' has the lowest utilisation at ', b(fPct(worst.util), utilCls(worst.util)), ', with ', b(fInt(worst.stock)), ' in stock and ', b(fInt(worst.broken)), ' broken.']);
    if (below.length) lo.push([b(String(below.length)), ' group' + (below.length > 1 ? 's are' : ' is') + ' below the 85% target: ' + below.slice(0, 4).map((c) => `${c.asset_type} in ${c.country} (${fPct(c.util)})`).join('; ') + (below.length > 4 ? '; …' : '') + '.']);
    if (all.missing) lo.push([b(fInt(all.missing)), ' records still miss key info' + (top ? '; the top reason is ' : '.'), top ? b(top[0]) : null, top ? ' (' + fInt(top[1]) + ').' : null]);
    if (worst && worst.util < T.util && worst.stock) rec.push(['Redeploy the ', b(fInt(worst.stock)), ' idle ', b(worst.asset_type), ' units in ', b(worst.country), ' before approving new purchases.']);
    if (top) rec.push(['Fix the ', b(fInt(top[1])), ' records with “', b(top[0]), '” first (Needs Attention) to move data quality toward 98%.']);
    if (all.broken) rec.push(['Run the parts check on the ', b(fInt(all.broken)), ' Broken assets, then repair, keep for spare parts or dispose.']);
    if (cells.some((c) => c.util > T.utilHigh && c.stock === 0)) rec.push(['Groups above 90% with no stock left have no spare for a breakdown — plan a small buffer: ' + cells.filter((c) => c.util > T.utilHigh && c.stock === 0).slice(0, 3).map((c) => `${c.asset_type} in ${c.country}`).join('; ') + '.']);
    (target || $('kr-ins')).replaceChildren(box('Highlights', C.ok, hi), box('Lowlights', C.bad, lo), box('Recommendations', C.util, rec));
  }

  // ── charts ───────────────────────────────────────────────────────────────────
  function trend(s) {
    const box = $('kr-trend');
    const data = D.months.map((m) => ({ m, ...agg(pick(m, s)) })).filter((d) => d.total);
    if (!data.length) return msg(box, 'No data for this selection.');
    const W = box.clientWidth; const H = 260; const m = { t: 22, r: 52, b: 26, l: 38 };
    const svg = S('svg', { width: W, height: H, role: 'img', 'aria-label': 'Utilisation and data quality by month with targets' });
    box.replaceChildren(svg);
    const vals = data.flatMap((d) => [d.util, d.dq]).filter((v) => v != null);
    const lo = Math.max(0, Math.floor(Math.min(80, ...vals) / 10) * 10 - 10);
    const n = data.length; const step = n > 1 ? (W - m.l - m.r) / (n - 1) : 0;
    const x = (i) => (n > 1 ? m.l + i * step : (m.l + W - m.r) / 2);
    const y = (v) => m.t + (1 - (v - lo) / (100 - lo)) * (H - m.t - m.b);
    const tick = 100 - lo > 40 ? 20 : 100 - lo > 20 ? 10 : 5;
    for (let v = Math.ceil(lo / tick) * tick; v <= 100; v += tick) {
      svg.append(S('line', { class: 'gl', x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }), S('text', { class: 'ax', x: m.l - 6, y: y(v), dy: '0.35em', 'text-anchor': 'end' }, v + '%'));
    }
    const every = W < 520 ? 2 : 1;
    data.forEach((d, i) => { if (i % every === 0 || i === n - 1) svg.append(S('text', { class: 'ax', x: x(i), y: H - 6, 'text-anchor': 'middle' }, mLabel(d.m).slice(0, 3))); });
    [[T.util, 'Util 85%'], [T.dq, 'DQ 98%']].forEach(([v, l]) => {
      svg.append(S('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: '#8b8880', 'stroke-dasharray': '4 3' }), S('text', { class: 'ax', x: W - m.r + 4, y: y(v), dy: '0.35em' }, l));
    });
    [['util', C.util, 14], ['dq', C.dq, -8]].forEach(([k, col, off]) => {
      const pts = data.map((d, i) => (d[k] == null ? null : [x(i), y(d[k])])).filter(Boolean);
      if (pts.length > 1) svg.append(S('polyline', { points: pts.map((p) => p.join(',')).join(' '), fill: 'none', stroke: col, 'stroke-width': 2 }));
      data.forEach((d, i) => {
        if (d[k] == null) return;
        svg.append(S('circle', { cx: x(i), cy: y(d[k]), r: 3.5, fill: col }));
        if (i % every === 0 || i === n - 1) svg.append(S('text', { class: 'vl', x: x(i), y: y(d[k]) + off, 'text-anchor': 'middle' }, d[k].toFixed(1)));
      });
    });
    const t = tip(box);
    data.forEach((d, i) => {
      const r = S('rect', { x: x(i) - Math.max(step, 40) / 2, y: m.t, width: Math.max(step, 40), height: H - m.t - m.b, fill: 'transparent' });
      t.bind(r, [mLabel(d.m), 'Utilisation ' + fPct(d.util), 'Data quality ' + fPct(d.dq), fInt(d.total) + ' assets']);
      svg.append(r);
    });
    if (n === 1) box.append(h('p', { class: 'kr-note' }, 'Only one month saved so far — the line starts next month.'));
  }

  function byCountry(s) {
    const countries = [...new Set(D.rows.filter((r) => r.month === s.month).map((r) => r.country))];
    return countries.map((c) => ({ country: c, ...agg(pick(s.month, { ...s, country: c })) })).filter((d) => d.total).sort((a, b2) => b2.total - a.total);
  }

  function countryChart(s, target) {
    const box = target || $('kr-country-chart'); const data = byCountry(s);
    if (!data.length) return msg(box, 'No data for this selection.');
    const W = box.clientWidth; const H = 250; const m = { t: 20, r: 8, b: 26, l: 38 };
    const svg = S('svg', { width: W, height: H, role: 'img', 'aria-label': 'Utilisation and data quality by country against targets' });
    box.replaceChildren(svg);
    const y = (v) => m.t + (1 - v / 100) * (H - m.t - m.b);
    for (let v = 0; v <= 100; v += 20) svg.append(S('line', { class: 'gl', x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }), S('text', { class: 'ax', x: m.l - 6, y: y(v), dy: '0.35em', 'text-anchor': 'end' }, v + '%'));
    const gw = (W - m.l - m.r) / data.length; const bw = Math.min(56, gw * 0.34); const t = tip(box);
    data.forEach((d, i) => {
      const cx = m.l + gw * i + gw / 2;
      svg.append(S('text', { class: 'ax', x: cx, y: H - 6, 'text-anchor': 'middle' }, d.country));
      [['util', C.util, T.util, 'Utilisation', -1], ['dq', C.dq, T.dq, 'Data quality', 1]].forEach(([k, col, target, name, side]) => {
        const v = d[k]; if (v == null) return;
        const x0 = cx + (side < 0 ? -bw - 3 : 3);
        const r = S('rect', { x: x0, y: y(v), width: bw, height: y(0) - y(v), rx: 2, fill: col });
        t.bind(r, [d.country + ' · ' + name, fPct(v) + ' (target ' + target + '%)', (v - target >= 0 ? '+' : '−') + Math.abs(v - target).toFixed(1) + ' pts vs target']);
        svg.append(r, S('line', { x1: x0 - 3, x2: x0 + bw + 3, y1: y(target), y2: y(target), stroke: C.ref, 'stroke-width': 1.5, 'stroke-dasharray': '3 2' }),
          S('text', { class: 'vl', x: x0 + bw / 2, y: Math.min(y(v), y(target)) - 5, 'text-anchor': 'middle' }, v.toFixed(1) + '%'));
      });
    });
    if (window.chartShine) window.chartShine(svg, 'v');
  }

  function statusChart(s) {
    const box = $('kr-status'); const data = byCountry(s);
    if (!data.length) return msg(box, 'No data for this selection.');
    const W = box.clientWidth; const bh = 40;
    const svg = S('svg', { width: W, height: data.length * bh + 8, role: 'img', 'aria-label': 'Share of Active, Stock, Broken and other assets by country' });
    box.replaceChildren(svg);
    const lw = textW(svg, data.map((d) => d.country)) + 10; const tw = textW(svg, data.map((d) => fInt(d.total)), 'vl') + 10;
    const span = Math.max(40, W - lw - tw); const t = tip(box);
    data.forEach((d, i) => {
      const y0 = i * bh + 4; let acc = 0;
      svg.append(S('text', { class: 'ax', x: lw - 8, y: y0 + bh / 2 - 4, dy: '0.35em', 'text-anchor': 'end' }, d.country));
      [['active', 'Active'], ['stock', 'Stock'], ['broken', 'Broken'], ['other', 'Other']].forEach(([k, name]) => {
        const w = (d[k] / d.total) * span; if (w <= 0) return;
        const r = S('rect', { x: lw + acc, y: y0 + 2, width: w, height: bh - 12, fill: C[k] });
        t.bind(r, [d.country + ' · ' + name, fInt(d[k]) + ' assets (' + fPct(pct(d[k], d.total)) + ')']);
        svg.append(r);
        if (w > 34) svg.append(S('text', { class: 'vl in', x: lw + acc + w / 2, y: y0 + bh / 2 - 4, dy: '0.35em', 'text-anchor': 'middle' }, Math.round((d[k] / d.total) * 100) + '%'));
        acc += w;
      });
      svg.append(S('text', { class: 'vl', x: lw + span + 6, y: y0 + bh / 2 - 4, dy: '0.35em' }, fInt(d.total)));
    });
    svg.classList.add('cfx-h');
    if (window.chartShine) window.chartShine(svg, 'v');
  }

  function matrix(s) {
    const tbl = $('kr-matrix'); const rows = pick(s.month, s, { anyType: true });
    if (!rows.length) { tbl.replaceChildren(); return; }
    const countries = byCountry({ ...s, type: '' }).map((d) => d.country).filter((c) => !s.country || c === s.country);
    const types = [...new Set(rows.map((r) => r.asset_type))].sort((a, b2) => agg(rows.filter((r) => r.asset_type === b2)).total - agg(rows.filter((r) => r.asset_type === a)).total);
    const cell = (list) => { const a = agg(list); if (!a.total) return h('td', {}, '—'); return h('td', { class: utilCls(a.util), title: `${a.active} of ${a.total} Active` }, fPct(a.util), h('small', {}, fInt(a.total))); };
    tbl.replaceChildren(
      h('thead', {}, h('tr', {}, h('th', {}, 'Asset type'), ...countries.map((c) => h('th', {}, c)), countries.length > 1 ? h('th', {}, 'All') : null)),
      h('tbody', {}, ...types.map((t) => {
        const tr = h('tr', s.type === t ? { class: 'sel' } : {}, h('td', {}, t), ...countries.map((c) => cell(rows.filter((r) => r.asset_type === t && r.country === c))),
          countries.length > 1 ? cell(rows.filter((r) => r.asset_type === t)) : null);
        return tr;
      })),
    );
  }

  function hbar(box, rows, label, color, aria, tipLine) {
    if (!rows.length) return msg(box, 'Nothing to show for this selection.');
    const W = box.clientWidth; const bh = 26;
    const svg = S('svg', { width: W, height: rows.length * bh + 8, role: 'img', 'aria-label': aria });
    box.replaceChildren(svg);
    const lw = Math.min(W * 0.45, textW(svg, rows.map((r) => r.label)) + 10); const vw = textW(svg, rows.map((r) => fInt(r.n)), 'vl') + 8;
    const max = Math.max(...rows.map((r) => r.n)) || 1; const span = Math.max(10, W - lw - vw); const t = tip(box);
    rows.forEach((r, i) => {
      const y0 = i * bh + 4; const w = Math.max(1, (r.n / max) * span);
      const lt = S('text', { class: 'ax', x: lw - 8, y: y0 + bh / 2 - 2, dy: '0.35em', 'text-anchor': 'end' }, r.label);
      svg.append(lt);
      let txt = r.label; while (lt.getComputedTextLength() > lw - 10 && txt.length > 4) { txt = txt.slice(0, -2); lt.textContent = txt + '…'; }
      const rect = S('rect', { x: lw, y: y0 + 3, width: w, height: bh - 10, rx: 2, fill: color });
      t.bind(rect, [r.label, tipLine(r)]);
      svg.append(rect, S('text', { class: 'vl', x: lw + w + 4, y: y0 + bh / 2 - 2, dy: '0.35em' }, fInt(r.n)));
    });
    svg.classList.add('cfx-h');
    if (window.chartShine) window.chartShine(svg, 'v');
  }

  function reasons(s, target) {
    const a = agg(pick(s.month, s));
    const rows = REASONS.map(([k, l]) => ({ label: l, n: a[k] })).filter((r) => r.n > 0).sort((x, y) => y.n - x.n);
    hbar(target || $('kr-reasons'), rows, 'label', C.reason, 'Records needing attention by reason', (r) => fInt(r.n) + ' records · ' + fPct(pct(r.n, a.checked)) + ' of checked assets');
  }

  function models(s) {
    const by = new Map();
    for (const m of D.models) {
      if ((s.country && m.country !== s.country) || (s.type && m.asset_type !== s.type)) continue;
      const k = m.brand_model; const x = by.get(k) || { label: k, type: m.asset_type, n: 0 }; x.n += m.n; by.set(k, x);
    }
    const rows = [...by.values()].sort((a, b2) => b2.n - a.n).slice(0, 8);
    hbar($('kr-models'), rows, 'label', C.bar, 'Most common models on the register', (r) => r.type + ' · ' + fInt(r.n) + ' assets');
  }

  // ── render ───────────────────────────────────────────────────────────────────
  function render() {
    if (!D || !$('kr-country')) return;   // the KPI Report page only (the Overview redraws its own boxes)
    const s = sel();
    headline(s); insights(s); trend(s); countryChart(s); statusChart(s); matrix(s); reasons(s); models(s);
  }

  async function load() {
    try { D = await apiGet('/api/kpi-report'); } catch { $('kr-take').textContent = 'Could not load the report.'; return; }
    if (!D.rows.length) { $('kr-take').textContent = 'No assets in your countries.'; return; }
    fillFilters(); render();
  }

  let rt = null;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150); });
  window.addEventListener('beforeprint', render);
  window.addEventListener('afterprint', render);
  document.addEventListener('DOMContentLoaded', () => { if (!$('kr-take')) return; $('kr-print').addEventListener('click', () => window.print()); load(); });

  // The Overview (js/dashboard.js) shows the same figures: one answer from /api/kpi-report, drawn into its own boxes
  // with the same rules, so both pages always agree. els = { take, cards, only, ins, country, reasons }.
  window.KPIReport = {
    summary(data, country, els) {
      D = data;
      const s = { country: country || '', type: '', month: D.month };
      if (s.country && !D.rows.some((r) => r.country === s.country)) s.country = '';
      if (els.take || els.cards) headline(s, els);
      if (els.ins) insights(s, els.ins);
      if (els.country) countryChart(s, els.country);
      if (els.reasons) reasons(s, els.reasons);
    },
  };
})();
