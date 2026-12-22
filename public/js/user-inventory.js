/* User Inventory (personnel offboarding tracker) — HR & IT inline editing. */

let currentPage = 1;
const PAGE_SIZE = 50;
let canEditUsers = false;   // only IT admin may edit User Inventory records

const USER_TYPES = ['', 'Hayat Member', 'No Hayat Member'];
const STATUSES   = ['Active', 'to be delete', 'pending delete', 'jira ticket', 'deleted'];
// Display labels for stored status values (value kept stable for the backend).
const STATUS_LABELS = { 'pending delete': 'Confirmed Delete', 'jira ticket': 'Deleted Jira ticket', 'deleted': 'Deleted' };
function statusLabel(s) { return STATUS_LABELS[s] || s; }

function statusPill(s) {
  const map = {
    'Active': 'badge-active', 'to be delete': 'badge-retired',
    'pending delete': 'badge-broken', 'jira ticket': 'badge-broken', 'deleted': 'badge-broken',
  };
  return `<span class="badge ${map[s] || ''}">${statusLabel(s)}</span>`;
}

function esc(v) { return htmlEsc(v); }

// Show script errors on screen (so a screenshot tells IT what went wrong).
window.addEventListener('error', (e) => {
  const m = `Page error: ${e.message || e}${e.filename ? ` (${String(e.filename).split('/').pop()}:${e.lineno})` : ''}`;
  console.error(m);
  if (typeof showToast === 'function') showToast(m, 'error'); else alert(m);
});
window.addEventListener('unhandledrejection', (e) => {
  const m = `Page error: ${(e.reason && e.reason.message) || e.reason}`;
  console.error(m);
  if (typeof showToast === 'function') showToast(String(m).slice(0, 200), 'error');
});

function optionList(values, selected, labels) {
  return values.map(v =>
    `<option value="${esc(v)}"${v === (selected || '') ? ' selected' : ''}>${v === '' ? '—' : ((labels && labels[v]) || v)}</option>`
  ).join('');
}

// ── Cost-center map (Department ⇄ Cost Center, 1:1) — country-scoped ───────────
// Thailand/Malaysia use a different scheme, so they get their own (currently
// none → blank). Vietnam returns its 38 cost centers.
let CC_LIST = [];                 // [{ code, descr }] for the loaded country
let CC_BY_CODE = {}, CC_BY_DESC = {};
async function loadCostCenters(country) {
  try {
    const q = country ? '?country=' + encodeURIComponent(country) : '';
    CC_LIST = await apiGet('/api/personnel/cost-centers' + q) || [];
  } catch (e) { CC_LIST = []; }
  CC_BY_CODE = {}; CC_BY_DESC = {};
  CC_LIST.forEach(cc => {
    if (cc.code)  CC_BY_CODE[String(cc.code).trim().toLowerCase()] = cc;
    if (cc.descr) CC_BY_DESC[String(cc.descr).trim().toLowerCase()] = cc;
  });
}
function fillSelect(sel, values, current, blankLabel) {
  const opts = ['<option value="">' + (blankLabel || '—') + '</option>'];
  const has = values.some(v => v === current);
  if (current && !has) opts.push(`<option value="${esc(current)}">${esc(current)} (current)</option>`);
  values.forEach(v => opts.push(`<option value="${esc(v)}">${esc(v)}</option>`));
  sel.innerHTML = opts.join('');
  sel.value = current || '';
}
// Set a <select> to a value, adding the option first if it isn't there yet.
function selVal(sel, v) {
  if (!sel) return;
  if (v && ![...sel.options].some(o => o.value === v)) {
    const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o);
  }
  sel.value = v || '';
}
// Wire a Department⇄Cost Center pair so changing one updates the other.
function linkDeptCc(deptId, ccId) {
  const d = document.getElementById(deptId), c = document.getElementById(ccId);
  if (!d || !c) return;
  d.addEventListener('change', () => {
    const m = CC_BY_DESC[(d.value || '').trim().toLowerCase()];
    if (m) selVal(c, m.code);
  });
  c.addEventListener('change', () => {
    const m = CC_BY_CODE[(c.value || '').trim().toLowerCase()];
    if (m) selVal(d, m.descr);
  });
}
// Fill a Department + Cost Center pair of selects from the current CC_LIST.
function fillDeptCc(deptSel, ccSel, dept, cc, country) {
  const blank = (country && country !== 'Vietnam') ? '— (set up TH/MY scheme first) —' : '— none —';
  fillSelect(deptSel, CC_LIST.map(c => c.descr).filter(Boolean), dept, blank);
  fillSelect(ccSel, CC_LIST.map(c => c.code), cc, blank);
}
async function openEditUser(id, name, country, dept, cc) {
  document.getElementById('eu-id').value = id;
  document.getElementById('edituser-title').textContent = `Edit ${name} (${country}) — Department / Cost Center`;
  await loadCostCenters(country);   // only this person's country's scheme
  fillDeptCc(document.getElementById('eu-department'), document.getElementById('eu-cost_center'), dept, cc, country);
  document.getElementById('edituser-overlay').classList.add('open');
}
async function saveEditUser() {
  const id = document.getElementById('eu-id').value;
  const department  = document.getElementById('eu-department').value;
  const cost_center = document.getElementById('eu-cost_center').value;
  try {
    await apiPut(`/api/personnel/${id}`, { department, cost_center });
    showToast('Saved');
    document.getElementById('edituser-overlay').classList.remove('open');
    loadPeople(currentPage);
  } catch (err) {
    const msg = (() => { try { return JSON.parse(err.message).error; } catch { return 'Save failed'; } })();
    showToast(msg, 'error');
  }
}

