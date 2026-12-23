// Safe text for innerHTML / attributes (escapes & < > " ').
function htmlEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// A string argument inside onclick="fn(…)" — JSON-quoted, then HTML-escaped for the attribute.
function jsArg(v) { return htmlEsc(JSON.stringify(String(v == null ? '' : v))); }

/* ── Shared utilities used by both dashboard.js and inventory.js ── */

// Toast notifications
function showToast(message, type = 'success') {
  // A page without the container still shows the message (and the code after showToast keeps running).
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container'; container.id = 'toast-container';
    document.body.appendChild(container);
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

// Status badge HTML
function statusBadge(status) {
  const map = {
    Active: 'badge-active',
    Broken: 'badge-broken',
    Stock:  'badge-stock',
  };
  const dot = { Active: '●', Broken: '●', Stock: '●' };
  return `<span class="badge ${map[status] || ''}">${dot[status] || ''} ${htmlEsc(status)}</span>`;
}

// Location badge HTML
function locationBadge(loc) {
  if (loc !== 'Office' && loc !== 'Factory') return '<span class="text-muted">—</span>';
  const cls = loc === 'Factory' ? 'badge-factory' : 'badge-office';
  return `<span class="badge ${cls}">${loc}</span>`;
}

// ── "Last updated" cell: relative time + New / Edited badge (recent changes) ───
// SQLite stores UTC "YYYY-MM-DD HH:MM:SS"; shown in the viewer's local time.
function parseDbTime(v) {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z'));
  return isNaN(d) ? null : d;
}
// baseline: records created/updated before it (the first big import) get no New / Edited badge.
function whenCell(created, updated, baseline) {
  const u = parseDbTime(updated) || parseDbTime(created);
  if (!u) return '<span class="text-muted">—</span>';
  const c = parseDbTime(created);
  const mins = Math.floor((Date.now() - u.getTime()) / 60000);
  const pad = (n) => String(n).padStart(2, '0');
  const time = `${pad(u.getHours())}:${pad(u.getMinutes())}`;
  const date = `${u.getFullYear()}-${pad(u.getMonth() + 1)}-${pad(u.getDate())}`;
  const rel = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 24 * 60 && new Date().getDate() === u.getDate()
    ? `today ${time}` : mins < 48 * 60 ? `yesterday ${time}` : date;
  // New = created recently and not edited since; Edited = changed recently.
  const isNew = c && Math.abs(u - c) < 2 * 60000;
  const base = parseDbTime(baseline);
  const recent = mins < 7 * 24 * 60 && !(base && u <= base);
  const badge = recent ? (isNew ? '<br><span class="badge badge-active" style="font-size:10px">New</span>'
                                : '<br><span class="badge badge-office" style="font-size:10px">Edited</span>') : '';
  return `<span class="text-sm" title="${date} ${time}${c ? ' · created ' + String(created).slice(0, 16) + ' UTC' : ''}">${rel}</span>${badge}`;
}

// ── Missing-info rules (mirror routes/assets.js) ──────────────────────────────
// PC No and AD Name are only required for laptops and desktops.
function needsPcAd(assetType) { return ['laptop', 'desktop'].includes(String(assetType || '').trim().toLowerCase()); }
function missingInfoTags(a) {
  const miss = (v) => (v === null || v === undefined || String(v).trim() === '');
  const tags = [];
  if (miss(a.serial_no))  tags.push('Serial');
  if (miss(a.asset_code)) tags.push('Asset code');
  if (needsPcAd(a.asset_type)) {
    if (miss(a.computer_no)) tags.push('PC No');
    if (a.status === 'Active' && miss(a.ad_name)) tags.push('AD Name');
  }
  return tags;
}
// Laptop, Desktop, Phone are listed first wherever asset types are listed.
const TYPE_FIRST = ['laptop', 'desktop', 'mobile phone', 'phone', 'ip phone'];
function typeRank(t) { const i = TYPE_FIRST.indexOf(String(t || '').trim().toLowerCase()); return i < 0 ? TYPE_FIRST.length : i; }

// Office / Factory sites exist only in Vietnam — the asset form's Location field
// is shown (and required) only when the asset's country is Vietnam.
const SITE_COUNTRY = 'Vietnam';
function locationApplies(country) { return !country || country === SITE_COUNTRY; }
function syncLocationField() {
  const loc = document.getElementById('f-location');
  const fc = document.getElementById('f-country');
  if (!loc) return;
  const applies = locationApplies(fc ? fc.value : '');
  const group = loc.closest('.form-group');
  if (group) group.style.display = applies ? '' : 'none';
  loc.required = applies;
  if (!applies) loc.value = '';
}
document.addEventListener('DOMContentLoaded', () => {
  const fc = document.getElementById('f-country');
  if (fc) fc.addEventListener('change', syncLocationField);
});

// ── Modal helpers (shared form fields) ────────────────────────────────────────
const FIELDS = [
  'location','country','status','department','computer_no','brand_model',
  'serial_no','asset_code','user_name','ad_name','mk','date_assigned',
  'history_usage','remark',
  'purchase_date','warranty_expiry','vendor','cost','po_number',
  'cost_center','ecc_cc','asset_s4','asset_description','cost_center_desc','asset_type'
];

// Warranty status badge from an ISO date string ('' → nothing).
function warrantyBadge(dateStr) {
  if (!dateStr) return '';
  const exp = new Date(dateStr + 'T00:00:00');
  if (isNaN(exp)) return '';
  const days = Math.ceil((exp - new Date()) / 86400000);
  if (days < 0)  return `<span class="badge badge-broken">Expired ${dateStr}</span>`;
  if (days <= 90) return `<span class="badge badge-retired">Expires ${dateStr} (${days}d)</span>`;
  return `<span class="badge badge-active">Until ${dateStr}</span>`;
}

function getFormData() {
  const data = {};
  FIELDS.forEach(f => {
    const el = document.getElementById('f-' + f);
    if (el) data[f] = el.value.trim();
  });
  if (!locationApplies(data.country)) data.location = '';
  return data;
}

function setFormData(asset) {
  document.getElementById('asset-id').value = asset.id || '';
  FIELDS.forEach(f => {
    const el = document.getElementById('f-' + f);
    if (!el) return;
    el.value = asset[f] !== undefined ? asset[f] : '';
  });
  syncLocationField();
}

function clearForm() {
  document.getElementById('asset-id').value = '';
  FIELDS.forEach(f => {
    const el = document.getElementById('f-' + f);
    if (!el) return;
    el.value = (f === 'status') ? 'Active' : (f === 'location') ? '' : '';
  });
  // Country is a select without an empty option — the single-country user's country, else the first option.
  const fc = document.getElementById('f-country');
  if (fc) {
    const mine = typeof mySingleCountry === 'function' ? mySingleCountry() : null;
    fc.value = mine || (fc.options[0] ? fc.options[0].value : '');
  }
  syncLocationField();
}

// ── API helpers ────────────────────────────────────────────────────────────────
const API = '/api/assets';

async function apiGet(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

// Something was saved (POST / PUT / DELETE): the next list reload also recounts the page's summary cards
// (Assets, Servers & network, Users) — so the counts at the top follow every edit, bulk change, merge or import.
let _dataChanged = false;
function consumeDataChanged() { const c = _dataChanged; _dataChanged = false; return c; }
async function apiPost(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  if (!(body && body.dry)) _dataChanged = true;
  return r.json();
}

async function apiPut(url, body) {
  const r = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await r.text());
  _dataChanged = true;
  return r.json();
}

async function apiDelete(url) {
  const r = await fetch(url, { method: 'DELETE' });
  if (!r.ok) throw new Error(await r.text());
  _dataChanged = true;
  return r.json();
}

// ── Modal open/close (used by both pages) ─────────────────────────────────────
function openModal(title) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-overlay').classList.add('open');
}
function closeModal() {
  document.getElementById('modal-overlay').classList.remove('open');
  clearForm();
}

