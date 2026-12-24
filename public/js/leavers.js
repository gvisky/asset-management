/* 🚪 Leavers — return checklist per person + 7-day recovery (routes/leavers.js). */

const lvEsc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let lvData = null, lvCountry = '', lvShow = 'open', lvQ = new URLSearchParams(location.search).get('q') || '';
// App status vs AD (routes/leavers.js → lib/ad-check.js): a person whose app status and AD do not agree is always shown.
const lvMismatch = (p) => !!(p.ad_check && ['bad', 'warn', 'info'].includes(p.ad_check.level));

async function loadLeavers() {
  try { lvData = await apiGet('/api/leavers'); } catch { document.getElementById('lv-main').innerHTML = '<p class="text-muted">Could not load.</p>'; return; }
  renderLeavers();
}

function itemIcon(i) { return i.item.startsWith('asset:') ? '💻' : i.item.startsWith('device:') ? '📱' : i.item === 'm365' ? '✉️' : i.item === 'ad' ? '🔑' : '•'; }

function renderLeavers() {
  const d = lvData;
  const countries = [...new Set(d.list.map(p => p.country || 'Unknown'))];
  const inC = (p) => !lvCountry || (p.country || 'Unknown') === lvCountry;
  // Recovery tiles per country
  const rec = d.recovery;
  const totalDue = Object.values(rec).reduce((t, r) => t + r.due, 0), totalOn = Object.values(rec).reduce((t, r) => t + r.onTime, 0);
  const pct = (r) => (r.due ? Math.round(r.onTime / r.due * 100) : null);
  const tile = (label, r) => { const v = pct(r); const c = v == null ? '#94a3b8' : v >= 95 ? '#16a34a' : v >= 80 ? '#d97706' : '#dc2626';
    return `<div class="lv-tile"><div class="text-muted text-sm">${lvEsc(label)}</div><div class="lv-big" style="color:${c}">${v == null ? '—' : v + '%'}</div>
      <div class="text-muted text-sm">${r.onTime} of ${r.due} back ≤ ${d.recoveryDays} days${r.late ? ` · ${r.late} late` : ''}${r.open ? ` · <b style="color:#dc2626">${r.open} not back</b>` : ''}</div></div>`; };
  const outNow = d.list.filter(inC).reduce((t, p) => t + p.items.filter(i => i.item.startsWith('asset:') && !i.done_at).length, 0);
  document.getElementById('lv-main').innerHTML = `
    <div class="lv-tiles">
      ${tile('Recovery ≤ ' + d.recoveryDays + ' days · all countries', { due: totalDue, onTime: totalOn, late: Object.values(rec).reduce((t, r) => t + r.late, 0), open: Object.values(rec).reduce((t, r) => t + r.open, 0) })}
      ${Object.entries(rec).map(([c, r]) => tile(c, r)).join('')}
      <div class="lv-tile"><div class="text-muted text-sm">Leavers · devices still out</div><div class="lv-big">${d.list.filter(inC).filter(p => !p.cleared).length} · <span style="color:${outNow ? '#dc2626' : '#16a34a'}">${outNow}</span></div>
        <div class="text-muted text-sm">people not cleared · assets not returned</div></div>
    </div>
    <div class="lv-bar">
      <input type="search" id="lv-q" class="form-control lv-search" placeholder="Name, email, computer no, serial…" aria-label="Search leavers" autocomplete="off" value="${lvEsc(lvQ)}" oninput="lvQ=this.value;renderLeaverList()">
      <button class="pill${!lvCountry ? ' on' : ''}" onclick="lvCountry='';renderLeavers()">All countries</button>
      ${countries.map(c => `<button class="pill${lvCountry === c ? ' on' : ''}" onclick="lvCountry=${jsArg(c)};renderLeavers()">${lvEsc(c)} <b>${d.list.filter(p => (p.country || 'Unknown') === c && !p.cleared).length}</b></button>`).join('')}
      <button class="pill${lvShow === 'ad' ? ' on' : ''}" onclick="lvShow=lvShow==='ad'?'open':'ad';renderLeavers()" title="People whose status here and the latest AD list do not agree">🔁 App ≠ AD <b>${d.list.filter(inC).filter(lvMismatch).length}</b></button>
      <span style="flex:1"></span><span class="text-muted text-sm" id="lv-count" role="status"></span>
      <label class="text-sm"><input type="checkbox" ${lvShow === 'all' ? 'checked' : ''} onchange="lvShow=this.checked?'all':'open';renderLeavers()"> show cleared</label>
    </div>
    <div id="lv-list"></div>`;
  renderLeaverList();
}

