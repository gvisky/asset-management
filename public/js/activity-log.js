/* 📜 Audit log & activities (activity.html) — GET /api/activity: one timeline, area chips, filters, CSV. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ICON = { 'Sign-in & security': '🔐', 'Users & access': '👤', 'Assets': '💻', 'Servers & network': '🖧', 'Network map': '🔌', 'OT': '🏭', 'People': '👥',
    'Licenses': '🪪', 'Maintenance': '🔧', 'Stocktake & labels': '🏷', 'Budget': '💰', 'Monitoring': '📈', 'Recycle bin': '🗑', 'Imports': '⬆', 'Exports': '⬇',
    'Page visits': '👁', 'Other changes': '•' };
  const COLOR = { 'Sign-in & security': '#7c3aed', 'Monitoring': '#0891b2', 'OT': '#ea580c', 'Network map': '#2563eb', 'Servers & network': '#1d4ed8', 'Budget': '#15803d', 'Recycle bin': '#b91c1c' };
  const st = { page: 1, limit: 100, areas: new Set() };
  const openGroups = new Set();
  let lastRows = [];
  const dayOf = (s) => { const d = new Date(String(s).replace(' ', 'T') + 'Z'); return isNaN(d) ? String(s).slice(0, 10) : d.toLocaleDateString('en-CA'); };
  const timeOf = (s) => { const d = new Date(String(s).replace(' ', 'T') + 'Z'); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
  const dateLbl = (s) => { const d = new Date(String(s).replace(' ', 'T') + 'Z'); return isNaN(d) ? esc(String(s).slice(0, 10)) : d.toLocaleDateString([], { year: 'numeric', month: '2-digit', day: '2-digit' }); };
  // "Updated asset "X" — Status: Active → Broken · User Name: A → B": the changes on their own line, one chip each.
  const detailHtml = (t) => {
    const i = String(t || '').indexOf(' — ');
    if (i < 0 || !/→/.test(t.slice(i))) return esc(t);
    return `${esc(t.slice(0, i))}<div class="ac-chg">${t.slice(i + 3).split(' · ').map(c => {
      const m = c.match(/^([^:]+): (.*) → (.*)$/);
      return m ? `<span><b>${esc(m[1])}</b> <s>${esc(m[2])}</s> → <ins>${esc(m[3])}</ins></span>` : `<span>${esc(c)}</span>`; }).join('')}</div>`;
  };
  const rowHtml = (r, child) => `<tr class="ac-${esc(r.src)}${r.action === 'LOGIN_FAILED' || r.action === 'REFUSED' ? ' ac-bad' : ''}${child ? ' ac-child' : ''}">
        <td class="text-sm" style="white-space:nowrap">${child ? `<span class="text-muted">${timeOf(r.at)}</span>` : local(r.at)}</td>
        <td>${child ? '' : r.who === 'system' ? '<span class="text-muted">system</span>' : esc(r.who) || '—'}</td>
        <td><span class="ac-area" style="--ac:${COLOR[r.area] || '#475569'}">${ICON[r.area] || '•'} ${esc(r.area)}</span><div class="ac-act">${esc(r.action)}${r.src !== 'audit' ? ` · ${esc({ health: 'monitoring', scan: 'QR scan', portlog: 'old port log (copied)', ot: 'old OT log (copied)' }[r.src] || r.src)}` : ''}</div></td>
        <td class="ac-txt">${detailHtml(r.text)}${r.asset_id ? ` <a class="text-sm" href="/inventory.html?view=${r.asset_id}">#${r.asset_id}</a>` : ''}</td>
        <td class="text-muted text-sm">${esc(r.ip)}</td></tr>`;
  // Group by user & day: rows next to each other with the same user on the same (local) day → one line, opens on click.
  function renderRows() {
    const tb = $('ac-tbody'), rows = lastRows;
    if (!rows.length) { tb.innerHTML = '<tr><td colspan="5" class="empty-state">Nothing found.</td></tr>'; return; }
    if (!$('ac-group').checked) { tb.innerHTML = rows.map(r => rowHtml(r)).join(''); return; }
    const groups = [];
    for (const r of rows) {
      const g = groups[groups.length - 1], day = dayOf(r.at);
      if (g && g.who === r.who && g.day === day) g.rows.push(r); else groups.push({ who: r.who, day, rows: [r] });
    }
    tb.innerHTML = groups.map(g => {
      if (g.rows.length === 1) return rowHtml(g.rows[0]);
      const key = `${g.who}|${g.day}|${g.rows[g.rows.length - 1].at}`, open = openGroups.has(key);
      const areas = new Map(); for (const r of g.rows) areas.set(r.area, (areas.get(r.area) || 0) + 1);
      const ips = [...new Set(g.rows.map(r => r.ip).filter(Boolean))];
      const first = g.rows[g.rows.length - 1], last = g.rows[0];
      return `<tr class="ac-grp${open ? ' open' : ''}" data-k="${esc(key)}">
          <td class="text-sm" style="white-space:nowrap">${dateLbl(last.at)}<div class="text-muted">${timeOf(first.at)} – ${timeOf(last.at)}</div></td>
          <td>${g.who === 'system' ? '<span class="text-muted">system</span>' : `<b>${esc(g.who) || '—'}</b>`}</td>
          <td>${[...areas].map(([a, n]) => `<div class="ac-area" style="--ac:${COLOR[a] || '#475569'}">${ICON[a] || '•'} ${esc(a)} <span class="text-muted">×${n}</span></div>`).join('')}</td>
          <td class="ac-txt"><span class="ac-tog">${open ? '▾' : '▸'}</span> <b>${g.rows.length} activities</b> <span class="text-muted">· latest: ${esc(String(last.text).split(' — ')[0]).slice(0, 120)}</span></td>
          <td class="text-muted text-sm">${esc(ips.join(', '))}</td></tr>${open ? g.rows.map(r => rowHtml(r, true)).join('') : ''}`;
    }).join('');
  }
  const local = (s) => { const d = new Date(String(s).replace(' ', 'T') + 'Z'); return isNaN(d) ? esc(s) : `<span title="${esc(s)} UTC">${d.toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>`; };
  const query = (extra = {}) => {
    const p = new URLSearchParams();
    if (st.areas.size) p.set('area', [...st.areas].join(','));
    [['q', 'ac-q'], ['user', 'ac-user'], ['from', 'ac-from'], ['to', 'ac-to']].forEach(([k, id]) => { const v = $(id).value.trim(); if (v) p.set(k, v); });
    if ($('ac-views').checked) p.set('views', '1');
    if ($('ac-detail').checked) p.set('detail', '1');
    Object.entries(extra).forEach(([k, v]) => p.set(k, v));
    return p.toString();
  };
  async function load() {
    const tb = $('ac-tbody');
    let d;
    try { d = await apiGet('/api/activity?' + query({ page: st.page, limit: st.limit })); }
    catch { tb.innerHTML = '<tr><td colspan="5" class="empty-state">Could not load (global admins only).</td></tr>'; return; }
    $('ac-count').textContent = `${d.total.toLocaleString()} entr${d.total === 1 ? 'y' : 'ies'}`;
    $('ac-areas').innerHTML = `<button type="button" class="ac-chip${st.areas.size ? '' : ' on'}" data-a="">All areas</button>` + d.areas.map(a =>
      `<button type="button" class="ac-chip${st.areas.has(a.area) ? ' on' : ''}" data-a="${esc(a.area)}">${ICON[a.area] || '•'} ${esc(a.area)} <b>${a.n.toLocaleString()}</b></button>`).join('');
    const cur = $('ac-user').value;
    $('ac-user').innerHTML = '<option value="">All users</option>' + d.users.filter(u => u.who).map(u => `<option value="${esc(u.who)}"${u.who === cur ? ' selected' : ''}>${esc(u.who)} (${u.n})</option>`).join('');
    lastRows = d.rows; renderRows();
    const pages = Math.max(1, Math.ceil(d.total / d.limit));
    $('ac-page').textContent = `Page ${d.page} of ${pages}`;
    $('ac-prev').disabled = d.page <= 1; $('ac-next').disabled = d.page >= pages;
    $('ac-export').href = '/api/activity/export.csv?' + query();
  }
  document.addEventListener('DOMContentLoaded', () => {
    const t = setInterval(() => { const u = window.CURRENT_USER; if (!u) return; clearInterval(t);
      if (!(u.role === 'admin' && !String(u.country || '').trim())) { location.href = '/'; return; } load(); }, 100);
    $('ac-areas').addEventListener('click', (e) => { const b = e.target.closest('.ac-chip'); if (!b) return;
      if (!b.dataset.a) st.areas.clear(); else if (st.areas.has(b.dataset.a)) st.areas.delete(b.dataset.a); else st.areas.add(b.dataset.a);
      st.page = 1; load(); });
    let deb; $('ac-q').addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => { st.page = 1; load(); }, 300); });
    $('ac-group').addEventListener('change', renderRows);
    $('ac-tbody').addEventListener('click', (e) => { const tr = e.target.closest('tr.ac-grp'); if (!tr || e.target.closest('a')) return;
      const k = tr.dataset.k; openGroups.has(k) ? openGroups.delete(k) : openGroups.add(k); renderRows(); });
    ['ac-user', 'ac-from', 'ac-to', 'ac-views', 'ac-detail'].forEach(id => $(id).addEventListener('change', () => { st.page = 1; load(); }));
    $('ac-reset').addEventListener('click', () => { ['ac-q', 'ac-user', 'ac-from', 'ac-to'].forEach(id => { $(id).value = ''; }); $('ac-views').checked = $('ac-detail').checked = false; st.areas.clear(); st.page = 1; load(); });
    $('ac-prev').addEventListener('click', () => { if (st.page > 1) { st.page--; load(); } });
    $('ac-next').addEventListener('click', () => { st.page++; load(); });
  });
})();