// Wire modal close buttons if present
document.addEventListener('DOMContentLoaded', () => {
  const mc = document.getElementById('modal-close');
  const cc = document.getElementById('modal-cancel');
  if (mc) mc.addEventListener('click', closeModal);
  if (cc) cc.addEventListener('click', closeModal);

  // Sidebar add-asset link
  const navAdd = document.getElementById('nav-add');
  const btnAdd = document.getElementById('btn-add-top');
  function handleAdd(e) {
    e.preventDefault();
    clearForm();
    openModal('Add Asset');
    // Save handler set in page script; expose globally
    if (typeof onSaveAdd === 'function') onSaveAdd();
  }
  if (navAdd) navAdd.addEventListener('click', handleAdd);
  if (btnAdd) btnAdd.addEventListener('click', handleAdd);

  initMobileNav();
  initTopbarOverflow();
  initResponsiveTables();
  populateDeptOptions();
  wireDeptSelect();
});

// Render a row of small summary cards into a #grid. cards = [[label, value, bg, fg]].
// Summary tiles in the Dashboard style: big number + a row of country chips.
// tiles: [{ label, color, value, onClick, splits: [{ country, count, onClick }] }]
// Countries: VN / TH / MY first, then the largest others; past 3 chips the rest go into "+N".
const KPI_CODES = { Vietnam: 'VN', Thailand: 'TH', Malaysia: 'MY', Turkey: 'TR', Russia: 'RU', Egypt: 'EG', Unknown: '?' };
const kpiCode = (c) => KPI_CODES[c] || String(c || '?').slice(0, 3).toUpperCase();
function kpiCountryOrder(counts) {
  const core = ['Vietnam', 'Thailand', 'Malaysia'];
  const others = Object.keys(counts).filter(c => c && !core.includes(c)).sort((a, b) => counts[b] - counts[a]);
  const present = core.filter(c => c in counts || !others.length);
  return [...present, ...others];
}
function renderKpiTiles(gridId, tiles) {
  const grid = document.getElementById(gridId);
  if (!grid) return;
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const handlers = [];
  const on = (fn) => { handlers.push(fn); return handlers.length - 1; };
  grid.classList.add('kpi-grid');
  grid.style.gridTemplateColumns = `repeat(${tiles.length}, minmax(0, 1fr))`;
  grid.innerHTML = tiles.map(t => {
    const splits = t.splits || [];
    const shown = splits.slice(0, 3), rest = splits.slice(3);
    const restN = rest.reduce((n, x) => n + (x.count || 0), 0);
    const chip = (x) => `<a class="kpi-split" href="#" data-k="${on(x.onClick)}" title="${esc(x.country)}">${esc(kpiCode(x.country))} <b>${Number(x.count || 0).toLocaleString()}</b></a>`;
    const sub = shown.map(chip).join('')
      + (restN ? `<span class="kpi-split" title="${esc(rest.map(x => `${x.country}: ${x.count}`).join('\n'))}">+${rest.length} <b>${restN.toLocaleString()}</b></span>` : '');
    return `<div class="kpi" style="--kpi-color:${t.color}">
      <a class="kpi-main" href="#" data-k="${on(t.onClick)}">
        <div class="kpi-label"><span class="kpi-dot"></span>${esc(t.label)}</div>
        <div class="kpi-value">${Number(t.value || 0).toLocaleString()}</div>
      </a>
      <div class="kpi-sub">${sub || '<span class="text-muted">—</span>'}</div>
    </div>`;
  }).join('');
  grid.querySelectorAll('[data-k]').forEach(el => el.addEventListener('click', (e) => {
    e.preventDefault();
    const fn = handlers[Number(el.dataset.k)];
    if (typeof fn === 'function') fn();
  }));
}