// ── Add User (IT admin only) ──────────────────────────────────────────────────
async function openAddUser() {
  ['au-display_name', 'au-email', 'au-company_name', 'au-position'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('au-country').value = 'Vietnam';
  document.getElementById('au-user_type').value = '';
  document.getElementById('au-status').value = 'Active';
  await loadCostCenters('Vietnam');
  fillDeptCc(document.getElementById('au-department'), document.getElementById('au-cost_center'), '', '', 'Vietnam');
  document.getElementById('adduser-overlay').classList.add('open');
}
async function onAddUserCountry() {
  const country = document.getElementById('au-country').value;
  await loadCostCenters(country);
  fillDeptCc(document.getElementById('au-department'), document.getElementById('au-cost_center'), '', '', country);
}
async function saveAddUser() {
  const body = {
    display_name: document.getElementById('au-display_name').value.trim(),
    email:        document.getElementById('au-email').value.trim(),
    country:      document.getElementById('au-country').value,
    user_type:    document.getElementById('au-user_type').value,
    status:       document.getElementById('au-status').value,
    company_name: document.getElementById('au-company_name').value.trim(),
    position:     document.getElementById('au-position').value.trim(),
    department:   document.getElementById('au-department').value,
    cost_center:  document.getElementById('au-cost_center').value,
  };
  if (!body.display_name || !body.email) { showToast('Display name and email are required', 'error'); return; }
  try {
    await apiPost('/api/personnel', body);
    showToast('User added');
    document.getElementById('adduser-overlay').classList.remove('open');
    loadPeople(1); loadSummary();
  } catch (err) {
    const msg = (() => { try { return JSON.parse(err.message).error; } catch { return 'Could not add user'; } })();
    showToast(msg, 'error');
  }
}

async function loadCountries() {
  try {
    const { countries } = await apiGet('/api/personnel/filters');
    const sel = document.getElementById('filter-country');
    sel.innerHTML = '<option value="">All Countries</option>' +
      (countries || []).map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    // Scoped users (one country) don't need the country filter.
    if (mySingleCountry()) sel.style.display = 'none';
  } catch (e) { console.error(e); }
}

async function loadPeople(page = 1) {
  if (typeof consumeDataChanged === 'function' && consumeDataChanged() && typeof loadSummary === 'function') loadSummary();   // counts follow saves
  currentPage = page;
  const search    = document.getElementById('search-input').value.trim();
  const country   = document.getElementById('filter-country').value;
  const status    = document.getElementById('filter-status').value;
  const user_type = document.getElementById('filter-usertype').value;

  const params = new URLSearchParams({ page, limit: PAGE_SIZE, sort: (document.getElementById('sort-by') || {}).value || 'updated' });
  if (search)    params.set('search', search);
  if (country)   params.set('country', country);
  if (status === '__azure_missing') params.set('azure', 'missing');
  else if (status === '__ad_missing') params.set('ad', 'missing');
  else if (status === '__ad_stale') params.set('ad', 'stale');
  else if (status === '__ad_never') params.set('ad', 'never');
  else if (status === '__ad_resource') params.set('ad', 'resource');
  else if (status === '__ad_inactive') params.set('ad', 'inactive');
  else if (status === '__ad_attention') params.set('ad', 'attention');
  else if (status === '__unconfirmed') params.set('ad', 'unconfirmed');
  else if (status === '__deleted_in_ad') params.set('ad', 'deleted_in_ad');
  else if (status === '__ad_gone') params.set('ad', 'ad_gone');
  else if (status) params.set('status', status);
  if (user_type) params.set('user_type', user_type);

  try {
    const result = await apiGet(`/api/personnel?${params}`);
    canEditUsers = !!(result.can && result.can.edit);
    renderHint();
    lastAzureImport = result.last_import || null;
    lastAdImport = result.ad_last_import || null;
    adCountries = result.ad_countries || [];
    document.getElementById('btn-dirsync-upload').style.display = result.can && result.can.adUpload ? '' : 'none';
    const me = window.CURRENT_USER || {};
    document.getElementById('btn-askall').style.display = ['admin', 'editor'].includes(me.role) && me.asset_access !== 0 ? '' : 'none';   // not for User-Inventory-only editors
    peopleBaseline = result.baseline || null;
    renderTable(result.data);
    renderPagination(result.total, result.page, result.limit);
    document.getElementById('total-label').textContent = `${result.total} people`;
  } catch (err) {
    const msg = (() => { try { return JSON.parse(err.message).error; } catch { return 'Failed to load'; } })();
    document.getElementById('people-tbody').innerHTML =
      `<tr><td colspan="11" class="empty-state">${msg}</td></tr>`;
  }
}

function renderHint() {
  const el = document.getElementById('role-hint');
  if (canEditUsers) el.textContent = 'You are an IT admin — you can edit User Type, Status, Leaving Date, Department and Cost Center. Status is set manually.';
  else el.textContent = 'View only — only an IT admin can edit User Inventory records.';
}

let lastAzureImport = null;
let lastAdImport = null, adCountries = [];

// Email with the AD account (the part before @) highlighted, when the person is in the AD list.
function emailHtml(p) {
  const e = String(p.email || '');
  if (!e) return '—';
  const at = e.indexOf('@');
  if (!p.ad_seen_at || at < 0) return esc(e);
  const second = p.ad_email && p.ad_email.toLowerCase() !== e.toLowerCase() ? `<div style="font-size:11.5px" title="Second email (AD list · Email Address)">✉ ${esc(p.ad_email)}</div>` : '';
  return `<b style="color:var(--text, #111827)" title="AD account">${esc(e.slice(0, at))}</b>${esc(e.slice(at))}${second}`;
}
const managerLine = (p) => (p.ad_manager ? `<div class="text-muted" style="font-size:11.5px">↑ ${esc(p.ad_manager)}</div>` : '');
// Last seen, three sources side by side: AD logon · Intune check-in · Entra sign-in (latest over the person's
// devices). Days since each — amber after 30, red after 90. Resource accounts (shared mailboxes) show nothing.
function logonCell(p) {
  if (p.ad_resource) return '<span class="text-muted" title="Resource account — no logon check">—</span>';
  const line = (label, t, opts = {}) => {
    if (opts.never) return `<div class="lg-row"><span class="lg-src">${label}</span><span class="text-muted">never</span></div>`;
    if (!t) return `<div class="lg-row"><span class="lg-src">${label}</span><span class="text-muted">—</span></div>`;
    const d = new Date(String(t).replace(' ', 'T') + (opts.utc ? 'Z' : ''));
    if (isNaN(d)) return '';
    const days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
    const color = days > 90 ? '#dc2626' : days > 30 ? '#d97706' : 'inherit';
    const when = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
    return `<div class="lg-row" title="${label}: ${when} (${days} day${days === 1 ? '' : 's'} ago)"><span class="lg-src">${label}</span>`
      + `<span style="color:${color};${days > 90 ? 'font-weight:600' : ''}">${days === 0 ? 'today' : days + ' d'}</span></div>`;
  };
  const ad = p.ad_seen_at ? line('AD', p.ad_last_logon, { never: !!p.ad_never_logon || !p.ad_last_logon }) : line('AD', '');
  return `<div class="lg-cell">${ad}${line('Intune', p.intune_last, { utc: true })}${line('Entra', p.entra_last, { utc: true })}</div>`;
}
let peopleBaseline = null;   // first big import — rows from it get no New / Edited badge

function renderTable(rows) {
  const tbody = document.getElementById('people-tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="11" class="empty-state">No people found.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(p => {
    // Leaving date editable only once a User Type is set.
    const ldDisabled = (canEditUsers && p.user_type) ? '' : 'disabled';
    const adName = String(p.email || '').split('@')[0];
    const canSeeAssets = window.CURRENT_USER && window.CURRENT_USER.asset_access !== 0;
    const cnt = Number(p.asset_count || 0);
    let assetsCell = '<span class="text-muted">—</span>';
    if (cnt > 0) {
      assetsCell = canSeeAssets
        ? `<button class="btn btn-ghost btn-sm" onclick="viewAssets(${jsArg(adName)}, ${jsArg(p.display_name)})">${cnt} asset${cnt !== 1 ? 's' : ''}</button>`
        : `<span class="badge badge-active">${cnt}</span>`;
    }
    // My devices: status only (confirmed → signed forms; not confirmed → IT admins can open the details / a personal link).
    const canForms = window.CURRENT_USER && ['admin', 'editor'].includes(window.CURRENT_USER.role);
    const conf = p.devices_confirmed_at
      ? `<div class="text-sm${canForms ? ' md-conf-link' : ''}" style="color:${p.devices_not_have ? '#b91c1c' : '#15803d'}" ${canForms ? `onclick="openSignedForms(${p.id})" title="Open the signed forms (Delivery form, Custody Agreement)"` : 'title="Confirmed by the user on My devices"'}>${p.devices_not_have ? `⚠ ${p.devices_not_have} not with them` : Number(p.devices_confirmed_shared) ? '☑ answered (shared link)' : '✅ confirmed'} ${esc(String(p.devices_confirmed_at).slice(0, 10))}${canForms && !Number(p.devices_confirmed_shared) ? ' 📄' : ''}</div>`
      : (p.confirm_sent_at || Number(p.active_count || 0) > 0) ? `<div class="text-sm text-muted${canEditUsers ? ' md-conf-link' : ''}" ${canEditUsers ? `onclick="openConfirm(${p.id})" ` : ''}title="${p.confirm_sent_at ? 'Link sent / opened, not confirmed yet' : 'Not confirmed yet (My devices)'}${canEditUsers ? ' — click for details or a personal link' : ''}">${p.confirm_sent_at ? `⏳ waiting since ${esc(String(p.confirm_sent_at).slice(0, 10))}` : '○ not confirmed'}</div>` : '';
    assetsCell += conf;
    // In User Inventory but missing from the latest Azure user export → left / disabled / renamed?
    const notInAzure = lastAzureImport && p.azure_seen_at && p.azure_seen_at < lastAzureImport
      ? ' <span class="badge badge-retired" title="Not in the latest Azure user export (left, disabled or renamed?)">not in Azure</span>' : '';
    // In a country the AD list covers, but not in the latest AD upload.
    const notInAd = lastAdImport && adCountries.includes(p.country) && (!p.ad_seen_at || p.ad_seen_at < lastAdImport) && p.status !== 'deleted'
      ? ' <span class="badge badge-retired" title="Not in the latest AD user list (left, disabled or renamed?)">not in AD</span>' : '';
    const resBadge = p.ad_resource ? ' <span class="badge badge-office" title="AD resource account: shared mailbox / email group">Resource</span>' : '';
    const dept = p.department || '';
    const cc   = p.cost_center || '';
    const editBtn = canEditUsers ? `<button class="btn btn-ghost btn-sm" title="Edit Department / Cost Center"
        onclick="openEditUser(${p.id}, ${jsArg(p.display_name)}, ${jsArg(p.country)}, ${jsArg(dept)}, ${jsArg(cc)})">✏️</button> ` : '';
    return `
      <tr>
        <td class="name-cell"><strong><a href="#" class="pv-link" title="Everything about this person" onclick="event.preventDefault();PersonView.open(${p.id})">${esc(p.display_name) || '—'}</a></strong>${p.employee_id ? ` <span class="emp-id" title="Employee ID">ID ${esc(p.employee_id)}</span>` : ''}${resBadge}${notInAzure}${notInAd}
          <div class="text-muted text-sm">${emailHtml(p)}</div>${managerLine(p)}</td>
        <td class="when-cell">${logonCell(p)}</td>
        <td class="assets-cell">${assetsCell}</td>
        <td class="text-sm wrap-cell dep-cell">
          <div class="dep-row" title="Department in the AD / Entra user list"><span class="dep-tag ad">AD</span><span class="dep-v">${p.ad_department ? esc(p.ad_department) : '<span class="text-muted">—</span>'}</span></div>
          <div class="dep-row" title="Cost-center department (goes with the cost-center number)"><span class="dep-tag cc">Cost center</span><span class="dep-v">${dept ? esc(dept) : '<span class="text-muted">—</span>'}</span>${editBtn}</div></td>
        <td class="text-muted text-sm">${cc ? esc(cc) : '—'}</td>
        <td><span class="badge badge-factory">${esc(p.country)}</span></td>
        <td>
          ${canEditUsers
            ? `<select class="form-control" style="width:132px;padding:5px 6px" onchange="savePerson(${p.id}, 'user_type', this.value)">${optionList(USER_TYPES, p.user_type)}</select>`
            : (p.user_type ? p.user_type : '<span class="text-muted">—</span>')}
        </td>
        <td>
          ${canEditUsers
            ? `<select class="form-control" style="width:168px;padding:5px 28px 5px 8px" onchange="savePerson(${p.id}, 'status', this.value)">${optionList(STATUSES, p.status, STATUS_LABELS)}</select>`
            : statusPill(p.status)}
          ${jiraCell(p)}${adCheckCell(p)}
        </td>
        <td class="text-muted text-sm wrap-cell">${esc(p.company_name) || '—'}</td>
        <td class="text-muted text-sm wrap-cell">${esc(p.position) || '—'}</td>
        <td>
          ${canEditUsers
            ? `<input type="date" class="form-control" style="width:128px;padding:5px 6px" value="${esc(p.leaving_date)}" ${ldDisabled} onchange="savePerson(${p.id}, 'leaving_date', this.value)" title="${ldDisabled ? 'Set User Type first' : ''}">`
            : (p.leaving_date ? esc(p.leaving_date) : '<span class="text-muted">—</span>')}
        </td>
      </tr>`;
  }).join('');
}