// "Ngân Lưu" is found by "ngan luu", in any word order.
const lvPlain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
const lvCols = () => (window.innerWidth >= 1200 ? 2 : 1);

/* The people only (the search box stays as it is while you type). A search looks at everybody, cleared people too. */
function renderLeaverList() {
  const box = document.getElementById('lv-list'); if (!box) return;
  const words = lvPlain(lvQ).split(/\s+/).filter(Boolean);
  const text = (p) => lvPlain([p.display_name, p.email, p.ad_sam, p.department, p.position, p.country, p.status_label, ...p.items.map(i => i.label)].join(' '));
  const list = lvData.list.filter(p => !lvCountry || (p.country || 'Unknown') === lvCountry)
    .filter(p => (lvShow === 'ad' ? lvMismatch(p) : lvShow === 'all' || words.length || !p.cleared || lvMismatch(p)))
    .filter(p => { const t = words.length ? text(p) : ''; return words.every(w => t.includes(w)); });
  document.getElementById('lv-count').textContent = `${list.length} ${list.length === 1 ? 'person' : 'people'}`;
  if (!list.length) { box.innerHTML = `<div class="card"><div class="card-body empty-state">${words.length ? `Nobody found for “${lvEsc(lvQ.trim())}”` : 'No leaver with something still to return 🎉'}</div></div>`; return; }
  // Each person goes to the shorter column, so a long checklist leaves no hole next to it.
  const cols = Array.from({ length: list.length > 1 ? lvCols() : 1 }, () => ({ h: 0, html: '' }));
  for (const p of list) { const c = cols.reduce((a, b) => (b.h < a.h ? b : a)); c.html += personCard(p); c.h += 4 + Math.max(1, p.items.length); }
  box.className = 'lv-cols'; box.innerHTML = cols.map(c => `<div>${c.html}</div>`).join('');
}
{ let was = lvCols(); window.addEventListener('resize', () => { if (lvData && lvCols() !== was) { was = lvCols(); renderLeaverList(); } }); }

function personCard(p) {
  const due = p.days_left == null ? '' : p.days_left > 0 ? `leaves in ${p.days_left} day${p.days_left === 1 ? '' : 's'}` : p.days_left === 0 ? 'leaves today' : `left ${-p.days_left} day${p.days_left === -1 ? '' : 's'} ago`;
  const late = p.days_left != null && p.days_left < -lvData.recoveryDays && p.items.some(i => i.item.startsWith('asset:') && !i.done_at);
  return `<div class="card lv-card${p.cleared ? ' lv-cleared' : ''}">
    <div class="lv-head"><div><b>${lvEsc(p.display_name)}</b> <span class="text-muted text-sm">${lvEsc(p.email || '')}</span>
      <div class="text-muted text-sm">${lvEsc(p.country || '')}${p.department ? ' · ' + lvEsc(p.department) : ''}${p.position ? ' · ' + lvEsc(p.position) : ''}</div>
      ${lvAdLine(p)}</div>
      <div style="text-align:right">${p.leaving_date ? `<div><b>${lvEsc(p.leaving_date)}</b></div>` : ''}<div class="text-sm" style="color:${late ? '#dc2626' : '#64748b'}">${[due, p.status && p.status !== 'Active' ? p.status_label || p.status : ''].filter(Boolean).map(lvEsc).join(' · ')}</div>
        ${p.cleared ? '<span class="badge badge-active">✓ cleared</span>' : `<span class="badge ${late ? 'badge-broken' : 'badge-stock'}">${p.open} open</span>`}</div></div>
    <div class="lv-items">${p.items.length ? p.items.map(i => itemRow(p, i)).join('') : '<div class="text-muted text-sm">Nothing assigned to this person.</div>'}</div></div>`;
}