function renderSummaryCards(gridId, cards) {
  const grid = document.getElementById(gridId);
  if (!grid) return;
  grid.innerHTML = cards.map(([l, v, bg, fg]) =>
    `<div class="stat-card" style="padding:16px 18px">
       <div class="stat-icon" style="width:38px;height:38px;background:${bg || '#eef2ff'}">
         <svg width="18" height="18" fill="none" stroke="${fg || '#374151'}" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>
       </div>
       <div><div class="stat-label">${l}</div><div class="stat-value" style="font-size:24px">${v}</div></div>
     </div>`).join('');
}

// Fill the Department dropdown(s) from existing departments in the DB.
// Works for the asset form's <select id="f-department"> and the licenses
// <datalist id="dept-options"> — whichever is present on the page.
async function populateDeptOptions() {
  const sel = document.getElementById('f-department');
  const dl  = document.getElementById('dept-options');
  if (!sel && !dl) return;
  try {
    const { departments } = await apiGet('/api/assets/filters');
    const depts = departments || [];
    const optEsc = (d) => String(d).replace(/"/g, '&quot;');
    if (dl) dl.innerHTML = depts.map(d => `<option value="${htmlEsc(d)}"></option>`).join('');
    if (sel && sel.tagName === 'SELECT') {
      const cur = sel.value;
      sel.innerHTML = '<option value="">— Select department —</option>'
        + depts.map(d => `<option value="${htmlEsc(d)}">${htmlEsc(d)}</option>`).join('')
        + '<option value="__new__">➕ New department…</option>';
      if (cur && cur !== '__new__') sel.value = cur;
    }
  } catch (e) { /* no access / no data */ }
}

// Let users add a department not yet in the list.
function wireDeptSelect() {
  const sel = document.getElementById('f-department');
  if (!sel || sel.tagName !== 'SELECT' || sel.dataset.wired) return;
  sel.dataset.wired = '1';
  sel.addEventListener('change', () => {
    if (sel.value !== '__new__') return;
    const v = (prompt('New department name:') || '').trim();
    if (v) {
      if (![...sel.options].some(o => o.value === v)) {
        const opt = document.createElement('option');
        opt.value = v; opt.textContent = v;
        sel.insertBefore(opt, sel.lastElementChild);   // before the "New…" option
      }
      sel.value = v;
    } else {
      sel.value = '';
    }
  });
}

// ── Responsive tables: tag each cell with its column header (phone card view) ──
// Adds data-label/"responsive" used only by the <=768px CSS; zero effect on desktop.
function labelizeTable(tbody) {
  const table = tbody.closest('table');
  const thead = table && table.querySelector('thead');
  if (!thead) return;
  const headers = [...thead.querySelectorAll('th')].map(th => th.textContent.trim());
  table.classList.add('responsive');
  tbody.querySelectorAll('tr').forEach(tr => {
    [...tr.children].forEach((td, i) => {
      if (td.hasAttribute('colspan')) return;   // empty/loading rows
      td.setAttribute('data-label', headers[i] || '');
    });
  });
}

function initResponsiveTables() {
  document.querySelectorAll('table > tbody').forEach(tbody => {
    labelizeTable(tbody);
    // Re-tag when rows are (re)rendered by fetch/pagination/filtering.
    // Only watches childList, so the attribute writes above won't re-trigger it.
    new MutationObserver(() => labelizeTable(tbody))
      .observe(tbody, { childList: true });
  });
}

// ── Mobile off-canvas sidebar (hamburger toggle + backdrop) ───────────────────
function initMobileNav() {
  const sidebar = document.querySelector('.sidebar');
  const topbar = document.querySelector('.topbar');
  if (!sidebar || !topbar || document.querySelector('.menu-toggle')) return;

  const toggle = document.createElement('button');
  toggle.className = 'menu-toggle';
  toggle.setAttribute('aria-label', 'Toggle menu');
  toggle.innerHTML =
    '<svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">' +
    '<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>';
  topbar.insertBefore(toggle, topbar.firstChild);

  const backdrop = document.createElement('div');
  backdrop.className = 'sidebar-backdrop';
  document.body.appendChild(backdrop);

  // While the menu is open the page behind is locked, so a swipe scrolls the menu only.
  const open  = () => { sidebar.classList.add('open');  backdrop.classList.add('show'); document.documentElement.classList.add('nav-open'); };
  const close = () => { sidebar.classList.remove('open'); backdrop.classList.remove('show'); document.documentElement.classList.remove('nav-open'); };
  backdrop.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

  toggle.addEventListener('click', () =>
    sidebar.classList.contains('open') ? close() : open());
  backdrop.addEventListener('click', close);
  // Tapping a nav destination should dismiss the menu
  sidebar.querySelectorAll('.nav-link').forEach(link =>
    link.addEventListener('click', close));
  // Reset state if the viewport grows back to desktop
  window.addEventListener('resize', () => { if (window.innerWidth > 768) close(); });
}

// ── Phone topbar: page actions go into a "⋯" menu ───────────────────────────
// On ≤768px the page buttons (Add, Import, Needs Attention …) are moved into a
// dropdown so the topbar never runs off-screen; on wider screens they go back.
// Buttons keep their ids and handlers, so page scripts that show/hide them by id
// keep working. A MutationObserver picks up buttons added later.
function initTopbarOverflow() {
  const bar = document.querySelector('.topbar');
  if (!bar || document.getElementById('tb-more')) return;
  const mq = window.matchMedia('(max-width: 768px)');
  const wrap = document.createElement('div');
  wrap.className = 'tb-more'; wrap.id = 'tb-more';
  wrap.innerHTML = '<button type="button" class="tb-more-b" aria-label="More actions" title="More actions">⋯<span class="tb-more-dot" hidden></span></button><div class="tb-more-m"></div>';
  const menu = wrap.querySelector('.tb-more-m');
  const KEEP = (el) => el === wrap || el.classList.contains('menu-toggle') || el.classList.contains('topbar-title') || el.classList.contains('tb-crumb')
    || el.id === 'user-chrome' || el.id === 'gs-btn' || el.id === 'tb-bell' || el.id === 'tb-country' || el.classList.contains('tb-keep') || el.tagName === 'SCRIPT';
  const isAction = (el) => !KEEP(el) && (el.matches('button, a.btn, .tb-dd, .btn, select, label, .tb-act') || el.querySelector('button, .btn'));
  let moving = false;
  const visible = (el) => getComputedStyle(el).display !== 'none' && el.style.display !== 'none';
  const refresh = () => {
    const items = [...menu.children];
    wrap.hidden = !items.some(visible);
    // red dot when a moved button carries a non-zero counter (e.g. Needs Attention)
    const n = items.reduce((t, el) => t + [...el.querySelectorAll('.na-cnt, .badge-count')].reduce((x, c) => x + (parseInt(c.textContent, 10) || 0), 0), 0);
    const dot = wrap.querySelector('.tb-more-dot'); dot.hidden = !n; dot.textContent = n > 99 ? '99+' : (n || '');
  };
  // Desktop: every button stays in the bar while they fit. Only when the bar overflows (narrow window, many
  // buttons) do the actions go into one "More" menu — the main button (.btn-primary) stays out.
  const primary = (el) => el.matches('.btn-primary') && !el.querySelector('.tb-dd');
  let barObs = null;
  const apply = () => {
    moving = true;
    let desk = false;
    if (!mq.matches) {
      // put everything back, then see whether it fits
      [...menu.children].forEach(el => bar.insertBefore(el, wrap.parentNode === bar ? wrap : null));
      if (wrap.parentNode) wrap.remove();
      desk = bar.scrollWidth > bar.clientWidth + 1;
    }
    wrap.classList.toggle('desk', desk);
    if (mq.matches || desk) {
      if (!wrap.parentNode) { const uc = document.getElementById('user-chrome'); const gs = document.getElementById('gs-btn'); bar.insertBefore(wrap, gs || document.getElementById('tb-country') || uc || null); }
      [...bar.children].filter(el => isAction(el) && !(desk && primary(el))).forEach(el => { el.dataset.tbHome = '1'; menu.appendChild(el); });
      if (desk) { [...menu.children].filter(primary).forEach(el => bar.insertBefore(el, wrap)); const p1 = [...bar.children].find(el => el !== wrap && primary(el)); if (p1 && wrap.nextElementSibling !== p1) bar.insertBefore(wrap, p1); }   // [More ▾] [+ Add …]
      wrap.querySelector('.tb-more-b').firstChild.textContent = desk ? 'More ' : '⋯';
    } else if (wrap.parentNode) {
      [...menu.children].forEach(el => bar.insertBefore(el, wrap));
      wrap.remove();
    }
    if (barObs) barObs.takeRecords();   // our own moves are not changes to react to
    moving = false;
    refresh();
  };
  let rt = 0;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (!mq.matches) apply(); }, 150); });
  wrap.querySelector('.tb-more-b').addEventListener('click', (e) => { e.stopPropagation(); wrap.classList.toggle('open'); });
  menu.addEventListener('click', (e) => {
    // close after choosing an action (but not when opening a nested dropdown)
    if (e.target.closest('.tb-dd-b')) return;
    if (e.target.closest('button, a')) wrap.classList.remove('open');
  });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) wrap.classList.remove('open'); });
  barObs = new MutationObserver(() => { if (!moving) apply(); });
  barObs.observe(bar, { childList: true });
  // Buttons shown later (after the page knows the account's role) count too.
  let raf = 0;
  new MutationObserver(() => { if (moving || raf) return; raf = requestAnimationFrame(() => { raf = 0; if (!mq.matches) apply(); }); })
    .observe(bar, { subtree: false, childList: false, attributes: true, attributeFilter: ['style', 'hidden', 'class'] });
  [...bar.children].forEach(el => new MutationObserver(() => { if (moving || raf) return; raf = requestAnimationFrame(() => { raf = 0; if (!mq.matches) apply(); }); }).observe(el, { attributes: true, attributeFilter: ['style', 'hidden'] }));
  new MutationObserver(() => { if (!moving) refresh(); }).observe(menu, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'hidden', 'class'] });
  (mq.addEventListener ? mq.addEventListener('change', apply) : mq.addListener(apply));
  apply();
}

