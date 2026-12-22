/* Asset Inventory page logic */

let currentPage = 1;
const PAGE_SIZE = 25;
let deleteTargetId = null;
let viewAsset = null;
let editMode = false;
// Book value line for the asset view: "13,705,984 VND · 52.6 % left · fully depreciated on 2029-06-30 (5 years)".
function bookValueHtml(d) {
  if (!d) return '<span class="text-muted">— (needs Cost and Purchase Date)</span>';
  const n = (v) => Number(v).toLocaleString('en-US');
  return d.fully
    ? `<b>0 ${hEsc(d.currency)}</b> <span class="badge badge-retired" style="font-size:10px">fully depreciated</span> <span class="text-muted text-sm">since ${hEsc(d.endDate)} (${d.years} years)</span>`
    : `<b>${n(d.bookValue)} ${hEsc(d.currency)}</b> <span class="text-muted text-sm">· ${d.pctLeft}% left · fully depreciated on ${hEsc(d.endDate)} (${d.years} years)</span>`;
}
let editOrig = { status: '', parts: {}, checked: false };   // the asset as it was when the Edit form opened

// Broken laptop: short parts summary under the status, and a click opens the parts check.
function partsHint(v) {
  const p = parsePartsJson(v);
  if (p.total) return 'total broken';
  const ok = PC_PARTS.filter(([k]) => p[k] === 'ok').length;
  if (!PC_PARTS.some(([k]) => p[k])) return 'check parts';
  return ok ? `${ok} part${ok > 1 ? 's' : ''} usable` : 'no usable part';
}
async function invPartsCheck(id) {
  try {
    const a = await apiGet(`${API}/${id}`);
    const body = await partsCheck({ title: `Parts check — ${a.asset_s4 || a.asset_code || '#' + a.id} · ${a.brand_model || ''}`, parts: a.parts });
    if (!body) return;
    await savePartsCheckFor(id, body);
    showToast('Parts check saved');
    loadAssets(currentPage);
  } catch (err) { showToast(partsErr(err, 'Could not save the parts check'), 'error'); }
}
// Cost-center linkage maps (Department ⇄ Cost Center ⇄ ECC CC ⇄ Description are 1:1).
let CC_BY_CODE = {};   // cost_center code → { code, descr, ecc }
let CC_BY_DESC = {};   // cost_center description (=department) → { code, descr, ecc }