// "App: Deleted Jira ticket · AD: still there → ⚠ follow up the Jira ticket"
function lvAdLine(p) {
  const c = p.ad_check; if (!c) return '';
  const ad = c.ad === 'in' ? 'in AD' : c.ad === 'gone' ? 'removed from AD' : 'no AD list';
  const icon = { ok: '✓', info: 'ℹ', warn: '⚠', bad: '✗', none: '' }[c.level] || '';
  return `<div class="lv-ad"><span class="pill-app" title="Status in User Inventory">App: ${lvEsc(p.status_label || p.status || 'Active')}</span>
    <span class="pill-adst ${c.ad}" title="${c.seen ? 'Last in an AD list ' + lvEsc(c.seen) : 'Never in an AD list'}">AD: ${lvEsc(ad)}</span>
    <span class="adx adx-${c.level}" style="margin:0">${icon} ${lvEsc(c.text)}${c.todo ? ' → ' + lvEsc(c.todo) : ''}</span>
    ${p.jira_link && /^https?:\/\//i.test(p.jira_link) ? `<a class="jira-link" href="microsoft-edge:${lvEsc(p.jira_link)}" title="Open the Jira ticket in Edge">🔗 Jira</a>` : ''}</div>`;
}

function itemRow(p, i) {
  const isAsset = i.item.startsWith('asset:');
  const aid = isAsset ? Number(i.item.slice(6)) : null;
  const done = !!i.done_at;
  const box = isAsset
    ? `<span class="lv-check ${done ? 'on' : ''}">${done ? '✓' : ''}</span>`
    : `<input type="checkbox" ${done ? 'checked' : ''} ${lvData.canEdit ? '' : 'disabled'} onchange="tick(${p.id}, ${jsArg(i.item)}, this.checked)">`;
  const right = done
    ? `<span class="text-muted text-sm">${lvEsc(String(i.done_at).slice(0, 16))} · ${lvEsc(i.done_by)}${i.note ? ' · ' + (/^PDF #(\d+)/.test(i.note) ? `<a href="/api/custody/doc/${i.note.match(/#(\d+)/)[1]}.pdf" target="_blank" rel="noopener">${lvEsc(i.note)}</a>` : lvEsc(i.note)) : ''}</span>`
    : (isAsset && lvData.canReturn ? `<button class="btn btn-sm btn-return" onclick="returnAsset(${aid})">↩ Return (e-signed)</button>` : '');
  return `<div class="lv-item${done ? ' done' : ''}">${box}<span class="lv-ic">${itemIcon(i)}</span><span class="lv-lbl">${lvEsc(i.label)}</span><span class="lv-right">${right}</span></div>`;
}

async function tick(pid, item, done) {
  try { await apiPost(`/api/leavers/${pid}/item`, { item, done }); loadLeavers(); }
  catch (e) { let m = 'Could not save'; try { m = JSON.parse(e.message).error || m; } catch {} showToast(m, 'error'); loadLeavers(); }
}
async function returnAsset(aid) {
  try { const a = await apiGet('/api/assets/' + aid); custodyReturn(a, () => loadLeavers()); }
  catch { showToast('Could not open the asset', 'error'); }
}

document.addEventListener('DOMContentLoaded', () => { const go = (n = 0) => (window.CURRENT_USER || n > 40 ? loadLeavers() : setTimeout(() => go(n + 1), 100)); go(); });