// Merge two assets that are the same machine (same serial) — Device Check. IT admin.
async function mergeAssets(deviceId, otherId, after) {
  if (!confirm('Merge these two assets into one?\n\n• The record with the asset code (else the older one) is kept\n'
    + '• It gets the Computer No and Serial from Intune, and empty fields are filled from the other record\n'
    + '• The other record goes to the Recycle Bin (can be restored)\n• Everything is written to History Usage')) return;
  try {
    const r = await apiPost(`/api/devices/${deviceId}/merge`, { other: Number(otherId) });
    showToast(`Merged: asset #${r.drop} → #${r.keep} (the other is in the Recycle Bin)`);
    if (typeof after === 'function') after();
  } catch (err) {
    let m = 'Could not merge'; try { m = JSON.parse(err.message).error || m; } catch { /* keep */ }
    showToast(m, 'error');
  }
}

// ── Toolbar dropdowns (.tb-dd): one-time imports / syncs live in a "⬆ Import ▾" menu instead of the toolbar.
// The menu hides itself when none of its items is shown to this user.
(function () {
  function sync(dd) { const items = [...dd.querySelectorAll('.tb-dd-m > button, .tb-dd-m > a')]; dd.style.display = items.some(b => b.style.display !== 'none') ? '' : 'none'; }
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.tb-dd').forEach(dd => {
      sync(dd);
      new MutationObserver(() => sync(dd)).observe(dd.querySelector('.tb-dd-m'), { subtree: true, attributes: true, attributeFilter: ['style'] });
      dd.querySelector('.tb-dd-b').addEventListener('click', (e) => { e.stopPropagation(); document.querySelectorAll('.tb-dd.open').forEach(x => { if (x !== dd) x.classList.remove('open'); }); dd.classList.toggle('open'); });
      dd.querySelector('.tb-dd-m').addEventListener('click', () => dd.classList.remove('open'));
    });
    document.addEventListener('click', () => document.querySelectorAll('.tb-dd.open').forEach(x => x.classList.remove('open')));
  });
})();