// ── History Usage modal — records locked by a User Name / AD Name change ───────
async function openHistory() {
  document.getElementById('history-overlay').classList.add('open');
  await loadHistory();
}
async function loadHistory() {
  const box = document.getElementById('history-body');
  const itAdmin = isITAdmin();
  try {
    const rows = await apiGet('/api/assets/user-locked');
    if (!rows.length) {
      box.innerHTML = `<div class="empty-state"><p>✅ No locked records — no User Name / AD Name changes pending review.</p></div>`;
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Asset</th><th>User Name / AD Name</th><th>History Usage (change)</th><th style="white-space:nowrap">Unlock</th></tr></thead>
      <tbody>${rows.map(a => {
        const label = (a.asset_code || a.asset_s4 || a.brand_model || ('#' + a.id));
        const act = itAdmin
          ? `<button class="btn btn-ghost btn-sm" onclick="unlockUser(${a.id})" title="Unlock User Name / AD Name (IT admin)">🔓 Unlock</button>`
          : '<span class="text-muted text-sm">🔒 IT admin</span>';
        return `<tr>
          <td><strong>${esc(label)}</strong><br><span class="text-muted text-sm">${esc(a.country)} · ${esc(a.location)}</span></td>
          <td>${esc(a.user_name) || '—'}<br><span class="text-muted text-sm">${esc(a.ad_name) || '—'}</span></td>
          <td><div style="max-height:120px;overflow:auto;white-space:pre-line;font-size:12.5px">${esc(a.history_usage)}</div></td>
          <td style="text-align:center">${act}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
  } catch (e) {
    box.innerHTML = '<div class="text-muted text-sm">Could not load locked records.</div>';
  }
}
// IT admin: unlock User Name / AD Name right in the Edit form (no trip to History Usage).
async function unlockHolderInForm(id) {
  try {
    await apiPost(`/api/assets/${id}/user-unlock`, {});
    ['user_name', 'ad_name'].forEach((f) => { const el = document.getElementById('f-' + f); if (el) { el.readOnly = false; el.style.background = ''; el.title = ''; } });
    const banner = document.getElementById('lock-banner');
    if (banner) banner.innerHTML = banner.innerHTML.replace(/🔒 <span><strong>User Name \/ AD Name are locked<\/strong>[\s\S]*?<\/span>(<br>)?/, '').trim() || '';
    if (banner && !banner.textContent.trim()) banner.style.display = 'none';
    showToast('Unlocked — you can change User Name / AD Name');
  } catch (e) { showToast('Only an IT admin can unlock', 'error'); }
}
async function unlockUser(id) {
  try {
    await apiPost(`/api/assets/${id}/user-unlock`, {});
    showToast('Record unlocked');
    loadHistory();      // refresh so the unlocked row drops off
    loadAssets(currentPage);
  } catch (e) {
    showToast('Only an IT admin can unlock', 'error');
    loadHistory();
  }
}

// Summary cards at the top of the Asset Inventory page.
async function loadSummary() {
  try {
    const s = await apiGet('/api/assets/stats');
    // Count per country (and per status) from the breakdown rows.
    const per = (status) => (s.breakdown || []).reduce((m, r) => {
      if (!status || r.status === status) m[r.country] = (m[r.country] || 0) + r.cnt;
      return m;
    }, {});
    const order = kpiCountryOrder(s.byCountry || {});
    const show = (country, status) => {
      if (naMode) closeNeedsAttention();
      // The tiles count every asset type — clear the type filter (the page opens on Laptop) so the list matches.
      const at = document.getElementById('filter-asset-type'); if (at) at.value = '';
      document.getElementById('filter-status').value = status || '';
      const cSel = document.getElementById('filter-country');
      cSel.value = country || '';
      cSel.dispatchEvent(new Event('change'));          // updates the Location filter and reloads the list
      document.querySelector('.table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const tile = (label, color, status) => {
      const counts = per(status);
      return { label, color, value: status ? (s.byStatus[status] || 0) : s.total, onClick: () => show('', status),
        splits: order.map(c => ({ country: c, count: counts[c] || 0, onClick: () => show(c, status) })) };
    };
    const inc = s.incompleteByCountry || {};
    renderKpiTiles('summary-grid', [
      tile('Total Assets', '#1a56db', ''),
      tile('Active', '#16a34a', 'Active'),
      tile('Broken', '#dc2626', 'Broken'),
      tile('Stock', '#d97706', 'Stock'),
      ...((window.CURRENT_USER || {}).role === 'viewer' ? [] : [{ label: 'Needs Info', color: '#92400e', value: s.incompleteCount || 0, onClick: () => { if (naMode) closeNeedsAttention(); openNeedsAttention('missing'); },
        splits: order.map(c => ({ country: c, count: inc[c] || 0, onClick: () => { if (naMode) closeNeedsAttention(); openNeedsAttention('missing', { country: c }); } })) }]),
    ]);
  } catch (e) { /* ignore */ }
}

// Populate the Brand Model and Department dropdowns with distinct values.
async function loadFilters() {
  try {
    const { brands, departments, countries, costCenters, assetTypes, noTypeCount } = await apiGet('/api/assets/filters');
    const brandSel   = document.getElementById('filter-brand');
    const deptSel     = document.getElementById('filter-department');
    const countrySel = document.getElementById('filter-country');
    const ccSel       = document.getElementById('filter-cost-center');
    const atSel       = document.getElementById('filter-asset-type');
    const atList      = document.getElementById('asset-type-options');
    brandSel.innerHTML = '<option value="">All Models</option>' +
      brands.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('');
    deptSel.innerHTML = '<option value="">All Departments</option>' +
      (departments || []).map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
    countrySel.innerHTML = '<option value="">All Countries</option>' +
      (countries || []).map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    if (ccSel) ccSel.innerHTML = '<option value="">All Cost Centers</option>' +
      (costCenters || []).map(cc => {
        const lbl = cc.descr ? `${cc.code} — ${cc.descr} (${cc.count})` : `${cc.code} (${cc.count})`;
        return `<option value="${esc(cc.code)}">${esc(lbl)}</option>`;
      }).join('');
    if (atSel) atSel.innerHTML = '<option value="">All Asset Types</option>' +
      (assetTypes || []).map(t => `<option value="${esc(t.type)}">${esc(t.type)} (${t.count})</option>`).join('') +
      (noTypeCount ? `<option value="__none">Type not set (${noTypeCount})</option>` : '');
    if (atList) atList.innerHTML = (assetTypes || []).map(t => `<option value="${String(t.type).replace(/"/g,'&quot;')}"></option>`).join('');

    // Build the cost-center linkage maps for the edit form.
    CC_BY_CODE = {}; CC_BY_DESC = {};
    (costCenters || []).forEach(cc => {
      if (cc.code) CC_BY_CODE[String(cc.code).trim().toLowerCase()] = cc;
      if (cc.descr) CC_BY_DESC[String(cc.descr).trim().toLowerCase()] = cc;
    });

    // Single-country users don't need the country filter (the form is locked by auth.js).
    const myCountry = mySingleCountry();
    if (myCountry) {
      countrySel.style.display = 'none';
      if (!locationApplies(myCountry)) document.getElementById('filter-location').style.display = 'none';
    }
  } catch (err) {
    console.error('Failed to load filter options', err);
  }
}

// ── Fetch & render table ──────────────────────────────────────────────────────
async function loadAssets(page = 1) {
  if (typeof consumeDataChanged === 'function' && consumeDataChanged() && typeof loadSummary === 'function') loadSummary();   // counts follow saves
  currentPage = page;
  const search     = document.getElementById('search-input').value.trim();
  const country    = document.getElementById('filter-country').value;
  const location   = document.getElementById('filter-location').value;
  const status     = document.getElementById('filter-status').value;
  const brand      = document.getElementById('filter-brand').value;
  const department = document.getElementById('filter-department').value;
  const costCenter = (document.getElementById('filter-cost-center') || {}).value || '';
  const assetType  = (document.getElementById('filter-asset-type') || {}).value || '';

  const byUser = viewMode() === 'user';
  const params = new URLSearchParams({ page, limit: byUser ? GROUP_PAGE : PAGE_SIZE, sort: (document.getElementById('sort-by') || {}).value || 'updated' });
  if (byUser) params.set('group', 'user');
  if (search)        params.set('search',     search);
  if (country)       params.set('country',    country);
  if (location)      params.set('location',   location);
  if (status)        params.set('status',     status);
  if (brand)         params.set('brand',      brand);
  if (department)    params.set('department', department);
  if (costCenter)    params.set('cost_center', costCenter);
  if (assetType)     params.set('asset_type', assetType);

  try {
    const result = await apiGet(`${API}?${params}`);
    assetBaseline = result.baseline || null;
    if (result.grouped) {
      renderGrouped(result);
      renderPagination(result.total, result.page, result.limit);
      const lbl = document.getElementById('total-label');
      if (lbl) lbl.textContent = `${result.totalAssets} asset${result.totalAssets !== 1 ? 's' : ''} · ${result.total} user${result.total !== 1 ? 's' : ''}`;
      return;
    }
    renderTable(result.data);
    renderPagination(result.total, result.page, result.limit);
    const lbl = document.getElementById('total-label');
    if (lbl) lbl.textContent = `${result.total} asset${result.total !== 1 ? 's' : ''}`;
  } catch (err) {
    console.error(err);
    showToast('Failed to load assets', 'error');
  }
}

let assetBaseline = null;   // first big load — rows from it get no New / Edited badge

function renderTable(rows) {
  const tbody = document.getElementById('assets-tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="12"><div class="empty-state">
      <svg width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/></svg>
      <p>No assets found.</p>
    </div></td></tr>`;
    return;
  }

  rows.forEach(a => invRows.set(String(a.id), a));
  tbody.innerHTML = rows.map(a => assetRowHtml(a)).join('');
}
const invRows = new Map();   // id → asset of the rows on screen (bulk actions, CSV)

// One asset row. `devHtml`: Intune / Entra status of the linked device (view by user).
function assetRowHtml(a, devHtml = '', extraClass = '') {
  return `
    <tr class="${a.ad_issue_reason ? 'row-adissue' : ((a.fields_locked || a.user_locked) ? 'row-locked' : '')} ${extraClass}" data-id="${a.id}">
      <td class="text-muted text-sm lk-idc">${canEdit() ? `<input type="checkbox" class="lk-sel" data-id="${a.id}" aria-label="Select asset ${a.id}">` : ''}${a.id}</td>
      <td class="when-cell">${whenCell(a.created_at, a.updated_at, assetBaseline)}</td>
      <td>${a.fields_locked ? '<span title="Locked — Serial/Brand/Asset Code frozen">🔒</span> ' : ''}${a.asset_s4
          ? `<code style="font-size:12px;color:var(--brand)" title="SAP S/4 asset code (main)">${esc(a.asset_s4)}</code><br><span class="text-muted" style="font-size:10.5px">ECC ${esc(a.asset_code) || '—'}</span>`
          : `<code style="font-size:12px;color:var(--brand)">${esc(a.asset_code) || '—'}</code>`}</td>
      <td>${a.asset_type ? `<span class="badge badge-office" style="font-size:10px">${esc(a.asset_type)}</span><br>` : ''}${esc(a.brand_model) || '—'}${descHint(a)}</td>
      <td class="text-muted text-sm">${esc(a.computer_no) || '—'}${devHtml}${(a.device_refs || []).map(r => `<div class="inv-diff" title="${hEsc(r.text)}">⚠ SAP description names ${hEsc(r.serial)} = Intune <b>${hEsc(r.device)}</b> (${hEsc(String(r.upn || '').split('@')[0])})</div>`).join('')}</td>
      <td><span class="badge badge-factory">${esc(a.country) || '—'}</span>${a.location ? `<div style="margin-top:3px">${locationBadge(a.location)}</div>` : ''}</td>
      <td class="truncate" title="${esc(a.department)}${a.cost_center_desc ? ' · ' + esc(a.cost_center_desc) : ''}">${esc(a.department) || '—'}${a.cost_center ? `<br><span class="text-muted" style="font-size:10.5px">CC ${esc(a.cost_center)}</span>` : ''}</td>
      <td>${a.user_locked ? '<span title="Locked — User/AD changed; IT admin unlocks via History Usage">🔒</span> ' : ''}${esc(a.user_name) || '—'}<div class="text-muted text-sm inv-ad">${adNameCell(a)}</div></td>
      <td class="text-muted text-sm">${esc(a.serial_no) || '—'}</td>
      <td class="text-sm" title="${a.purchase_date ? 'Purchased ' + esc(a.purchase_date) : 'No purchase date'}">${yearsInUse(a.purchase_date) || '—'}</td>
      <td>${a.status === 'Broken' && isLaptopType(a.asset_type) && canEdit()
        ? `<span class="inv-parts-link" role="button" tabindex="0" title="Check parts — which parts are broken / usable" onclick="invPartsCheck(${a.id})">${statusBadge(a.status)}<span class="inv-parts-hint">${partsHint(a.parts)}</span></span>`
        : statusBadge(a.status)}</td>
      <td>
        <div style="display:flex;gap:6px">
          <button class="btn btn-ghost btn-sm" onclick="onView(${a.id})" title="View">
            <svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
          </button>
          <button class="btn btn-ghost btn-sm" onclick="onEdit(${a.id})" title="Edit">
            <svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button class="btn btn-danger btn-sm" onclick="onDelete(${a.id}, ${jsArg(a.asset_code || a.brand_model)})" title="Delete">
            <svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
          </button>
        </div>
      </td>
    </tr>
  `;
}

// When the search only matched the SAP asset description, say so (e.g. it names another serial).
function descHint(a) {
  const q = (document.getElementById('search-input').value || '').trim().toLowerCase();
  if (!q || !a.asset_description || !a.asset_description.toLowerCase().includes(q)) return '';
  const visible = [a.serial_no, a.computer_no, a.brand_model, a.asset_code, a.asset_s4, a.user_name, a.ad_name, a.department]
    .some(v => String(v || '').toLowerCase().includes(q));
  return visible ? '' : `<div class="inv-diff" style="border-left-color:#6b7280;background:#f3f4f6;color:#374151" title="Matched in the SAP asset description">🔎 found in SAP description: ${hEsc(a.asset_description)}</div>`;
}

// ── View by user ──────────────────────────────────────────────────────────────
const GROUP_PAGE = 25;   // users per page
const viewMode = () => (document.getElementById('view-mode') || {}).value || 'user';
const hEsc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function daysAgo(t) {
  if (!t) return null;
  const d = new Date(String(t).replace(' ', 'T') + (/[zZ]$/.test(t) ? '' : 'Z'));
  return isNaN(d) ? null : Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}
const daysTxt = (n) => (n == null ? '—' : n === 0 ? 'today' : `${n} d`);
const daysColor = (n) => (n == null ? 'var(--muted)' : n > 90 ? '#dc2626' : n > 30 ? '#d97706' : 'var(--muted)');
const issuesOf = (d) => { try { return d.issues ? JSON.parse(d.issues) : []; } catch { return []; } };
const isComputerOs = (os) => /^(windows|mac)/i.test(os || '');
function complianceBadge(d) {
  const c = d.compliance || (d.is_compliant === 1 ? 'Compliant' : d.is_compliant === 0 ? 'Noncompliant' : '');
  if (!c) return '';
  const cls = /^compliant$/i.test(c) ? 'badge-active' : /noncompliant/i.test(c) ? 'badge-broken' : 'badge-retired';
  return `<span class="badge ${cls}" style="font-size:10px">${hEsc(c)}</span>`;
}
const SHORT_DIFF = { pc_no: 'Intune PC', serial: 'Intune serial', user: 'Intune user', brand: 'Intune brand', conflict: 'PC / serial on 2 assets', duplicate: 'Duplicate' };
// Device status shown under the asset's Computer No: compliance · last check-in · differences.
function deviceLine(d) {
  const n = daysAgo(d.last_checkin || d.last_sign_in);
  const iss = issuesOf(d).filter(i => i.code !== 'not_in_assets');
  return `<div class="inv-dev">${complianceBadge(d)} <span style="color:${daysColor(n)}" title="Days since the last Intune check-in (or Entra sign-in)">⟳ ${daysTxt(n)}</span>
    ${d.ownership && /personal/i.test(d.ownership) ? '<span class="badge badge-retired" style="font-size:10px">Personal</span>' : ''}
    ${iss.map(i => i.code === 'duplicate'
      ? `<div class="inv-diff" title="${hEsc(i.text)}">⚠ Same serial as #${hEsc(i.other)}${isITAdmin() ? ` <button class="btn btn-primary btn-sm" style="padding:1px 7px;font-size:10.5px" onclick="mergeAssets(${d.id}, ${Number(i.other)}, () => loadAssets(currentPage))">Merge</button>` : ''}</div>`
      : `<div class="inv-diff" title="${hEsc(i.text)} — Asset: ${hEsc(i.asset || '∅')} · Intune: ${hEsc(i.intune || '∅')}">⚠ ${SHORT_DIFF[i.code] || 'Differs'}: <b>${hEsc(i.intune || '∅')}</b></div>`).join('')}</div>`;
}
// A device of this user that is not linked to any of their assets.
function looseDeviceRow(d) {
  const computer = isComputerOs(d.os);
  const n = daysAgo(d.last_checkin || d.last_sign_in);
  const missing = issuesOf(d).some(i => i.code === 'not_in_assets');
  return `<tr class="inv-loose ${missing ? 'inv-missing' : ''}"><td></td><td colspan="11" class="text-sm">
    ${computer ? '💻' : '📱'} <b>${hEsc(d.name || '—')}</b> · ${hEsc([d.manufacturer, d.model].filter(Boolean).join(' ') || d.os || '')}
    ${d.serial_no ? ` · SN ${hEsc(d.serial_no)}` : ''} · ${hEsc(d.ownership || 'Entra only')}${d.managed_by ? ' · ' + hEsc(d.managed_by) : ''}
    ${complianceBadge(d)} <span style="color:${daysColor(n)}">⟳ ${daysTxt(n)}</span>
    ${missing ? ' <span class="badge badge-broken" style="font-size:10px">⚠ Not in Asset Inventory</span>' : ''}
    <a class="text-sm" style="margin-left:6px" href="/devices.html?search=${encodeURIComponent(d.name || d.serial_no || '')}">Open in Devices →</a></td></tr>`;
}
function renderGrouped(r) {
  const tbody = document.getElementById('assets-tbody');
  // Devices in Intune / Entra matching the search (name, serial, user) — who really has that machine.
  const hits = (r.deviceHits || []).length ? `<tr class="inv-hits"><td colspan="12">🔎 <b>In Intune / Entra:</b> ${r.deviceHits.map(h =>
      `<span class="inv-hit">${isComputerOs(h.os) ? '💻' : '📱'} <b>${hEsc(h.name || '—')}</b> · SN ${hEsc(h.serial || '—')} · ${hEsc(h.model || '')} · used by <b>${hEsc(h.user || '—')}</b>`
      + ` · ${h.asset_id ? `asset #${h.asset_id}` : '<span style="color:#dc2626">not in Asset Inventory</span>'}`
      + ` <a href="/devices.html?search=${encodeURIComponent(h.name || h.serial || '')}">open →</a></span>`).join('')}</td></tr>` : '';
  if (!r.groups.length) { tbody.innerHTML = hits + '<tr><td colspan="12"><div class="empty-state"><p>No assets found.</p></div></td></tr>'; return; }
  r.groups.forEach(g => g.assets.forEach(a => invRows.set(String(a.id), a)));
  tbody.innerHTML = hits + r.groups.map(g => {
    const p = g.person;
    const linked = new Map();
    g.devices.forEach(d => { if (d.asset_id) { if (!linked.has(d.asset_id)) linked.set(d.asset_id, []); linked.get(d.asset_id).push(d); } });
    const loose = g.devices.filter(d => !d.asset_id || !g.assets.some(a => a.id === d.asset_id));
    // Seen once per device: phones of the same name can appear twice (Intune + Entra) — keep one.
    const seen = new Set();
    const looseUnique = loose.filter(d => { const k = (d.name || '') + '|' + (d.serial_no || ''); if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => (isComputerOs(b.os) - isComputerOs(a.os)));
    const toCheck = g.devices.filter(d => issuesOf(d).length).length;
    const pcs = g.devices.filter(d => isComputerOs(d.os)).length, mobiles = g.devices.length - pcs;
    const email = p && p.email ? (() => { const at = p.email.indexOf('@'); return at > 0 ? `<b>${hEsc(p.email.slice(0, at))}</b>${hEsc(p.email.slice(at))}` : hEsc(p.email); })() : '';
    const logon = p && p.ad_seen_at ? (p.ad_never_logon ? 'never' : daysTxt(daysAgo(p.ad_last_logon))) : '';
    const head = g.key.startsWith('none') ? `<b>No user assigned</b>${g.assets[0] && g.assets[0].status ? ` <span class="text-muted">· ${hEsc(g.assets[0].status)}</span>` : ''}`
      : `<b>${hEsc(g.label || g.key.replace(/^\w+:/, ''))}</b>${email ? ` <span class="text-muted">· ${email}</span>` : ` <span class="text-muted">· ${hEsc(g.key.replace(/^\w+:/, ''))}</span>`}
         ${p && (p.position || p.department) ? ` <span class="inv-pos" title="Position${p.department ? ' · Department' : ''} (User Inventory)">· ${hEsc(p.position || '')}${p.position && p.department ? ' — ' : ''}${p.department ? hEsc(p.department) : ''}</span>` : ''}
         ${p ? '' : ' <span class="badge badge-retired" style="font-size:10px" title="No person with this AD Name in User Inventory">not in User Inventory</span>'}
         ${p && p.status && p.status !== 'Active' ? ` <span class="badge badge-broken" style="font-size:10px">${hEsc(p.status === 'pending delete' ? 'Confirmed Delete' : p.status === 'jira ticket' ? 'Deleted Jira ticket' : p.status === 'deleted' ? 'Deleted' : p.status)}</span>` : ''}`;
    const meta = [`${g.assets.length} asset${g.assets.length !== 1 ? 's' : ''}`,
      g.devices.length ? `💻 ${pcs} · 📱 ${mobiles} in Intune / Entra` : (r.deviceCheckLast ? 'no Intune / Entra devices' : ''),
      logon ? `AD logon <b style="color:${daysColor(logon === 'never' ? 999 : daysAgo(p.ad_last_logon))}">${logon}</b>` : '',
      p && p.ad_manager ? `↑ ${hEsc(p.ad_manager)}` : '',
      toCheck ? `<span class="badge badge-broken" style="font-size:10px">⚠ ${toCheck} to check</span>` : ''].filter(Boolean).join(' · ');
    // One block per user: gap · header · their assets · "other devices" section.
    return `<tr class="inv-gap"><td colspan="12"></td></tr>`
      + `<tr class="inv-group"><td colspan="12">${head}<span class="inv-group-meta">${meta}</span></td></tr>`
      + g.assets.map(a => assetRowHtml(a, (linked.get(a.id) || []).map(deviceLine).join(''), 'inv-in-group')).join('')
      + (looseUnique.length ? `<tr class="inv-loose inv-loose-head"><td></td><td colspan="11">Other devices of this user in Intune / Entra (${looseUnique.length})</td></tr>` : '')
      + looseUnique.map(looseDeviceRow).join('');
  }).join('') + '<tr class="inv-gap"><td colspan="12"></td></tr>';
}

// Years in use = Purchase Date (YYYY-MM-DD) → today, e.g. "4.3 yrs". '' when no valid date.
function yearsInUse(purchaseDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(purchaseDate || '');
  if (!m) return '';
  const bought = new Date(+m[1], +m[2] - 1, +m[3]);
  const years = (Date.now() - bought.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
  if (isNaN(years) || years < 0) return '';
  return `${years.toFixed(1)} yrs`;
}

function esc(str) { return htmlEsc(str == null ? '' : str); }

// AD Name cell — when the "Missing AD & Asset" filter is on, show WHY it's flagged.
function adNameCell(a) {
  if (a.ad_issue_reason === 'missing') {
    return '<span class="badge badge-broken" title="Active asset with no AD Name — add it">⚠ missing AD</span>';
  }
  if (a.ad_issue_reason === 'unmatched') {
    return `<span class="badge badge-retired" title="This AD Name is not found in User Inventory (no matching email before @hayat.com.tr)">⚠ ${esc(a.ad_name)} — no user</span>`;
  }
  return esc(a.ad_name) || '<span style="color:var(--broken)">—</span>';
}

function renderPagination(total, page, limit) {
  const totalPages = Math.ceil(total / limit);
  const info = document.getElementById('page-info');
  const from = Math.min((page - 1) * limit + 1, total);
  const to   = Math.min(page * limit, total);
  if (info) info.textContent = total ? `Showing ${from}–${to} of ${total}` : '';

  const el = document.getElementById('pagination');
  if (!el || totalPages <= 1) { if (el) el.innerHTML = ''; return; }

  let html = '';
  const prev = page > 1;
  const next = page < totalPages;
  html += `<button class="page-btn" ${prev ? '' : 'disabled'} onclick="loadAssets(${page - 1})">‹</button>`;

  // Show max 7 page buttons
  const range = pagRange(page, totalPages);
  range.forEach(p => {
    if (p === '…') {
      html += `<span class="page-btn" style="cursor:default;border:none">…</span>`;
    } else {
      html += `<button class="page-btn ${p === page ? 'active' : ''}" onclick="loadAssets(${p})">${p}</button>`;
    }
  });
  html += `<button class="page-btn" ${next ? '' : 'disabled'} onclick="loadAssets(${page + 1})">›</button>`;
  el.innerHTML = html;
}

function pagRange(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1,2,3,4,5,'…',total];
  if (current >= total - 3) return [1,'…',total-4,total-3,total-2,total-1,total];
  return [1,'…',current-1,current,current+1,'…',total];
}

// ── View detail ───────────────────────────────────────────────────────────────
async function onView(id) {
  try {
    const a = await apiGet(`${API}/${id}`);
    viewAsset = a;

    const fields = [
      ['Asset S4 (main)', a.asset_s4],
      ['Asset Code (ECC)', a.asset_code],
      ['Cost Center',   a.cost_center ? `${a.cost_center}${a.cost_center_desc ? ' — ' + a.cost_center_desc : ''}` : ''],
      ['ECC CC',        a.ecc_cc],
      ['Asset Description', a.asset_description],
      ['SAP Description', a.sap_description],
      ['SAP Cost Center', a.sap_cost_center],
      ['SAP (accounting)', a.sap_synced_at ? `bought ${a.sap_purchase_date || '—'} · ${a.sap_currency || ''}${a.sap_quantity > 1 ? ` · quantity ${a.sap_quantity}` : ''} · from the accounting file of ${String(a.sap_synced_at).slice(0, 10)}` : ''],
      ['Asset Type',    a.asset_type],
      ['Brand / Model', a.brand_model],
      ['Country',       a.country],
      ['Location',      locationBadge(a.location)],
      ['Status',        statusBadge(a.status)],
      ['Department',    a.department],
      ['Computer No',   a.computer_no],
      ['Serial #',      a.serial_no],
      ['M&K',           a.mk],
      ['User Name',     a.user_name],
      ['AD Name',       a.ad_name],
      ['Date Assigned', a.date_assigned],
      ['Purchase Date', a.purchase_date],
      ['Years in Use',  yearsInUse(a.purchase_date)],
      ['Warranty',      (warrantyBadge(a.warranty_expiry) || esc(a.warranty_expiry)) + (a.warranty_source === 'estimated' ? ' <span class="text-muted text-sm" title="Purchase date + the model\'s warranty years (📚 Models)">estimated</span>' : a.warranty_source === 'vendor' ? ' <span class="text-muted text-sm" title="From the vendor\'s warranty file">vendor</span>' : '')],
      ['Vendor',        a.vendor],
      ['Cost',          a.cost],
      ['Book value',    bookValueHtml(a.depreciation)],
      ['PO Number',     a.po_number],
      ['History Usage', a.history_usage],
      ['Remark',        a.remark],
    ];

    document.getElementById('view-body').innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
        ${fields.map(([label, val]) => `
          <div>
            <div class="form-label" style="margin-bottom:3px">${label}</div>
            <div style="font-size:13.5px;white-space:pre-line">${val ? (label === 'Status' || label === 'Warranty' || label === 'Location' || label === 'Book value' ? val : esc(val)) : '<span class="text-muted">—</span>'}</div>
          </div>
        `).join('')}
      </div>
      <div style="margin-top:22px;border-top:1px solid var(--border);padding-top:16px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
          <strong style="font-size:13.5px">✍ Handover &amp; return</strong>
          <span class="text-muted text-sm">signed records (PDF) kept on the asset</span>
          <span style="flex:1"></span>
          ${canEdit() ? `${a.user_name || a.ad_name ? `<button class="btn btn-sm btn-return" onclick="custodyReturn(window._viewAsset, () => onView(${a.id}))">↩ Return</button>` : ''}
          ${a.status !== 'Broken' ? `<button class="btn btn-ghost btn-sm" onclick="custodyHandover(window._viewAsset, () => onView(${a.id}))">✍ Hand over</button>` : ''}` : ''}
          <a class="btn btn-ghost btn-sm" href="/labels.html?ids=${a.id}" target="_blank" rel="noopener">🏷 QR label</a>
        </div>
        <div id="cus-docs" class="text-muted text-sm">Loading…</div>
        <div id="qr-hist"></div>
      </div>
      ${typeof Lifecycle !== 'undefined' ? Lifecycle.assetBox(a) : ''}
      <details class="tl-box" style="margin-top:22px;border-top:1px solid var(--border);padding-top:16px" ontoggle="if(this.open&&!this.dataset.l){this.dataset.l=1;AssetTimeline.html(${a.id}).then(h=>{document.getElementById('asset-tl').innerHTML=h})}">
        <summary style="cursor:pointer"><strong style="font-size:13.5px">🕑 Timeline</strong> <span class="text-muted text-sm">bought, holders, handovers, repairs, scans — everything that happened to this asset</span></summary>
        <div id="asset-tl" class="text-muted text-sm" style="margin-top:10px">Loading…</div>
      </details>
      <div style="margin-top:22px;border-top:1px solid var(--border);padding-top:16px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
          <strong style="font-size:13.5px">🔧 Maintenance &amp; Repairs</strong>
          <span class="text-muted text-sm" id="maint-count"></span>
        </div>
        <div class="maint-edit" style="margin-bottom:12px">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <select class="form-control" id="maint-type" style="max-width:120px">
              <option value="repair">Repair</option>
              <option value="service">Service</option>
              <option value="upgrade">Upgrade</option>
            </select>
            <input class="form-control" id="maint-desc" placeholder="What happened / what was done" style="flex:1;min-width:160px">
            <input class="form-control" id="maint-vendor" placeholder="Vendor" style="max-width:120px">
            <input class="form-control" id="maint-cost" placeholder="Cost" style="max-width:90px">
            <button class="btn btn-primary btn-sm" onclick="onAddRepair()">Add</button>
          </div>
        </div>
        <div id="maint-list" class="text-muted text-sm">Loading…</div>
      </div>
    `;
    document.getElementById('view-overlay').classList.add('open');
    window._viewAsset = a;
    if (typeof Lifecycle !== 'undefined') Lifecycle.wireBox(a, () => onView(a.id));
    custodyDocsHtml(a.id).then(h => { const el = document.getElementById('cus-docs'); if (el) el.innerHTML = h; });
    qrHistoryHtml(a.id).then(h => { const el = document.getElementById('qr-hist'); if (el) el.innerHTML = h; });
    loadMaintenance(id);
  } catch (err) {
    showToast('Failed to load asset', 'error');
  }
}

// ── Maintenance history (inside the asset detail modal) ─────────────────────────
const MAINT_BADGE = { open: 'badge-broken', in_progress: 'badge-retired', done: 'badge-active' };
const maintLabel = (s) => ({ open: 'Open', in_progress: 'In progress', done: 'Done' }[s] || s);
const escHtml = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function loadMaintenance(assetId) {
  const box = document.getElementById('maint-list');
  if (!box) return;
  try {
    const rows = await apiGet(`/api/maintenance/by/asset/${assetId}`);
    const cnt = document.getElementById('maint-count');
    if (cnt) cnt.textContent = rows.length ? `${rows.length} record(s)` : '';
    if (!rows.length) { box.innerHTML = '<span class="text-muted text-sm">No maintenance recorded.</span>'; return; }
    box.innerHTML = rows.map(m => `
      <div style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--border)">
        <div style="flex:1">
          <div style="font-size:13px"><strong>${maintLabel(m.status)}</strong> · ${escHtml(m.type)} — ${escHtml(m.description)}</div>
          <div class="text-muted text-sm">${escHtml(m.reported_at)}${m.vendor ? ' · ' + escHtml(m.vendor) : ''}${m.cost ? ' · ' + escHtml(m.cost) : ''}${m.reported_by ? ' · by ' + escHtml(m.reported_by) : ''}</div>
        </div>
        <span class="badge ${MAINT_BADGE[m.status] || ''}">${maintLabel(m.status)}</span>
        <select class="form-control maint-edit" style="max-width:130px;padding:4px 8px" onchange="onRepairStatus(${m.id}, this.value)">
          ${['open','in_progress','done'].map(s => `<option value="${s}" ${s === m.status ? 'selected' : ''}>${maintLabel(s)}</option>`).join('')}
        </select>
      </div>
    `).join('');
  } catch (e) {
    box.innerHTML = '<span class="text-muted text-sm">Failed to load maintenance.</span>';
  }
}

async function onAddRepair() {
  if (!viewAsset) return;
  const description = document.getElementById('maint-desc').value.trim();
  if (!description) { showToast('Enter a description', 'error'); return; }
  try {
    await apiPost('/api/maintenance', {
      asset_id:    viewAsset.id,
      type:        document.getElementById('maint-type').value,
      description,
      vendor:      document.getElementById('maint-vendor').value.trim(),
      cost:        document.getElementById('maint-cost').value.trim(),
    });
    showToast('Maintenance logged');
    document.getElementById('maint-desc').value = '';
    document.getElementById('maint-vendor').value = '';
    document.getElementById('maint-cost').value = '';
    loadMaintenance(viewAsset.id);
  } catch (e) { showToast('Failed to log maintenance', 'error'); }
}

async function onRepairStatus(id, status) {
  try {
    await apiPut(`/api/maintenance/${id}`, { status });
    showToast('Updated');
    loadMaintenance(viewAsset.id);
  } catch (e) { showToast('Update failed', 'error'); }
}

// ── Edit ──────────────────────────────────────────────────────────────────────
// History Usage is an append-only audit log: read-only for everyone except admin.
const HISTORY_OWNER = 'viet';   // only this account may edit the history log
function applyHistoryLock() {
  const hu = document.getElementById('f-history_usage');
  if (!hu) return;
  const canEdit = window.CURRENT_USER && window.CURRENT_USER.username === HISTORY_OWNER;
  hu.readOnly = !canEdit;
  hu.title = canEdit ? '' : 'Recorded automatically — locked.';
  hu.style.background = canEdit ? '' : '#f3f4f6';
}

async function onEdit(id) {
  try {
    const a = await apiGet(`${API}/${id}`);
    const pp = parsePartsJson(a.parts);
    editOrig = { status: a.status, parts: pp, checked: !!(pp.total || PC_PARTS.some(([k]) => pp[k])) };
    setFormData(a);
    sapBox(a);
    applyHistoryLock();
    applyFieldLock(a);
    editMode = true;
    // Show the "Print Delivery Form" button (edit mode only — needs a saved asset).
    const pb = document.getElementById('modal-print');
    if (pb) { pb.style.display = ''; pb.dataset.id = id; }
    const cb = document.getElementById('modal-custody');
    if (cb) { cb.style.display = ''; cb.dataset.id = id; }
    openModal('Edit Asset');
  } catch (err) {
    showToast('Failed to load asset', 'error');
  }
}

// What SAP says (Assets → SAP mapping, the accounting file) — read only, shown under Asset Description.
function sapBox(a) {
  const box = document.getElementById('f-sap-box'); if (!box) return;
  box.hidden = !(a && a.sap_synced_at);
  box.innerHTML = box.hidden ? '' : `<div class="sap-box"><b>SAP (accounting file ${esc(String(a.sap_synced_at).slice(0, 10))})</b>
    <div>Description: <b>${esc(a.sap_description) || '—'}</b></div>
    <div>Cost Center: <b>${esc(a.sap_cost_center) || '—'}</b>${a.cost_center && a.sap_cost_center && a.cost_center !== a.sap_cost_center ? ' <span class="badge badge-retired">≠ Cost Center above</span>' : ''}
      · bought <b>${esc(a.sap_purchase_date) || '—'}</b> · ${esc(a.sap_currency)}${a.sap_quantity > 1 ? ` · quantity <b>${a.sap_quantity}</b>` : ''}</div></div>`;
}

// Serial / Brand-Model / Asset Code are protected: only IT can edit them, and once
// edited the record locks until an IT admin unlocks. Gate the form accordingly.
const PROTECTED_FIELDS = ['serial_no', 'brand_model', 'asset_code'];
function applyFieldLock(a) {
  const banner = document.getElementById('lock-banner');
  const unlockBtn = document.getElementById('modal-unlock');
  const it = isIT();
  const itAdmin = isITAdmin();
  const isNew = !a || !a.id;
  const locked = !isNew && !!a.fields_locked;

  PROTECTED_FIELDS.forEach((f) => {
    const el = document.getElementById('f-' + f);
    if (!el) return;
    let ro = false, title = '';
    if (isNew) { ro = false; }                       // creating a new asset — fields open
    else if (!it) { ro = true; title = 'Only IT members can edit this field.'; }
    else if (locked) { ro = true; title = 'Locked — an IT admin must unlock before editing.'; }
    el.readOnly = ro;
    el.style.background = ro ? '#f3f4f6' : '';
    el.title = title;
  });

  if (banner) {
    if (locked) {
      banner.className = 'lock-banner';
      banner.style.display = '';
      banner.innerHTML = '🔒 <span><strong>Serial, Brand/Model and Asset Code are locked.</strong> '
        + (itAdmin ? 'Use “🔓 Unlock fields” below to edit them.' : 'Ask an IT admin to unlock.') + '</span>';
    } else if (it && !isNew) {
      banner.className = 'lock-banner is-open';
      banner.style.display = '';
      banner.innerHTML = itAdmin
        ? '🔓 <span>Editing Serial, Brand/Model or Asset Code will <strong>lock this record</strong> — this applies to you too. As an IT admin you can unlock it again afterwards.</span>'
        : '🔓 <span>Editing Serial, Brand/Model or Asset Code will <strong>lock this record</strong> (an IT admin can unlock it later).</span>';
    } else {
      banner.style.display = 'none';
    }
  }
  if (unlockBtn) {
    if (locked && itAdmin) { unlockBtn.style.display = ''; unlockBtn.dataset.id = a.id; }
    else { unlockBtn.style.display = 'none'; delete unlockBtn.dataset.id; }
  }

  // Holder lock — User Name / AD Name freeze after a reassignment; unlocked by an
  // IT admin via the 🕓 History Usage button (not from this form).
  const userLocked = !isNew && !!a.user_locked;
  ['user_name', 'ad_name'].forEach((f) => {
    const el = document.getElementById('f-' + f);
    if (!el) return;
    el.readOnly = userLocked;
    el.style.background = userLocked ? '#f3f4f6' : '';
    el.title = userLocked ? 'Locked — User Name / AD Name changed. An IT admin unlocks via 🕓 History Usage.' : '';
  });
  if (banner && userLocked) {
    const note = '🔒 <span><strong>User Name / AD Name are locked</strong> (holder changed). '
      + (itAdmin ? `<button type="button" class="btn btn-ghost btn-sm" style="margin-left:6px" onclick="unlockHolderInForm(${a.id})">🔓 Unlock now</button>` : 'An IT admin can unlock via 🕓 History Usage.') + '</span>';
    if (banner.style.display === 'none') {
      banner.className = 'lock-banner'; banner.style.display = ''; banner.innerHTML = note;
    } else {
      banner.innerHTML += '<br>' + note;
    }
  }

  // Model lock — when the model is locked (Dashboard → Top Models), Asset Type,
  // Brand/Model and Serial are frozen for everyone until an IT admin unlocks it.
  const modelLocked = !isNew && !!a.model_locked;
  ['asset_type', 'brand_model', 'serial_no'].forEach((f) => {
    const el = document.getElementById('f-' + f);
    if (!el) return;
    if (modelLocked) {
      el.readOnly = true; el.style.background = '#f3f4f6';
      el.title = 'Locked — this model is locked from edits/deletion. An IT admin unlocks it in Dashboard → Top Models.';
    }
  });
  if (banner && modelLocked) {
    const note = '🔒 <span><strong>Model locked</strong> — Asset Type, Brand/Model and Serial can’t be changed. An IT admin unlocks it in Dashboard → Top Models.</span>';
    if (banner.style.display === 'none') {
      banner.className = 'lock-banner'; banner.style.display = ''; banner.innerHTML = note;
    } else {
      banner.innerHTML += '<br>' + note;
    }
  }
}

// ── Cost-center linkage in the edit form ──────────────────────────────────────
// Department, Cost Center, ECC CC and Cost Center Description are 1:1 related, so
// changing one fills the others. Programmatic setFormData() won't trigger these.
function setF(id, val) { const el = document.getElementById(id); if (el) el.value = val == null ? '' : val; }
function ensureDeptOption(value) {
  const sel = document.getElementById('f-department');
  if (!sel || sel.tagName !== 'SELECT' || !value) return;
  if (![...sel.options].some(o => o.value === value)) {
    const opt = document.createElement('option');
    opt.value = value; opt.textContent = value;
    sel.insertBefore(opt, sel.lastElementChild);   // before the "New…" option
  }
}
function linkFromDepartment() {
  const dept = (document.getElementById('f-department') || {}).value || '';
  const cc = CC_BY_DESC[dept.trim().toLowerCase()];
  if (!cc) return;                                  // unmapped dept → leave others as-is
  setF('f-cost_center', cc.code);
  setF('f-ecc_cc', cc.ecc);
  setF('f-cost_center_desc', cc.descr);
}
function linkFromCostCenter() {
  const code = (document.getElementById('f-cost_center') || {}).value || '';
  const cc = CC_BY_CODE[code.trim().toLowerCase()];
  if (!cc) return;
  setF('f-ecc_cc', cc.ecc);
  setF('f-cost_center_desc', cc.descr);
  ensureDeptOption(cc.descr);
  setF('f-department', cc.descr);
}

// Refresh the model (brand) filter options to match the other filters (country, site, status, type, department,
// cost center): only models the list can show, with their count.
async function refreshBrandOptions() {
  const sel = document.getElementById('filter-brand');
  if (!sel) return;
  const v = (id) => (document.getElementById(id) || {}).value || '';
  const cur = sel.value;
  const params = new URLSearchParams();
  for (const [q, id] of [['asset_type', 'filter-asset-type'], ['country', 'filter-country'], ['location', 'filter-location'],
    ['status', 'filter-status'], ['department', 'filter-department'], ['cost_center', 'filter-cost-center']]) if (v(id)) params.set(q, v(id));
  try {
    const { brands, brandCounts } = await apiGet('/api/assets/filters?' + params.toString());
    sel.innerHTML = '<option value="">All Models</option>' +
      (brands || []).map(b => `<option value="${esc(b)}">${esc(b)}${brandCounts && brandCounts[b] != null ? ` (${brandCounts[b]})` : ''}</option>`).join('');
    sel.value = (cur && (brands || []).includes(cur)) ? cur : '';   // keep selection if still valid
  } catch (e) { /* leave as-is */ }
}

// Open the HQ Custody Agreement (printable form → Print / Save as PDF) in a new tab.
function printCustodyForm(id) {
  if (!id) return;
  window.open(`/custody-form.html?id=${encodeURIComponent(id)}`, '_blank');
}

// Download the pre-filled Delivery-Acceptance form (.xlsx) for printing & signature.
function printDeliveryForm(id) {
  if (!id) return;
  const a = document.createElement('a');
  a.href = `${API}/${id}/delivery-form`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('Downloading delivery form…');
}

// Lock the history field when opening the Add modal too (runs after app.js).
document.addEventListener('DOMContentLoaded', () => {
  ['btn-add-top', 'nav-add'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', () => setTimeout(applyHistoryLock, 0));
  });
});

// ── Delete ────────────────────────────────────────────────────────────────────
function onDelete(id, label) {
  deleteTargetId = id;
  document.getElementById('del-label').textContent = label;
  document.getElementById('del-overlay').classList.add('open');
}

// ── Init ──────────────────────────────────────────────────────────────────────
// Apply filters passed via the URL (e.g. from the dashboard cards):
//   ?status=Broken   ?location=Factory   ?search=Lenovo T490
function applyUrlFilters() {
  const p = new URLSearchParams(window.location.search);
  const status = p.get('status') || '';
  const location = p.get('location') || '';
  const search = p.get('search') || '';
  const brand = p.get('brand') || '';
  const department = p.get('department') || '';
  const country = p.get('country') || '';
  const costCenter = p.get('cost_center') || '';
  const assetType = p.get('asset_type') || '';
  if (status)     document.getElementById('filter-status').value = status;
  if (location)   document.getElementById('filter-location').value = location;
  if (search)     document.getElementById('search-input').value = search;
  if (brand)      document.getElementById('filter-brand').value = brand;
  if (department) document.getElementById('filter-department').value = department;
  if (country)    document.getElementById('filter-country').value = country;
  if (costCenter) { const el = document.getElementById('filter-cost-center'); if (el) el.value = costCenter; }
  if (assetType)  { const el = document.getElementById('filter-asset-type'); if (el) el.value = assetType; }
  // Needs Attention links (e.g. from the Dashboard) open the panel with the same country / site / type.
  const naInitial = { country: country || null, site: location, type: assetType };
  // ?view=<id> (global search, links) → open that asset's detail.
  if (Number(p.get('view'))) onView(Number(p.get('view')));
  if (p.get('incomplete'))    openNeedsAttention('missing', naInitial);
  else if (p.get('ad_issue')) openNeedsAttention('ad', naInitial);
}

// ── Needs Attention panel — same look as the Dashboard (country tabs, site, type, fill in place) ──
let naPanel = null;
let naMode = '';
function openNeedsAttention(mode, initial) {
  if (naMode === mode) { closeNeedsAttention(); return; }
  naMode = mode;
  const root = document.getElementById('na-root');
  root.style.display = '';
  document.getElementById('inv-card').style.display = 'none';
  naPanel = NeedsAttention({
    root, mode, initial, maxHeight: 640,
    onDetails: (id) => onEdit(id),
    onSaved: () => { if (typeof loadSummary === 'function') loadSummary(); },
    onClose: closeNeedsAttention,
  });
  setIncompleteButton(mode === 'missing');
  setAdIssueButton(mode === 'ad');
}
function closeNeedsAttention() {
  naMode = ''; naPanel = null;
  const root = document.getElementById('na-root');
  root.style.display = 'none'; root.innerHTML = '';
  document.getElementById('inv-card').style.display = '';
  setIncompleteButton(false);
  setAdIssueButton(false);
  loadAssets(currentPage);
}

// Visual state of the "Needs Attention" toggle button.
function setIncompleteButton(active) {
  const btn = document.getElementById('btn-incomplete');
  if (!btn) return;
  btn.classList.toggle('btn-primary', active);
  btn.classList.toggle('btn-ghost', !active);
}
function setAdIssueButton(active) {
  const btn = document.getElementById('btn-adaudit');
  if (!btn) return;
  btn.classList.toggle('btn-primary', active);
  btn.classList.toggle('btn-ghost', !active);
}

// ── Phase 3 list pattern (js/listkit.js): view tabs, saved views, bulk actions ─────────────────────────────
function initListKit() {
  // Tabs "By user | List" drive the (hidden) view-mode select.
  const vm = document.getElementById('view-mode');
  const tabs = [...document.querySelectorAll('.lk-tablist [data-vm]')];
  const mark = () => tabs.forEach(t => { const on = t.dataset.vm === vm.value; t.classList.toggle('on', on); t.setAttribute('aria-selected', String(on)); });
  tabs.forEach(t => t.addEventListener('click', () => { if (vm.value === t.dataset.vm) return; vm.value = t.dataset.vm; vm.dispatchEvent(new Event('change')); mark(); }));
  setTimeout(mark, 0);

  ListKit.savedViews({
    key: 'assets', mount: '#inv-views',
    fields: ['search-input', 'filter-country', 'filter-location', 'filter-status', 'filter-asset-type', 'filter-department', 'filter-cost-center', 'sort-by', 'view-mode'],
    get: () => ({ brand: document.getElementById('filter-brand').value }),
    set: async (x, f) => { await refreshBrandOptions(); document.getElementById('filter-brand').value = (x && x.brand) || ''; if (f['filter-country'] !== undefined && window.Shell) Shell.setScope(f['filter-country']); mark(); },
    apply: () => loadAssets(1),
  });

  // Bulk actions need to know the account (editors / admins only) — wait for it.
  const t = setInterval(() => { if (!window.CURRENT_USER) return; clearInterval(t); initBulk(); }, 100);
}
function initBulk() {
  if (!canEdit()) { const all = document.getElementById('inv-all'); if (all) all.remove(); return; }
  // Rows drawn before the account was known have no checkboxes yet.
  if (document.querySelector('#assets-tbody tr[data-id]') && !document.querySelector('#assets-tbody .lk-sel')) loadAssets(currentPage);
  // Change many assets at once: each is loaded and saved through the normal edit (same locks, history lines, stock flow).
  const setField = (field, value) => async (id) => {
    const a = await apiGet(`${API}/${id}`);
    if (String(a[field] || '') === value) return;
    await apiPut(`${API}/${id}`, { ...a, [field]: value });
  };
  const bulk = ListKit.bulk({
    tbody: '#assets-tbody', all: '#inv-all', noun: 'asset',
    actions: [
      { label: 'Set status…', run: async (ids) => { const v = await ListKit.choose(`Status for ${ids.length} asset(s)`, ['Active', 'Broken', 'Stock'], 'Saved like a normal edit: a history line is added to each asset.'); if (!v) return; await ListKit.each(ids, setField('status', v), `Status → ${v}`); bulk.clear(); loadAssets(currentPage); loadSummary(); } },
      { label: 'Set site…', run: async (ids) => { const v = await ListKit.choose(`Site for ${ids.length} asset(s)`, ['Office', 'Factory'], 'Vietnam only — assets in other countries keep no site.'); if (!v) return; await ListKit.each(ids, setField('location', v), `Site → ${v}`); bulk.clear(); loadAssets(currentPage); } },
      { label: 'Export CSV', run: async (ids) => {
        const rows = ids.map(id => invRows.get(String(id))).filter(Boolean);
        ListKit.csv(`assets-${new Date().toISOString().slice(0, 10)}.csv`, rows, [['#', r => r.id], ['Asset code', r => r.asset_code], ['Asset S4', r => r.asset_s4], ['Type', r => r.asset_type], ['Brand / Model', r => r.brand_model],
          ['Serial', r => r.serial_no], ['Computer no', r => r.computer_no], ['Country', r => r.country], ['Site', r => r.location], ['Department', r => r.department], ['Cost center', r => r.cost_center],
          ['User', r => r.user_name], ['AD name', r => r.ad_name], ['Status', r => r.status], ['Purchase date', r => r.purchase_date], ['Warranty', r => r.warranty_expiry]]);
      } },
    ],
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initListKit();
  // Load dropdown options first, then apply any URL filters and load the table.
  loadFilters().then(async () => {
    applyUrlFilters();
    // Fresh landing (no URL filters) → default the view to Asset Type "Laptop".
    if (!window.location.search) {
      const at = document.getElementById('filter-asset-type');
      if (at && [...at.options].some(o => o.value === 'Laptop')) at.value = 'Laptop';
    }
    await refreshBrandOptions();   // models of the country / type / … chosen now (also from the URL or the top-bar country)
    loadAssets();
    const editId = new URLSearchParams(window.location.search).get('edit');
    if (editId) onEdit(editId);
  });
  if (typeof loadAlertButton === 'function') loadAlertButton('alert-btn-slot', 'asset');
  loadSummary();

  // Search & filter with debounce
  let debounce;
  document.getElementById('search-input').addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => loadAssets(1), 320);
  });
  // Location (Office / Factory) only exists in Vietnam — hide that filter for Thailand / Malaysia.
  const syncLocationFilter = () => {
    const c = document.getElementById('filter-country').value || mySingleCountry() || '';
    const lf = document.getElementById('filter-location');
    const applies = locationApplies(c);
    lf.style.display = applies ? '' : 'none';
    if (!applies) lf.value = '';
  };
  syncLocationFilter();
  // These also narrow the Model list (refreshBrandOptions) before the list reloads.
  document.getElementById('filter-country').addEventListener('change',    async () => { syncLocationFilter(); await refreshBrandOptions(); loadAssets(1); });
  document.getElementById('filter-location').addEventListener('change',   async () => { await refreshBrandOptions(); loadAssets(1); });
  document.getElementById('sort-by').addEventListener('change',           () => loadAssets(1));
  const vm = document.getElementById('view-mode');
  if (vm) {
    try { vm.value = localStorage.getItem('assetViewMode') || 'user'; } catch { /* ignore */ }
    vm.addEventListener('change', () => { try { localStorage.setItem('assetViewMode', vm.value); } catch { /* ignore */ } loadAssets(1); });
  }
  document.getElementById('filter-status').addEventListener('change',     async () => { await refreshBrandOptions(); loadAssets(1); });
  document.getElementById('filter-brand').addEventListener('change',      () => loadAssets(1));
  document.getElementById('filter-department').addEventListener('change', async () => { await refreshBrandOptions(); loadAssets(1); });
  const ccFilter = document.getElementById('filter-cost-center');
  if (ccFilter) ccFilter.addEventListener('change', async () => { await refreshBrandOptions(); loadAssets(1); });
  const atFilter = document.getElementById('filter-asset-type');
  if (atFilter) atFilter.addEventListener('change', async () => { await refreshBrandOptions(); loadAssets(1); });

  // Edit-form linkage: Department ⇄ Cost Center ⇄ ECC CC ⇄ Cost Center Description.
  const fDept = document.getElementById('f-department');
  if (fDept) fDept.addEventListener('change', linkFromDepartment);
  const fCC = document.getElementById('f-cost_center');
  if (fCC) fCC.addEventListener('change', linkFromCostCenter);

  // "Needs Attention — Missing Info" → open the Needs Attention panel
  document.getElementById('btn-incomplete').addEventListener('click', () => openNeedsAttention('missing'));

  // "History Usage" — opens pending-SAP modal
  document.getElementById('btn-history').addEventListener('click', openHistory);
  document.getElementById('history-close').addEventListener('click', () =>
    document.getElementById('history-overlay').classList.remove('open'));

  // "Missing AD & Asset" → open the Needs Attention panel (AD mode)
  document.getElementById('btn-adaudit').addEventListener('click', () => openNeedsAttention('ad'));

  // Reset
  document.getElementById('btn-reset').addEventListener('click', () => {
    document.getElementById('search-input').value = '';
    document.getElementById('filter-country').value = '';
    document.getElementById('filter-location').value = '';
    document.getElementById('filter-status').value = '';
    document.getElementById('filter-brand').value = '';
    document.getElementById('filter-department').value = '';
    const ccr = document.getElementById('filter-cost-center'); if (ccr) ccr.value = '';
    const atr = document.getElementById('filter-asset-type'); if (atr) atr.value = '';
    document.getElementById('sort-by').value = 'updated';
    if (naMode) { naMode = ''; closeNeedsAttention(); }
    loadAssets(1);
  });

  // Add/Edit modal save
  const saveBtn = document.getElementById('modal-save');
  let saving = false;    // one save at a time: a second click while saving must not add a copy of the asset
  saveBtn.addEventListener('click', async () => {
    if (saving) return;
    const data = getFormData();
    if (locationApplies(data.country) && !data.location) { showToast('Please select a location (Office / Factory)', 'error'); return; }
    // Fixed at the click: Edit stays Edit even if the form is closed / cleared meanwhile.
    const id = document.getElementById('asset-id').value;
    const isEdit = !!(editMode && id);
    saving = true; saveBtn.disabled = true;
    try { await saveAssetForm(data, id, isEdit); } finally { saving = false; saveBtn.disabled = false; }
  });
  async function saveAssetForm(data, id, isEdit) {
    // A laptop set to Broken (new, or changed to Broken): the parts check is a must, before saving.
    let parts = null;
    if (data.status === 'Broken' && isLaptopType(data.asset_type) && !(isEdit && editOrig.status === 'Broken')) {
      parts = await partsCheck({ title: `Parts check — ${data.asset_s4 || data.asset_code || data.brand_model || 'laptop'} · set to Broken`,
        parts: isEdit ? editOrig.parts : null, required: true });
      if (!parts) { showToast('Parts check is needed to set a laptop to Broken', 'error'); return; }
    }
    try {
      let savedId = id;
      if (isEdit) {
        await apiPut(`${API}/${id}`, data);
        showToast('Asset updated');
      } else {
        const created = await apiPost(API, data);
        savedId = created && created.id;
        showToast('Asset added');
      }
      if (parts && savedId) {
        try { await savePartsCheckFor(savedId, parts); }
        catch (e) { showToast(partsErr(e, 'Asset saved, but the parts check could not be saved'), 'error'); }
      }
      closeModal();
      editMode = false;
      loadAssets(currentPage);
      if (naPanel) naPanel.reload();
    } catch (err) {
      showToast('Error saving asset', 'error');
    }
  }

  // Add asset buttons
  document.querySelectorAll('#btn-add-top, #nav-add').forEach(el => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      editMode = false;
      clearForm(); sapBox(null);
      const pb = document.getElementById('modal-print');
      if (pb) pb.style.display = 'none';   // can't print an unsaved asset
      const cb = document.getElementById('modal-custody');
      if (cb) cb.style.display = 'none';
      applyFieldLock(null);                // new asset — protected fields open, no lock UI
      openModal('Add Asset');
    });
  });

  // Print Delivery Form (edit modal)
  const printBtn = document.getElementById('modal-print');
  if (printBtn) printBtn.addEventListener('click', () => printDeliveryForm(printBtn.dataset.id));
  const custodyBtn = document.getElementById('modal-custody');
  if (custodyBtn) custodyBtn.addEventListener('click', () => printCustodyForm(custodyBtn.dataset.id));

  // Unlock protected fields (IT admin only)
  const unlockBtn = document.getElementById('modal-unlock');
  if (unlockBtn) unlockBtn.addEventListener('click', async () => {
    const id = unlockBtn.dataset.id;
    if (!id) return;
    try {
      await apiPost(`${API}/${id}/unlock`, {});
      showToast('Fields unlocked');
      const a = await apiGet(`${API}/${id}`);
      setFormData(a); applyHistoryLock(); applyFieldLock(a);
      loadAssets(currentPage);
    } catch (e) {
      showToast('Unlock failed — IT admin only', 'error');
    }
  });

  // View modal
  document.getElementById('view-close').addEventListener('click', () => document.getElementById('view-overlay').classList.remove('open'));
  document.getElementById('view-close-btn').addEventListener('click', () => document.getElementById('view-overlay').classList.remove('open'));
  document.getElementById('view-edit-btn').addEventListener('click', () => {
    document.getElementById('view-overlay').classList.remove('open');
    if (viewAsset) onEdit(viewAsset.id);
  });
  document.getElementById('view-print-btn').addEventListener('click', () => {
    if (viewAsset) printDeliveryForm(viewAsset.id);
  });
  document.getElementById('view-custody-btn').addEventListener('click', () => {
    if (viewAsset) printCustodyForm(viewAsset.id);
  });

  // Delete modal
  document.getElementById('del-close').addEventListener('click',  () => document.getElementById('del-overlay').classList.remove('open'));
  document.getElementById('del-cancel').addEventListener('click', () => document.getElementById('del-overlay').classList.remove('open'));
  document.getElementById('del-confirm').addEventListener('click', async () => {
    if (!deleteTargetId) return;
    try {
      await apiDelete(`${API}/${deleteTargetId}`);
      showToast('Asset deleted');
      document.getElementById('del-overlay').classList.remove('open');
      deleteTargetId = null;
      loadAssets(currentPage);
    } catch (err) {
      showToast('Error deleting asset', 'error');
    }
  });
});