// Show the assets linked to a person (asset.ad_name == email local-part).
async function viewAssets(adName, displayName) {
  const overlay = document.getElementById('assets-overlay');
  const body = document.getElementById('assets-body');
  document.getElementById('assets-title').textContent = `Assets of ${displayName} (AD: ${adName})`;
  body.innerHTML = 'Loading…';
  overlay.classList.add('open');
  try {
    const rows = await apiGet(`/api/assets/by-user/${encodeURIComponent(adName)}`);
    if (!rows.length) { body.innerHTML = '<div class="text-muted text-sm">No assets linked to this AD name.</div>'; return; }
    body.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Asset Code</th><th>Brand / Model</th><th>Country</th><th>Location</th><th>Status</th></tr></thead><tbody>${
      rows.map(a => `<tr>
        <td><code style="font-size:12px;color:var(--brand)">${esc(a.asset_code) || '—'}</code></td>
        <td>${esc(a.brand_model) || '—'}</td>
        <td>${esc(a.country)}</td>
        <td>${esc(a.location) || '—'}</td>
        <td>${statusBadge(a.status)}</td>
      </tr>`).join('')}</tbody></table></div>`;
  } catch (e) {
    body.innerHTML = '<div class="text-muted text-sm">Could not load assets.</div>';
  }
}

// Status "Deleted Jira ticket": a box to paste the ticket link (IT admins), and the link itself. The organisation allows
// Jira in Microsoft Edge only, so the link uses Windows' microsoft-edge: address — it opens Edge even from Chrome.
function jiraKey(url) {
  const m = String(url).match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/i) || String(url).match(/[?&](?:selectedIssue|issueKey)=([A-Z][A-Z0-9]+-\d+)/i) || String(url).match(/\b([A-Z][A-Z0-9]+-\d+)\b/);
  return m ? m[1].toUpperCase() : 'Jira ticket';
}
// App status vs AD (server: lib/ad-check.js). Shown under the status for the deletion steps and Deleted, and for an
// Active person when it does not match AD — so after an AD upload IT sees at once where app and AD disagree.
function adCheckCell(p) {
  const c = p.ad_check;
  if (!c || c.level === 'none') return '';
  const steps = ['to be delete', 'pending delete', 'jira ticket', 'deleted'].includes(p.status);
  if (!steps && c.level === 'ok') return '';
  const icon = { ok: '✓', info: 'ℹ', warn: '⚠', bad: '✗' }[c.level] || '';
  const short = c.ad === 'in' ? 'AD: account still there' : 'AD: removed';
  return `<div class="adx adx-${c.level}" title="${esc(c.text)}${c.todo ? ' → ' + esc(c.todo) : ''}${c.seen ? ' · last in an AD list ' + esc(c.seen) : ''}">${icon} ${esc(c.level === 'ok' ? (c.ad === 'gone' ? 'AD: removed' : 'AD: OK') : short)}${c.todo ? `<small>${esc(c.todo)}</small>` : ''}</div>`;
}

function jiraCell(p) {
  const link = p.jira_link || '';
  const jiraStatus = p.status === 'jira ticket' || p.status === 'deleted';   // the ticket stays on record once the user is Deleted
  if (!jiraStatus && !link) return '';
  const safe = /^https?:\/\//i.test(link);
  const open = safe ? `<a class="jira-link" href="microsoft-edge:${esc(link)}" title="Opens in Microsoft Edge (other browsers are blocked) — ${esc(link)}">🔗 ${esc(jiraKey(link))} · open in Edge</a>` : '';
  const box = canEditUsers && jiraStatus
    ? `<input class="form-control jira-in" type="url" value="${esc(link)}" placeholder="Paste the Jira ticket link" title="Paste the link of the deletion ticket from Jira (https://…)"
         onchange="savePerson(${p.id}, 'jira_link', this.value.trim())">` : '';
  return `<div class="jira-cell">${box}${open}</div>`;
}

async function savePerson(id, field, value) {
  try {
    await apiPut(`/api/personnel/${id}`, { [field]: value });
    showToast('Saved');
    // Reload current page so dependent UI (e.g. leaving-date enabling) refreshes — and the cards at the top
    // (To Be Delete, Confirmed Delete, Hayat: No …), which count the statuses / user types just changed.
    loadPeople(currentPage); loadSummary();
  } catch (err) {
    const msg = (() => { try { return JSON.parse(err.message).error; } catch { return 'Save failed'; } })();
    showToast(msg, 'error');
    loadPeople(currentPage);
  }
}

function renderPagination(total, page, limit) {
  const totalPages = Math.ceil(total / limit);
  const from = Math.min((page - 1) * limit + 1, total);
  const to = Math.min(page * limit, total);
  document.getElementById('page-info').textContent = total ? `Showing ${from}–${to} of ${total}` : '';
  const el = document.getElementById('pagination');
  if (totalPages <= 1) { el.innerHTML = ''; return; }
  let html = `<button class="page-btn" ${page>1?'':'disabled'} onclick="loadPeople(${page-1})">‹</button>`;
  const range = pagRange(page, totalPages);
  range.forEach(p => {
    html += p === '…'
      ? `<span class="page-btn" style="cursor:default;border:none">…</span>`
      : `<button class="page-btn ${p===page?'active':''}" onclick="loadPeople(${p})">${p}</button>`;
  });
  html += `<button class="page-btn" ${page<totalPages?'':'disabled'} onclick="loadPeople(${page+1})">›</button>`;
  el.innerHTML = html;
}
function pagRange(c, t) {
  if (t <= 7) return Array.from({length:t},(_,i)=>i+1);
  if (c <= 4) return [1,2,3,4,5,'…',t];
  if (c >= t-3) return [1,'…',t-4,t-3,t-2,t-1,t];
  return [1,'…',c-1,c,c+1,'…',t];
}

// Summary cards at the top of the User Inventory page.
async function loadSummary() {
  try {
    const s = await apiGet('/api/personnel/summary');
    const rows = s.breakdown || [];
    const order = kpiCountryOrder(s.byCountry || {});
    const show = (country, status, userType) => {
      document.getElementById('filter-country').value = country || '';
      document.getElementById('filter-status').value = status || '';
      document.getElementById('filter-usertype').value = userType || '';
      document.getElementById('search-input').value = '';
      loadPeople(1);
      document.querySelector('.table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const tile = (label, color, test, status, userType) => {
      const counts = rows.filter(test).reduce((m, r) => { m[r.country] = (m[r.country] || 0) + r.cnt; return m; }, {});
      return { label, color, value: Object.values(counts).reduce((a, b) => a + b, 0), onClick: () => show('', status, userType),
        splits: order.map(c => ({ country: c, count: counts[c] || 0, onClick: () => show(c, status, userType) })) };
    };
    renderPeopleCheck(s.attention, show);
    renderKpiTiles('summary-grid', [
      tile('Total People', '#4338ca', () => true),
      tile('Hayat: No', '#dc2626', r => r.user_type === 'No Hayat Member', '', 'No Hayat Member'),
      tile('To Be Delete', '#ca8a04', r => r.status === 'to be delete', 'to be delete'),
      tile('Confirmed Delete', '#ea580c', r => r.status === 'pending delete', 'pending delete'),
      tile('Deleted Jira ticket', '#9333ea', r => r.status === 'jira ticket', 'jira ticket'),
      tile('Deleted', '#b91c1c', r => r.status === 'deleted', 'deleted'),
    ]);
  } catch (e) { /* ignore */ }
}

// "Needs check" chart: people to look at, whatever the list filters — by reason and by country.
// (One series → one colour, count beside each bar; click a bar to list those people.)
function renderPeopleCheck(a, show) {
  const card = document.getElementById('people-check');
  if (!card) return;
  if (!a || !a.adLoaded || !a.total) { card.style.display = 'none'; return; }
  card.style.display = '';
  document.getElementById('pc-total').textContent = `· ${a.total} people`;
  const bars = (entries, attr) => {
    const max = Math.max(1, ...entries.map(e => e[1]));
    return entries.filter(e => e[1]).map(([label, n, v]) => `<a href="#" class="cs-row" data-${attr}="${esc(v)}" title="${esc(label)}: ${n} — click to list">
        <span class="cs-label">${esc(label)}</span><span class="cs-track"><span class="cs-bar" style="width:${Math.max(2, (n / max) * 100)}%"></span></span>
        <span class="cs-val">${n}</span></a>`).join('') || '<span class="text-muted text-sm">Nothing to check.</span>';
  };
  const reasons = document.getElementById('pc-by-reason'), countries = document.getElementById('pc-by-country');
  reasons.innerHTML = bars([
    ['No activity anywhere 90+ days (AD, Intune, Entra)', a.inactive, '__ad_inactive'],
    ['No AD logon for 90+ days', a.stale, '__ad_stale'],
    ['Not in latest AD list', a.missing, '__ad_missing'],
    ['AD: never logged on', a.never, '__ad_never'],
    ['Has assets, not confirmed (My devices)', a.unconfirmed, '__unconfirmed'],
    ['Deleted here — AD account still there', a.deletedInAd, '__deleted_in_ad'],
    ['Removed from AD — not "Deleted" here yet', a.adGone, '__ad_gone'],
  ].sort((x, y) => y[1] - x[1]), 'status');
  countries.innerHTML = bars(Object.entries(a.byCountry).sort((x, y) => y[1] - x[1]).map(([c, n]) => [c, n, c]), 'country');
  reasons.querySelectorAll('.cs-row').forEach(el => el.addEventListener('click', (e) => { e.preventDefault(); show('', el.dataset.status, ''); }));
  countries.querySelectorAll('.cs-row').forEach(el => el.addEventListener('click', (e) => { e.preventDefault(); show(el.dataset.country === 'Unknown' ? '' : el.dataset.country, '__ad_attention', ''); }));
}

// Load last-import info; show the upload button (IT) and the monthly reminder.
async function loadMeta() {
  try {
    const m = await apiGet('/api/personnel/meta');
    if (m.canImport) {
      document.getElementById('btn-upload').style.display = '';
    }
    if (m.canImport && m.due) {
      const txt = m.last_import
        ? `Last updated ${m.days_since} day(s) ago. Please download the latest export from Azure and upload it.`
        : `No import on record yet. Download the latest export from Azure and upload it.`;
      document.getElementById('reminder-text').textContent = txt;
      document.getElementById('reminder').style.display = '';
    }
  } catch (e) { /* HR users: meta still returns, no-op */ }
}

// Read a chosen CSV file and send it to the import endpoint.
function handleUpload() {
  const input = document.getElementById('csv-file');
  input.value = '';
  input.click();
}

document.addEventListener('DOMContentLoaded', () => {
  // Page guard: HR or IT only.
  setTimeout(() => {
    const u = window.CURRENT_USER;
    if (u && u.team !== 'HR' && u.team !== 'IT') window.location.href = '/';
  }, 400);

  // Load the table independently of the filter dropdown — a slow/failed
  // /filters call must never leave the page stuck on "Loading…".
  // Filters passed in the URL (e.g. from the Dashboard tiles): ?status= ?user_type= ?country=
  const urlP = new URLSearchParams(window.location.search);
  if (urlP.get('status'))    document.getElementById('filter-status').value = urlP.get('status');
  if (urlP.get('search'))    document.getElementById('search-input').value = urlP.get('search');
  if (urlP.get('user_type')) document.getElementById('filter-usertype').value = urlP.get('user_type');
  loadPeople();
  loadCountries().then(() => {
    const c = urlP.get('country');
    if (c) { document.getElementById('filter-country').value = c; loadPeople(1); }
  });
  loadMeta();
  loadSummary();

  // "+ Add User" — IT admin only.
  const setupAdd = (u) => {
    if (!u || !(u.team === 'IT' && u.role === 'admin')) return;
    const btn = document.getElementById('btn-adduser');
    if (btn) btn.style.display = '';
  };
  if (window.CURRENT_USER) setupAdd(window.CURRENT_USER);
  else if (typeof ensureAuth === 'function') ensureAuth().then(setupAdd);
  document.getElementById('btn-adduser').addEventListener('click', openAddUser);
  document.getElementById('adduser-close').addEventListener('click', () => document.getElementById('adduser-overlay').classList.remove('open'));
  document.getElementById('adduser-cancel').addEventListener('click', () => document.getElementById('adduser-overlay').classList.remove('open'));
  document.getElementById('adduser-save').addEventListener('click', saveAddUser);
  document.getElementById('au-country').addEventListener('change', onAddUserCountry);
  linkDeptCc('au-department', 'au-cost_center');
  if (typeof loadAlertButton === 'function') loadAlertButton('alert-btn-slot', 'personnel');
  document.getElementById('assets-close').addEventListener('click', () => document.getElementById('assets-overlay').classList.remove('open'));

  // Edit User (Department / Cost Center) modal — linked fields.
  document.getElementById('edituser-close').addEventListener('click', () => document.getElementById('edituser-overlay').classList.remove('open'));
  document.getElementById('edituser-cancel').addEventListener('click', () => document.getElementById('edituser-overlay').classList.remove('open'));
  document.getElementById('edituser-save').addEventListener('click', saveEditUser);
  linkDeptCc('eu-department', 'eu-cost_center');

  // Upload buttons (top bar + reminder banner)
  document.getElementById('btn-upload').addEventListener('click', handleUpload);
  document.getElementById('btn-upload-2').addEventListener('click', handleUpload);
  document.getElementById('csv-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    showToast('Reading file…');
    const text = await file.text();
    try {
      const result = await apiPost('/api/personnel/import', { csv: text });
      showToast(`Imported: +${result.added} new, ${result.updated} updated, ${result.preserved} kept (edited)${result.notInExport ? `; ${result.notInExport} not in this export` : ''}`);
      document.getElementById('reminder').style.display = 'none';
      loadPeople(1); loadSummary();
    } catch (err) {
      const msg = (() => { try { return JSON.parse(err.message).error; } catch { return 'Import failed'; } })();
      showToast(msg, 'error');
    }
  });

  let debounce;
  document.getElementById('search-input').addEventListener('input', () => {
    clearTimeout(debounce); debounce = setTimeout(() => loadPeople(1), 320);
  });
  document.getElementById('filter-country').addEventListener('change', () => loadPeople(1));
  document.getElementById('filter-status').addEventListener('change', () => loadPeople(1));
  document.getElementById('filter-usertype').addEventListener('change', () => loadPeople(1));
  document.getElementById('sort-by').addEventListener('change', () => loadPeople(1));
  document.getElementById('btn-reset').addEventListener('click', () => {
    document.getElementById('search-input').value = '';
    document.getElementById('filter-country').value = '';
    document.getElementById('filter-status').value = '';
    document.getElementById('filter-usertype').value = '';
    document.getElementById('sort-by').value = 'updated';
    loadPeople(1);
  });
});

// ── Upload AD user list (IT admin): preview → tick / untick → apply ───────────
const adH = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function adLogonText(r) {
  if (r.never) return '<span class="text-muted">never</span>';
  if (!r.lastLogon) return '—';
  const d = new Date(r.lastLogon.replace(' ', 'T'));
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  const t = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
  return days > 90 ? `<span style="color:#dc2626">${t}</span>` : t;
}
// Button: onclick="openAdUpload()" in the page — works even if the setup below hasn't run yet.
const adOpenFallback = function () {
  try {
    if (!adUploadReady) setupAdUpload();
    if (window.openAdUpload === adOpenFallback) throw new Error('the upload window could not be prepared');
    window.openAdUpload();
  } catch (e) {
    alert('The AD upload window could not open: ' + (e && e.message ? e.message : e) + '\nPlease reload the page with Ctrl+F5 and try again.');
  }
};
window.openAdUpload = adOpenFallback;
let adUploadReady = false;
function setupAdUpload() {
  if (adUploadReady) return;
  adUploadReady = true;
  const input = document.getElementById('dirsync-file');
  const ov = document.getElementById('dirsync-overlay');
  if (!ov) throw new Error('the upload window is missing from the page (old copy of the page?)');
  const body = document.getElementById('dirsync-body');
  const apply = document.getElementById('dirsync-apply');
  const foot = document.getElementById('dirsync-foot');
  let fileB64 = null;
  const close = () => { ov.classList.remove('open'); fileB64 = null; };

  // The button opens the window first, with a visible file picker in it (no hidden input to rely on).
  const pickerHtml = `<p style="margin-top:0">Choose the user list exported from Active Directory (<b>.xlsx</b> or <b>.csv</b>) with the columns
      <i>SAM Account Name, Display Name, Manager, OU Name, Last Logon Time, Email Address</i> (the market email, kept as a second email),
      <i>Department</i> and <i>Employee ID</i> (shown next to the person; an empty cell or "-" keeps what is there).</p>
    <input type="file" id="dirsync-file-pick" accept=".xlsx,.xls,.csv" class="form-control">
    <p class="text-muted text-sm">You'll see a preview first — nothing is saved until you click <b>Apply to User Inventory</b>.</p>`;
  const showError = (m) => { body.innerHTML = pickerHtml + `<p style="color:#dc2626;font-weight:600">${adH(m)}</p>`; wirePicker(); };
  async function handleFile(f) {
    if (!f) return;
    apply.disabled = true; foot.textContent = '';
    body.innerHTML = `⏳ Reading <b>${adH(f.name)}</b> and comparing with User Inventory…`;
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      fileB64 = btoa(bin);
      showPreview(await apiPost('/api/personnel/ad-import', { file: fileB64 }));
    } catch (err) {
      console.error('[AD upload]', err);
      let m = err && err.message ? err.message : String(err);
      try { m = JSON.parse(m).error || m; } catch { /* not JSON */ }
      if (/<html|<!doctype/i.test(m)) m = 'The server or the network blocked the upload (got a web page instead of an answer). Try again, or tell IT.';
      showError(`Could not load the preview: ${String(m).slice(0, 300)}`);
    }
  }
  function wirePicker() {
    const pick = document.getElementById('dirsync-file-pick');
    if (pick) pick.addEventListener('change', () => handleFile(pick.files && pick.files[0]));
  }
  window.openAdUpload = () => {
    fileB64 = null; apply.disabled = true; foot.textContent = '';
    body.innerHTML = pickerHtml; wirePicker();
    ov.classList.add('open');
  };
  input.addEventListener('change', () => { ov.classList.add('open'); handleFile(input.files && input.files[0]); });

  function section(title, open, inner) {
    return `<details ${open ? 'open' : ''} style="margin:10px 0;border:1px solid var(--border);border-radius:8px;padding:8px 12px">
      <summary style="cursor:pointer;font-weight:600">${title}</summary><div style="margin-top:8px">${inner}</div></details>`;
  }
  const tbl = (head, rows) => `<div class="table-wrap" style="max-height:300px;overflow-y:auto"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;

  function showPreview(r) {
    const people = r.fresh.filter(x => !x.shared && !x.resource), shared = r.fresh.filter(x => x.shared && !x.resource);
    const resNew = r.fresh.filter(x => x.resource);
    const freshRow = (x, checked, cls) => `<tr><td><input type="checkbox" class="${cls}" data-sam="${adH(x.sam)}" ${checked ? 'checked' : ''}></td>
      <td><b>${adH(x.sam)}</b></td><td>${adH(x.name)}</td><td>${adH(x.country || '—')}</td><td class="text-sm">${adH(x.manager || '—')}</td><td class="text-sm">${adLogonText(x)}</td></tr>`;
    body.innerHTML = `
      <div class="kpi-grid" style="grid-template-columns:repeat(5,minmax(0,1fr));margin-bottom:8px">
        ${[['AD accounts', r.accounts, '#1a56db'], ['Matched', r.matched, '#16a34a'], ['New people', people.length, '#0891b2'],
           ['Doubles to merge', r.merges.length, '#d97706'], ['Not in AD', r.notInAd.length, '#dc2626']]
          .map(([l, v, c]) => `<div class="kpi" style="--kpi-color:${c}"><div class="kpi-main"><div class="kpi-label"><span class="kpi-dot"></span>${l}</div><div class="kpi-value">${v}</div></div></div>`).join('')}
      </div>
      <p class="text-sm text-muted" style="margin:4px 0 8px">Countries in this file: <b>${adH(r.countries.join(', '))}</b> ·
        ${r.users} user accounts · ${r.withEmail != null ? `${r.withEmail} with a second email (Email Address) · ` : ''}${r.withDept != null ? `${r.withDept} with a Department · ${r.withEmpId} with an Employee ID · ` : ''}${r.resources} resource accounts (shared mailboxes / groups, marked <b>Resource</b>) ·
        ${r.staleUsers} with no logon for 90+ days · ${r.neverUsers} never logged on.
        Matched people get their AD account, manager and last logon; nothing else of theirs is changed.</p>
      ${section(`➕ New people to add (${people.length}) — untick anyone you don't want`, true, people.length
        ? tbl(['Add', 'AD account', 'Name', 'Country', 'Manager', 'Last logon'], people.map(x => freshRow(x, true, 'dirsync-add')))
          + '<p class="text-muted text-sm">Email is set to account@ the usual company domain; HR fills User Type.</p>' : '<span class="text-muted">None.</span>')}
      ${section(`🗂 Looks like shared / function accounts (${shared.length}) — not added unless ticked`, false, shared.length
        ? tbl(['Add', 'AD account', 'Name', 'Country', 'Manager', 'Last logon'], shared.map(x => freshRow(x, false, 'dirsync-shared'))) : '<span class="text-muted">None.</span>')}
      ${section(`🔀 Doubles to merge (${r.merges.length}) — the second row is merged into the first, then removed`, true, r.merges.length
        ? tbl(['Merge', 'Keep (in AD)', 'Double (removed)'], r.merges.map(m => `<tr><td><input type="checkbox" class="dirsync-merge" data-id="${m.drop.id}" ${m.careful ? '' : 'checked'}>${m.careful ? '<div class="text-sm" style="color:#d97706">check first</div>' : ''}</td>
            <td><b>${adH(m.keep.name)}</b><div class="text-muted text-sm">${adH(m.keep.email)} · AD ${adH(m.sam)}</div></td>
            <td>${adH(m.drop.name)}<div class="text-muted text-sm">${adH(m.drop.email)} · ${adH(m.drop.status)}${m.drop.user_type ? ' · ' + adH(m.drop.user_type) : ''}</div></td></tr>`))
          + '<p class="text-muted text-sm">User Type, Leaving Date, Department, Cost Center, Company and Position from the double fill blanks on the kept row.</p>' : '<span class="text-muted">None found.</span>')}
      ${r.matchedByName.length ? section(`🔗 Matched by name (${r.matchedByName.length}) — AD account differs from the email`, false,
        tbl(['AD account', 'AD name', 'User Inventory'], r.matchedByName.map(m => `<tr><td><b>${adH(m.ad.sam)}</b></td><td>${adH(m.ad.name)}</td><td>${adH(m.person.name)}<div class="text-muted text-sm">${adH(m.person.email)}</div></td></tr>`))) : ''}
      ${r.countryDiffs.length ? section(`🌍 Country differs (${r.countryDiffs.length}) — not changed, check by hand`, false,
        tbl(['Person', 'User Inventory', 'AD OU'], r.countryDiffs.map(d => `<tr><td>${adH(d.name)} <span class="text-muted text-sm">(${adH(d.sam)})</span></td><td>${adH(d.inventory)}</td><td>${adH(d.ad)}</td></tr>`))) : ''}
      ${(r.deletedInAd || []).length || (r.goneNotDeleted || []).length ? section(`🔁 App status vs AD — ${(r.deletedInAd || []).length} "Deleted" here but still in AD · ${(r.goneNotDeleted || []).length} removed from AD, not "Deleted" here`, true,
        ((r.deletedInAd || []).length ? '<p class="text-sm" style="margin:2px 0 4px;color:#c4554d"><b>Deleted in the app, but the AD account is in this file</b> — delete / disable these AD accounts:</p>'
          + tbl(['Name', 'Email', 'Country', 'AD account'], r.deletedInAd.map(p => `<tr><td>${adH(p.name)}</td><td class="text-sm">${adH(p.email)}</td><td>${adH(p.country)}</td><td><b>${adH(p.sam)}</b></td></tr>`)) : '')
        + ((r.goneNotDeleted || []).length ? '<p class="text-sm" style="margin:10px 0 4px;color:#2b5fd9"><b>Already removed from AD, still a deletion step here</b> — set them to Deleted:</p>'
          + tbl(['Name', 'Email', 'Country', 'Status here'], r.goneNotDeleted.map(p => `<tr><td>${adH(p.name)}</td><td class="text-sm">${adH(p.email)}</td><td>${adH(p.country)}</td><td class="text-sm">${adH(({ 'to be delete': 'To be delete', 'pending delete': 'Confirmed Delete', 'jira ticket': 'Deleted Jira ticket' })[p.status] || p.status)}</td></tr>`)) : '')) : ''}
      ${section(`⚠ In User Inventory but not in AD (${r.notInAd.length}) — left, disabled or renamed? Not changed; marked "not in AD"`, false, r.notInAd.length
        ? tbl(['Name', 'Email', 'Country', 'Status'], r.notInAd.map(p => `<tr><td>${adH(p.name)}</td><td class="text-sm">${adH(p.email)}</td><td>${adH(p.country)}</td><td class="text-sm">${adH(p.status)}</td></tr>`)) : '<span class="text-muted">None.</span>')}
      ${section(`📭 New resource accounts to add (${resNew.length}) — shared mailboxes / email groups, marked Resource`, false, resNew.length
        ? tbl(['Add', 'AD account', 'Name', 'Country', 'Manager', 'Last logon'], resNew.map(x => freshRow(x, true, 'dirsync-add'))) : '<span class="text-muted">None — all resource accounts are already in User Inventory.</span>')}`;
    const count = () => {
      const add = body.querySelectorAll('.dirsync-add:checked, .dirsync-shared:checked').length;
      const mer = body.querySelectorAll('.dirsync-merge:checked').length;
      foot.textContent = `Will update ${r.matched} matched · add ${add} · merge ${mer}`;
    };
    body.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', count));
    count();
    apply.disabled = false;
  }

  apply.addEventListener('click', async () => {
    if (!fileB64) return;
    const skipAdd = [...body.querySelectorAll('.dirsync-add:not(:checked)')].map(c => c.dataset.sam);
    const addShared = [...body.querySelectorAll('.dirsync-shared:checked')].map(c => c.dataset.sam);
    const skipMerge = [...body.querySelectorAll('.dirsync-merge:not(:checked)')].map(c => Number(c.dataset.id));
    apply.disabled = true; apply.textContent = 'Applying…';
    try {
      const r = await apiPost('/api/personnel/ad-import', { file: fileB64, apply: true, skipAdd, addShared, skipMerge });
      showToast(`AD list applied: ${r.matched} updated, ${r.added} added, ${r.merged} merged`);
      close();
      loadPeople(1); if (typeof loadSummary === 'function') loadSummary();
    } catch (err) {
      let m = 'Could not apply'; try { m = JSON.parse(err.message).error || m; } catch {}
      showToast(m, 'error'); apply.disabled = false;
    }
    apply.textContent = 'Apply to User Inventory';
  });
  document.getElementById('dirsync-close').addEventListener('click', close);
  document.getElementById('dirsync-cancel').addEventListener('click', close);
}
const adSetupSafe = () => { try { setupAdUpload(); } catch (e) { console.error('[AD upload setup]', e); } };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', adSetupSafe); else adSetupSafe();

// ── My devices: personal link + ready message for the person to confirm their devices (routes/confirm.js) ──
function mdcOverlay() {
  let ov = document.getElementById('mdc-ov');
  if (ov) return ov;
  document.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="mdc-ov"><div class="modal" style="max-width:720px">
    <div class="modal-header"><span class="modal-title" id="mdc-t">My devices</span><button class="modal-close" onclick="document.getElementById('mdc-ov').classList.remove('open')" aria-label="Close">✕</button></div>
    <div class="modal-body" id="mdc-b"></div>
    <div class="modal-footer" id="mdc-f"></div></div></div>`);
  return document.getElementById('mdc-ov');
}
const mdcDate = (s) => (s ? esc(String(s).slice(0, 16)) + ' UTC' : '');
async function openConfirm(id) {
  const ov = mdcOverlay(); ov.classList.add('open');
  const b = document.getElementById('mdc-b'), f = document.getElementById('mdc-f');
  b.innerHTML = '<p class="text-muted">Loading…</p>'; f.innerHTML = '';
  let d;
  try { d = await apiGet('/api/confirm/person/' + id); } catch (e) { b.innerHTML = '<p class="text-muted">Could not load.</p>'; return; }
  document.getElementById('mdc-t').textContent = `✉️ My devices — ${d.person.display_name}`;
  const st = (l) => {
    if (l.confirmed_at) return l.campaign_id ? `☑ answered on the shared link ${mdcDate(l.confirmed_at)} — not a signature, check with the person` : `✅ confirmed ${mdcDate(l.confirmed_at)}`;
    if (l.revoked) return 'replaced by a newer link';
    if (l.expires_at < d.now) return 'expired';
    if (l.attempts >= 5 && !l.verified_at) return `🔒 locked (${l.attempts} wrong emails)`;
    return [l.verified_at ? `email checked ${mdcDate(l.verified_at)}` : l.opened_at ? `opened ${mdcDate(l.opened_at)}` : 'not opened yet',
      l.attempts ? `${l.attempts} wrong email${l.attempts > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
  };
  const res = (c) => (!c ? '<span class="text-muted">not confirmed</span>'
    : c.result === 'have' ? `<span style="color:#15803d">✓ has it</span> <span class="text-muted text-sm">${mdcDate(c.confirmed_at)}</span>`
    : `<span style="color:#b91c1c">✗ not with them</span> <span class="text-muted text-sm">${mdcDate(c.confirmed_at)}${c.note ? ' · “' + esc(c.note) + '”' : ''}</span>`);
  const second = d.person.ad_email && d.person.ad_email.toLowerCase() !== String(d.person.email).toLowerCase() ? d.person.ad_email : '';
  b.innerHTML = `<div class="text-sm text-muted" style="margin-bottom:8px">${esc(d.person.email)}${second ? ' · ' + esc(second) : ''} · ${esc(d.person.country)} — the link only opens the list when ${second ? 'one of these emails' : 'this email'} is typed.</div>
    <h4 style="margin:6px 0">Devices registered (AD Name = ${esc(String(d.person.email).split('@')[0])}): ${d.assets.length}</h4>
    ${d.assets.length ? `<div class="table-wrap"><table><thead><tr><th>Asset</th><th>Device</th><th>Serial</th><th>Last answer</th></tr></thead><tbody>${d.assets.map(a => `<tr>
      <td><b>${esc(a.code || '#' + a.id)}</b></td><td>${esc([a.type, a.model].filter(Boolean).join(' · '))}</td><td class="text-sm">${esc(a.serial || '—')}</td><td>${res(a.confirmation)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="text-muted text-sm">No asset has this AD Name — the person will be asked to confirm they hold no company device.</p>'}
    <h4 style="margin:12px 0 4px">Phones &amp; tablets (Intune): ${d.mobiles.length}
      <select class="form-control" id="mdc-pol" style="display:inline-block;width:auto;margin-left:8px;padding:3px 6px;font-size:12.5px">
        <option value="">Automatic — ${d.turkish ? 'Turkish name → company devices' : 'not Turkish → personal'}</option>
        <option value="company"${d.policy === 'company' ? ' selected' : ''}>Company phone / tablet — must confirm</option>
        <option value="personal"${d.policy === 'personal' ? ' selected' : ''}>Personal — shown only ("also signed in on")</option></select></h4>
    <p class="text-sm text-muted" style="margin:0 0 6px">${d.mode === 'company' ? '📱 They confirm these like their other devices.' : 'ℹ️ Shown to them as "you are also signed in on these devices" — nothing to confirm.'}</p>
    ${d.mobiles.length ? `<div class="table-wrap"><table><thead><tr><th>Device</th><th>OS</th><th>Serial</th><th>Last answer</th></tr></thead><tbody>${d.mobiles.map(m => `<tr>
      <td><b>${esc(m.kind)}</b> ${esc(m.model || m.name)}<div class="text-muted text-sm">${esc(m.name)}</div></td><td class="text-sm">${esc(m.os)}</td><td class="text-sm">${esc(m.serial || '—')}</td>
      <td>${d.mode === 'company' ? res(m.confirmation) : '<span class="text-muted text-sm">info only</span>'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="text-muted text-sm">None in the latest Intune / Entra upload.</p>'}
    ${d.gone.length ? `<p class="text-sm text-muted">Confirmed earlier, no longer registered to them: ${d.gone.map(g => esc(g.asset_label)).join('; ')}</p>` : ''}
    <h4 style="margin:12px 0 4px">Links sent</h4>
    ${d.links.length ? `<ul class="mdc-st">${d.links.map(l => `<li>${mdcDate(l.created_at)} by ${esc(l.created_by)} — ${st(l)}</li>`).join('')}</ul>` : '<p class="text-muted text-sm">None yet.</p>'}
    <div id="mdc-msg"></div>`;
  f.innerHTML = `<span class="text-muted text-sm" style="margin-right:auto">A new link replaces the old one · valid 14 days</span>
    <button class="btn btn-primary" id="mdc-new">📨 Make link &amp; message</button>`;
  document.getElementById('mdc-new').onclick = () => makeConfirmLink(id);
  document.getElementById('mdc-pol').onchange = async (e) => {
    try { await apiPost(`/api/confirm/person/${id}/policy`, { policy: e.target.value }); showToast('Saved'); openConfirm(id); }
    catch { showToast('Could not save', 'error'); }
  };
}

async function makeConfirmLink(id) {
  const btn = document.getElementById('mdc-new'); btn.disabled = true;
  let r;
  try { r = await apiPost(`/api/confirm/person/${id}/link`, {}); }
  catch (e) { let m = 'Could not make the link'; try { m = JSON.parse(e.message).error || m; } catch {} showToast(m, 'error'); btn.disabled = false; return; }
  const first = String(r.name || '').trim();   // full name: name order differs by country
  const until = String(r.expires_at).slice(0, 10);
  const list = r.assets.length ? r.assets.map(a => `${[a.type, a.model].filter(Boolean).join(' ')} — ${a.code || ''}${a.serial ? ' · SN ' + a.serial : ''}`) : [];
  const subject = 'Please confirm your company devices';
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1e293b;line-height:1.5">
<p>Dear ${esc(first || r.name)},</p>
<p>IT keeps a record of the company devices registered to you${list.length ? ` (<b>${list.length}</b> device${list.length > 1 ? 's' : ''})` : ''}. Please take one minute to check the list and confirm.</p>
<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td style="border-radius:6px;background:#1a56db">
<a href="${esc(r.url)}" style="display:inline-block;padding:11px 22px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;background:#1a56db">✅ Check &amp; confirm my devices</a></td></tr></table>
<p style="font-size:13px;color:#475569">The page will ask for your work email (${esc([r.email, r.ad_email].filter(Boolean).join(' or '))}) to make sure it is you. The link is personal — please do not forward it — and works until <b>${esc(until)}</b>.</p>
<p>Thank you,<br>${esc(r.sender)} — IT</p></div>`;
  const text = `Dear ${first || r.name},\n\nIT keeps a record of the company devices registered to you${list.length ? ` (${list.length})` : ''}. Please take one minute to check the list and confirm:\n\n${r.url}\n\nThe page will ask for your work email (${[r.email, r.ad_email].filter(Boolean).join(' or ')}) to make sure it is you. The link is personal — please do not forward it — and works until ${until}.\n\nThank you,\n${r.sender} — IT`;
  const to = [r.email, r.ad_email].filter(Boolean);
  document.getElementById('mdc-msg').innerHTML = `<h4 style="margin:14px 0 6px">Message to send to <b>${esc(to.join(' ; '))}</b> <span class="text-muted text-sm">· subject: ${esc(subject)}</span></h4>
    <div class="mdc-msg">${html}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <button class="btn btn-primary btn-sm" id="mdc-copy">📋 Copy message</button>
      <a class="btn btn-ghost btn-sm" href="mailto:${to.map(encodeURIComponent).join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}">✉️ Open in Outlook (plain text)</a>
      <button class="btn btn-ghost btn-sm" id="mdc-link">🔗 Copy link only</button></div>
    <p class="text-muted text-sm" style="margin-top:6px">Paste into a new Outlook email to <b>${esc(to.join(' ; '))}</b> — the button stays a button. Send it only to ${to.length > 1 ? 'these addresses' : 'this address'}: the page checks the email.</p>`;
  document.getElementById('mdc-copy').onclick = async () => {
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]); showToast('Message copied — paste it into the email'); }
    catch { try { await navigator.clipboard.writeText(text); showToast('Copied as plain text'); } catch { showToast('Copy failed — select the message and copy it', 'error'); } }
  };
  document.getElementById('mdc-link').onclick = async () => { try { await navigator.clipboard.writeText(r.url); showToast('Link copied'); } catch { showToast('Copy failed', 'error'); } };
  btn.textContent = '📨 Make a new link'; btn.disabled = false;
  document.getElementById('mdc-msg').scrollIntoView({ behavior: 'smooth', block: 'start' });
  loadPeople(currentPage || 1);
}

// ── Signed forms of a My devices confirmation (admins / editors) ──
async function openSignedForms(id) {
  const ov = mdcOverlay(); ov.classList.add('open');
  const b = document.getElementById('mdc-b'), f = document.getElementById('mdc-f');
  b.innerHTML = '<p class="text-muted">Loading…</p>'; f.innerHTML = '';
  let d;
  try { d = await apiGet('/api/confirm-forms/person/' + id); }
  catch (e) { let m = 'No signed confirmation found.'; try { m = JSON.parse(e.message).error || m; } catch {} b.innerHTML = `<p class="text-muted">${esc(m)}</p>`; return; }
  document.getElementById('mdc-t').textContent = `📄 Signed forms — ${d.person.name}`;
  const c = d.link_id;
  b.innerHTML = `<div class="sf-stamp">✔ <b>E-signed on My devices</b> by <b>${esc(d.signed.with)}</b> · ${esc(d.signed.at)} UTC · IP ${esc(d.signed.ip)} · ref ${esc(d.signed.ref)}
      ${d.signed.browser ? `<div class="text-muted text-sm">${esc(d.signed.browser)}</div>` : ''}</div>
    <h4 style="margin:12px 0 6px">🧾 Delivery-Acceptance form — all ${d.items.length} device${d.items.length === 1 ? '' : 's'} on one form</h4>
    <div class="sf-btns"><a class="btn btn-primary btn-sm" href="/delivery-form.html?c=${c}" target="_blank" rel="noopener">👁 Preview / print / PDF</a>
      <a class="btn btn-ghost btn-sm" href="/api/confirm-forms/${c}/delivery.xlsx" download>⬇ Excel form</a></div>
    <h4 style="margin:14px 0 6px">📄 Custody Agreement (HQ) — one per device</h4>
    ${d.items.length ? `<div class="table-wrap"><table><thead><tr><th>Device</th><th>Asset</th><th>Serial</th><th></th></tr></thead><tbody>${d.items.map(i => `<tr>
      <td><b>${esc(i.type)}</b> ${esc(i.brand_model)}</td><td>${esc(i.s4 || i.code || '—')}</td><td class="text-sm">${esc(i.serial || '—')}</td>
      <td style="white-space:nowrap"><a class="btn btn-ghost btn-sm" href="/custody-form.html?c=${c}&k=${encodeURIComponent(i.key)}" target="_blank" rel="noopener">👁 Preview / print / PDF</a></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="text-muted text-sm">They answered "Not with me" for every device — nothing to put on a form.</p>'}
    ${d.not_with.length ? `<p class="text-sm" style="color:#b91c1c;margin-top:10px">Not on the forms (answered "Not with me"): ${d.not_with.map(n => esc(n.label) + (n.note ? ` — “${esc(n.note)}”` : '')).join('; ')}</p>` : ''}
    <p class="text-muted text-sm" style="margin-top:10px">To send to the user: open the form → Print → <b>Save as PDF</b>, then attach the PDF to an email to ${esc([d.person.email, d.person.ad_email].filter(Boolean).join(' / '))}.</p>`;
  f.innerHTML = '<button class="btn btn-ghost" onclick="document.getElementById(\'mdc-ov\').classList.remove(\'open\')">Close</button>';
}

// ── My devices: open link for everyone (they type their email) ──
async function openCampaigns(made) {
  const ov = mdcOverlay(); ov.classList.add('open');
  const b = document.getElementById('mdc-b'), f = document.getElementById('mdc-f');
  document.getElementById('mdc-t').textContent = '✉️ My devices — ask everyone to confirm';
  b.innerHTML = '<p class="text-muted">Loading…</p>';
  let d = { list: [], now: '' };
  try { d = await apiGet('/api/confirm/campaigns'); } catch {}
  const countries = [...new Set([...document.querySelectorAll('#filter-country option')].map(o => o.value).filter(Boolean))];
  const st = (c) => (c.revoked ? 'stopped' : c.expires_at < d.now ? 'ended' : `open until ${esc(String(c.expires_at).slice(0, 10))}`);
  b.innerHTML = `<p class="text-sm" style="margin-top:0">One link for everyone: send it in one email / Teams post. Each person opens it, <b>types their company email</b>
      (…@hayat.com.tr or their second email), sees the devices registered to them and presses <b>Confirm</b>. Answers show in this list, the report and the signed forms like the personal links.</p>
    <p class="text-sm" style="margin:0 0 6px">🔁 Each click makes a <b>new link</b>; older open links for the same country stop <b>2 days</b> later — send the newest message.</p>
    <p class="text-sm" style="color:#b45309">⚠ Easier but weaker than the personal 📨 link: anyone who knows a colleague's email could open that colleague's list. Each answer keeps the IP / browser, and wrong emails are limited.</p>
    <div class="qe-grid" style="align-items:end">
      <div class="form-group"><label class="form-label">Name</label><input class="form-control" id="cp-name" placeholder="e.g. Q4 2026 device check"></div>
      <div class="form-group"><label class="form-label">Who</label><select class="form-control" id="cp-country"><option value="">All countries</option>${countries.map(c => `<option>${esc(c)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Open for (days, max 14)</label><input class="form-control" id="cp-days" type="number" min="1" max="14" value="2"></div>
      <div class="form-group"><button class="btn btn-primary" id="cp-make" style="width:100%">✉ Make open link &amp; message</button></div>
    </div>
    <div id="cp-msg"></div>
    <h4 style="margin:14px 0 6px">Open links</h4>
    ${d.list.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Who</th><th>State</th><th>Confirmed</th><th></th></tr></thead><tbody>${d.list.map(c => `<tr>
      <td><b>${esc(c.name)}</b><div class="text-muted text-sm">${esc(String(c.created_at).slice(0, 16))} UTC by ${esc(c.created_by)}</div></td><td>${esc(c.country || 'All countries')}</td>
      <td class="text-sm">${st(c)}</td><td><b>${c.confirmed}</b> <span class="text-muted text-sm">/ ${c.opened} opened</span></td>
      <td style="white-space:nowrap">${!c.revoked && c.expires_at >= d.now ? `<button class="btn btn-ghost btn-sm" onclick="campaignMessage(${jsArg(c.url)}, ${jsArg(c.name)}, ${jsArg(c.expires_at)}, ${jsArg(c.country)})">✉ Message</button>
        <button class="btn btn-ghost btn-sm" onclick="stopCampaign(${c.id})">Stop</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="text-muted text-sm">None yet.</p>'}`;
  f.innerHTML = '<button class="btn btn-ghost" onclick="document.getElementById(\'mdc-ov\').classList.remove(\'open\')">Close</button>';
  document.getElementById('cp-make').onclick = async () => {
    try {
      const r = await apiPost('/api/confirm/campaigns', { name: document.getElementById('cp-name').value, country: document.getElementById('cp-country').value, days: document.getElementById('cp-days').value });
      await openCampaigns(); campaignMessage(r.url, r.name, r.expires_at, r.country);
      if (r.shortened) showToast(`New link made — ${r.shortened} older link${r.shortened > 1 ? 's' : ''} will stop within 2 days`);
    } catch (e) { showToast('Could not make the link', 'error'); }
  };
  if (made) campaignMessage(...made);
}
function campaignMessage(url, name, expires, country) {
  const until = String(expires).slice(0, 10), sender = (window.CURRENT_USER && (window.CURRENT_USER.full_name || window.CURRENT_USER.username)) || 'IT';
  const subject = 'Please confirm your company devices';
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1e293b;line-height:1.5">
<p>Dear colleagues,</p>
<p>IT keeps a record of the company devices (laptops, phones, tablets …) registered to each of us. Please take one minute to check yours and confirm.</p>
<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td style="border-radius:6px;background:#1a56db">
<a href="${esc(url)}" style="display:inline-block;padding:11px 22px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;background:#1a56db">✅ Check &amp; confirm my devices</a></td></tr></table>
<p style="font-size:13px;color:#475569">Type your company email, check the list and press Confirm. Open until <b>${esc(until)}</b>.</p>
<p>Thank you,<br>${esc(sender)} — IT</p></div>`;
  const text = `Dear colleagues,\n\nIT keeps a record of the company devices registered to each of us. Please take one minute to check yours and confirm:\n\n${url}\n\nType your company email, check the list and press Confirm. Open until ${until}.\n\nThank you,\n${sender} — IT`;
  document.getElementById('cp-msg').innerHTML = `<h4 style="margin:12px 0 6px">Message — ${esc(name)} <span class="text-muted text-sm">· subject: ${esc(subject)}</span></h4>
    <div class="mdc-msg">${html}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <button class="btn btn-primary btn-sm" id="cp-copy">📋 Copy message</button>
      <a class="btn btn-ghost btn-sm" href="mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}">✉️ Open in Outlook (plain text)</a>
      <button class="btn btn-ghost btn-sm" id="cp-link">🔗 Copy link only</button></div>`;
  document.getElementById('cp-copy').onclick = async () => {
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]); showToast('Message copied — paste it into the email / Teams post'); }
    catch { try { await navigator.clipboard.writeText(text); showToast('Copied as plain text'); } catch { showToast('Copy failed', 'error'); } }
  };
  document.getElementById('cp-link').onclick = async () => { try { await navigator.clipboard.writeText(url); showToast('Link copied'); } catch { showToast('Copy failed', 'error'); } };
  document.getElementById('cp-msg').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function stopCampaign(id) {
  if (!confirm('Stop this open link? People who did not confirm yet cannot use it any more.')) return;
  try { await apiPost(`/api/confirm/campaigns/${id}/stop`, {}); showToast('Stopped'); openCampaigns(); } catch { showToast('Could not stop', 'error'); }
}

// ── Phase 3 list pattern (js/listkit.js): saved views ───────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  ListKit.savedViews({ key: 'people', mount: '#ui-views', fields: ['search-input', 'filter-country', 'filter-status', 'filter-usertype', 'sort-by'], apply: () => loadPeople(1) });
});

// ── Share with HR: one link per country; HR ticks who no longer works here (routes/hr-review.js) ──────────────────
const HrShare = (() => {
  const $ = (id) => document.getElementById(id);
  const e = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const day = (s) => (s ? String(s).slice(0, 10) : '');
  const me = () => window.CURRENT_USER || {};
  const itAdmin = () => me().team === 'IT' && me().role === 'admin';
  function shell() {
    if ($('hrs-ov')) return;
    document.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="hrs-ov" data-drawer><div class="modal">
      <div class="modal-header"><span class="modal-title">📤 Share the staff list with HR</span><button class="modal-close" type="button" onclick="document.getElementById('hrs-ov').classList.remove('open')">✕</button></div>
      <div class="modal-body"><p class="text-muted text-sm" style="margin:0 0 6px">One link per country. HR opens it without logging in, ticks who no longer works here and presses Send.
        The answers appear at the top of User Inventory, where IT sets each person to <b>No Hayat Member</b>.
        On the same link HR can also do <b>↩ Return — e-signed</b>: the leaver and HR both sign, the asset goes back to Stock / Broken with a PDF record, and IT gets a notification. A link works 14 days; a new link stops the old one.</p>
        <div id="hrs-body"><p class="text-muted">Loading…</p></div></div>
      <div class="modal-footer"><button class="btn btn-ghost" type="button" onclick="document.getElementById('hrs-ov').classList.remove('open')">Close</button></div></div></div>`);
  }
  async function loadLinks() {
    const box = $('hrs-body');
    let d; try { d = await apiGet('/api/hr-review/links'); } catch { box.innerHTML = '<p class="text-muted">IT admins only.</p>'; return; }
    box.innerHTML = d.countries.map(c => {
      const l = c.link, on = l && l.active;
      const state = on ? `<span class="badge badge-active">Shared</span> until ${e(day(l.expires_at))} · opened ${l.opens}× · ${l.answers} answer(s)`
        : l ? `<span class="text-muted">Not shared (${l.closed_at ? 'closed ' + e(day(l.closed_at)) : 'expired ' + e(day(l.expires_at))})</span>` : '<span class="text-muted">Not shared yet</span>';
      return `<div class="hrs-row"><div class="hrs-c">${e(c.country)}</div><div class="hrs-s">${state}
          ${on ? `<input class="hrs-url" readonly value="${e(l.url)}" onclick="this.select()">` : ''}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${on ? `<button class="btn btn-primary btn-sm" type="button" data-copy="${e(l.url)}">Copy link</button><button class="btn btn-ghost btn-sm" type="button" data-close="${l.id}">Stop</button>` : ''}
          <button class="btn ${on ? 'btn-ghost' : 'btn-primary'} btn-sm" type="button" data-share="${e(c.country)}">${on ? 'New link' : 'Share link'}</button></div></div>`;
    }).join('');
  }
  async function open() {
    shell(); $('hrs-ov').classList.add('open'); await loadLinks();
  }
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('#hrs-body button'); if (!b) return;
    try {
      if (b.dataset.copy) { await navigator.clipboard.writeText(b.dataset.copy).catch(() => {}); showToast('Link copied — paste it into your email / Teams message to HR'); return; }
      if (b.dataset.share) {
        if (b.textContent === 'New link' && !confirm(`Make a new link for ${b.dataset.share}? The current link stops working.`)) return;
        const r = await apiPost('/api/hr-review/links', { country: b.dataset.share });
        await navigator.clipboard.writeText(r.url).catch(() => {});
        showToast(`${b.dataset.share}: link shared and copied`);
      }
      if (b.dataset.close) { if (!confirm('Stop this link? HR will not be able to open it any more.')) return; await apiPost(`/api/hr-review/links/${b.dataset.close}/close`, {}); showToast('Link stopped'); }
      loadLinks();
    } catch (err) { let m = 'Could not do that'; try { m = JSON.parse(err.message).error || m; } catch {} showToast(m, 'error'); }
  });

  // HR's answers (open) — at the top of User Inventory for the IT team.
  async function loadReports() {
    const card = $('hrr-card'); if (!card) return;
    let d; try { d = await apiGet('/api/hr-review/reports?status=open'); } catch { card.hidden = true; return; }
    card.hidden = !d.rows.length;
    $('hrr-n').textContent = d.rows.length;
    $('hrr-all').style.display = d.canApply && d.rows.length > 1 ? '' : 'none';
    $('hrr-links').style.display = d.canApply ? '' : 'none';
    $('hrr-body').innerHTML = d.rows.map(r => `<div class="hrr-r">
        <div class="hrr-n"><b>${e(r.cur_name || r.person_name)}</b> <span class="text-muted">${e(r.cur_email || r.person_email)}</span>
          <div class="text-muted text-sm">${e(r.country)} · reported by <b>${e(r.reporter)}</b> on ${e(day(r.created_at))}${r.leaving_date ? ` · last day <b>${e(r.leaving_date)}</b>` : ''}${r.note ? ` · “${e(r.note)}”` : ''}
          ${r.cur_type ? ` · now: ${e(r.cur_type)}` : ''}</div></div>
        ${d.canApply ? `<button class="btn btn-primary btn-sm" type="button" data-apply="${r.id}">Set No Hayat Member</button><button class="btn btn-ghost btn-sm" type="button" data-reject="${r.id}">Not correct</button>` : ''}
      </div>`).join('');
    card.dataset.ids = d.rows.map(r => r.id).join(',');
  }
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('#hrr-card button[data-apply], #hrr-card button[data-reject], #hrr-all'); if (!b) return;
    try {
      if (b.id === 'hrr-all') {
        const ids = ($('hrr-card').dataset.ids || '').split(',').filter(Boolean).map(Number);
        if (!confirm(`Set all ${ids.length} people HR reported to "No Hayat Member"?`)) return;
        await apiPost('/api/hr-review/reports/apply', { ids }); showToast(`${ids.length} set to No Hayat Member`);
      } else if (b.dataset.apply) { await apiPost(`/api/hr-review/reports/${b.dataset.apply}/apply`, {}); showToast('Set to No Hayat Member'); }
      else { await apiPost(`/api/hr-review/reports/${b.dataset.reject}/reject`, {}); showToast('Marked not correct'); }
      loadReports(); if (typeof loadPeople === 'function') loadPeople(1);
    } catch (err) { let m = 'Could not save'; try { m = JSON.parse(err.message).error || m; } catch {} showToast(m, 'error'); }
  });
  document.addEventListener('DOMContentLoaded', () => {
    const t = setInterval(() => { const u = window.CURRENT_USER; if (!u) return; clearInterval(t);
      if (itAdmin()) $('btn-hrshare').style.display = '';
      if (u.team === 'IT') loadReports(); }, 100);
  });
  return { open, reload: loadReports };
})();