// Chart effects: give the bars of an SVG chart a soft gradient (lighter at the top — or at the left for horizontal
// bars — full colour at the base). Same colours as before; look in css/style.css "Chart effects". dir: 'v' | 'h'.
window.chartShine = function (svg, dir = 'v') {
  if (!svg || !svg.querySelectorAll) return;
  const NS = 'http://www.w3.org/2000/svg';
  let defs = svg.querySelector('defs'); if (!defs) { defs = document.createElementNS(NS, 'defs'); svg.insertBefore(defs, svg.firstChild); }
  const uid = svg.dataset.cfx || (svg.dataset.cfx = String(window.__cfxN = (window.__cfxN || 0) + 1));   // ids unique per chart
  const light = (hex, k) => { const n = parseInt(hex.slice(1), 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.round(v + (255 - v) * k)); return `rgb(${c.join(',')})`; };
  svg.querySelectorAll('rect[fill^="#"]').forEach((r) => {
    let hex = r.getAttribute('fill');
    if (hex.length === 4) hex = '#' + [...hex.slice(1)].map(ch => ch + ch).join('');
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    const id = `cfx${uid}-${dir}-${hex.slice(1)}`;
    if (!svg.querySelector('#' + id)) {
      const g = document.createElementNS(NS, 'linearGradient');
      g.setAttribute('id', id);
      if (dir === 'h') { g.setAttribute('x1', '0'); g.setAttribute('x2', '1'); g.setAttribute('y1', '0'); g.setAttribute('y2', '0'); }
      else { g.setAttribute('x1', '0'); g.setAttribute('x2', '0'); g.setAttribute('y1', '0'); g.setAttribute('y2', '1'); }
      g.innerHTML = `<stop offset="0" stop-color="${light(hex, .35)}"/><stop offset="1" stop-color="${hex}"/>`;
      defs.appendChild(g);
    }
    r.setAttribute('fill', `url(#${id})`);
  });
};
