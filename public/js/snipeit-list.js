/* Assets → "Snipe-IT list" (IT admins only): every record that belongs in Snipe-IT, apart from the app's own lists.
   Vietnam assets with an asset code, all Thailand / Malaysia assets, IT servers & network devices (not OT), plus the
   kept old draft — the rows of the Snipe-IT upload file — with where each stands against Snipe-IT.
   GET /api/reports/snipeit-list (routes/reports.js). The tab is a button next to "By user | List"; while it is open the
   normal list card is hidden. ?tab=snipe opens it. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const STATE = {
    same: ['✅ Same as Snipe-IT', 'sl-st-same'], changed: ['✏️ Changed', 'sc-k-changed'], new: ['➕ Not in Snipe-IT yet', 'sc-k-new'],
    nonum: ['⛔ Not in upload', 'sc-k-gone'], noexport: ['· No export yet', 'sl-st-none'],
  };
  const KIND = { asset: ['Asset', 'sl-ast'], server: ['Server / network', 'sl-srv'], old: ['Old draft only', 'sl-old'] };
  const PAGE = 200;
  let data = null, open = false, type = 'all', state = 'all', limit = PAGE;
  const countryOf = (r) => String(r.vals[15] || '').replace(/^hayat\s+/i, '');
  const hide = (el, h) => { if (el) el.style.display = h ? 'none' : ''; };

  const SVG = {
    view: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    edit: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    del: '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    search: '<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  };
  let bulk = null, serverOpened = false;

  function card() {
    let c = $('snipe-card');
    if (c) return c;
    c = document.createElement('div');
    c.className = 'card'; c.id = 'snipe-card'; c.style.display = 'none';
    c.innerHTML = `
      <div class="sl-top">
        <div class="sl-head">
          <div>
            <div class="sl-title">📋 Snipe-IT list <span class="text-muted text-sm">· IT admins</span></div>
            <div class="text-muted text-sm">What goes into Snipe-IT: Vietnam assets with an asset code · all Thailand &amp; Malaysia assets ·
              IT servers &amp; network devices (not OT) · rows of the kept old draft. ✎ Edit changes the record in the app;
              🗑 only takes it out of the Snipe-IT list — the record stays in the app.</div>
            <div id="sl-last" class="text-sm" style="margin-top:4px"></div>
          </div>
          <div class="sl-btns">
            <a class="btn btn-sm rep-csv" href="/api/reports/snipeit-upload.csv" download title="Upload this in Snipe-IT → Admin → Import. The download is recorded as what Snipe-IT has.">🧾 CSV for Snipe-IT</a>
            <a class="btn btn-sm rep-xlsx" href="/api/reports/snipeit-upload.xlsx" download title="Upload (check) sheet + upload sheet + rows left out. The download is recorded as what Snipe-IT has.">📊 Excel</a>
            <a class="btn btn-sm rep-check" href="/snipeit-check.html" title="What changed since the last export; confirm when Snipe-IT is updated">🔄 Check with Snipe-IT</a>
            <a class="btn btn-sm rep-merge" href="/snipeit-update.html" title="Upload the edited Excel (sheet Upload (check)) to update the app — preview first">⬆️ Update app from file</a>
          </div>
        </div>
        <div class="sc-chips" id="sl-type"></div>
        <div class="sc-chips" id="sl-state"></div>
      </div>
      <div class="lk-bar">
        <div class="search-box" style="min-width:240px;flex:1">${SVG.search}
          <input type="text" id="sl-q" placeholder="Search asset number, user, serial, model, hostname…">
        </div>
        <select class="filter-select" id="sl-country"></select>
        <select class="filter-select" id="sl-loc"></select>
        <select class="filter-select" id="sl-status"></select>
        <select class="filter-select" id="sl-cat"></select>
        <button type="button" class="btn btn-ghost btn-sm lk-more-b" data-lk-more="#sl-more-row" aria-controls="sl-more-row">⚙ Filters <span class="lk-n" hidden></span></button>
        <button class="btn btn-ghost btn-sm" id="sl-refresh" title="Load again">↻</button>
        <button class="btn btn-ghost btn-sm" id="sl-reset">Reset</button>
      </div>
      <div class="lk-bar lk-bar2" id="sl-more-row" hidden>
        <select class="filter-select" id="sl-model"></select>
        <select class="filter-select" id="sl-dept"></select>
        <select class="filter-select" id="sl-cc"></select>
        <select class="filter-select" id="sl-sort" title="Order of the list" data-lk-ignore="1">
          <option value="">Sort: as the upload file (by category)</option>
          <option value="updated">Sort: last updated first</option>
          <option value="created">Sort: newest added first</option>
          <option value="id">Sort: # (1 → …)</option>
          <option value="tag">Sort: Asset Number(SAP)</option>
        </select>
      </div>
      <div class="table-wrap">
        <table class="inv-table sl-table">
          <thead><tr>
            <th><input type="checkbox" class="lk-all" id="sl-all" title="Select all on this page" aria-label="Select all on this page"> #</th>
            <th>Last updated</th><th>Asset Number(SAP)</th><th>Brand / Model</th><th>Computer No / Host</th><th>Country / Site</th>
            <th>Department</th><th>User <span class="th-sub">· AD name</span></th><th>Serial #</th><th>Status</th><th>Snipe-IT</th><th>Actions</th>
          </tr></thead>
          <tbody id="sl-tbody"><tr><td colspan="12" class="empty-state">Loading…</td></tr></tbody>
        </table>
      </div>
      <div style="padding:12px 20px;border-top:1px solid var(--border);display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="page-info" id="sl-info"></span><div style="flex:1"></div><div id="sl-more-box"></div>
      </div>`;
    $('inv-card').insertAdjacentElement('afterend', c);
    const again = () => { limit = PAGE; render(); };
    $('sl-q').addEventListener('input', again);
    ['sl-country', 'sl-loc', 'sl-status', 'sl-cat', 'sl-model', 'sl-dept', 'sl-cc', 'sl-sort'].forEach(id => $(id).addEventListener('change', again));
    if (window.ListKit && ListKit.initMore) ListKit.initMore();
    $('sl-refresh').addEventListener('click', load);
    $('sl-reset').addEventListener('click', () => {
      $('sl-q').value = ''; ['sl-country', 'sl-loc', 'sl-status', 'sl-cat', 'sl-model', 'sl-dept', 'sl-cc', 'sl-sort'].forEach(id => { $(id).value = ''; });
      type = 'all'; state = 'all'; again();
    });
    // Downloads change "what Snipe-IT has": reload the states shortly after.
    c.querySelectorAll('a[download]').forEach(a => a.addEventListener('click', () => setTimeout(load, 2500)));
    c.addEventListener('click', onAction);
    if (window.ListKit && ListKit.bulk) {
      bulk = ListKit.bulk({ tbody: '#sl-tbody', all: '#sl-all', noun: 'row',
        actions: [{ label: '🗑 Remove from Snipe-IT list', danger: true, run: (idx) => remove(idx.map(i => data.rows[i]).filter(Boolean)) }] });
    }
    return c;
  }

  async function load() {
    $('sl-tbody').innerHTML = '<tr><td colspan="12" class="empty-state">Loading…</td></tr>';
    try { data = await apiGet('/api/reports/snipeit-list'); }
    catch (e) { $('sl-tbody').innerHTML = `<tr><td colspan="12" class="empty-state">${esc(e.message || 'Could not load')}</td></tr>`; return; }
    if (bulk) bulk.clear();
    data.rows.forEach((r, i) => { r.i = i; });
    const le = data.lastExport;
    $('sl-last').innerHTML = (le
      ? `📤 Last export: <b>${esc(le.at)}</b> UTC by <b>${esc(le.by_user)}</b> · ${le.rows} rows · ${esc(String(le.kind).toUpperCase())}`
      : '📤 <b>No export recorded yet</b> — download the CSV or Excel and upload it to Snipe-IT; then this list shows what changed.')
      + (data.draft ? ` · 🔀 old draft: ${esc(data.draft.name)} (${data.draft.rows} rows)` : '')
      + (data.gone.length ? ` · <a href="/snipeit-check.html">➖ ${data.gone.length} in Snipe-IT but not on this list any more — archive them in Snipe-IT</a>` : '');
    render();
  }

  const no0 = (v) => { const t = String(v == null ? '' : v).trim(); return t === '0' ? '' : t; };   // "0" = not filled in (old Thailand / Malaysia data)
  // Values for the filters, from the record when there is one (else the Snipe-IT row).
  const F = {
    country: (r) => (r.rec && r.rec.country) || countryOf(r),
    loc: (r) => { const v = String((r.rec && r.rec.location) || r.vals[17] || '').trim(); return v === '0' ? '' : v; },
    status: (r) => (r.rec && r.rec.status) || r.vals[8],
    cat: (r) => r.vals[4] || 'Not set',
    model: (r) => String((r.rec && r.rec.brand_model) || r.vals[2] || '').trim(),
    dept: (r) => no0((r.rec && (r.kind === 'server' ? r.rec.role : r.rec.department)) || ''),
    cc: (r) => no0((r.rec && r.rec.cost_center) || r.vals[9] || ''),
  };
  const SEL = { country: 'sl-country', loc: 'sl-loc', status: 'sl-status', cat: 'sl-cat', model: 'sl-model', dept: 'sl-dept', cc: 'sl-cc' };
  const FIRST = { country: 'All Countries', loc: 'All Locations', status: 'All Statuses', cat: 'All Categories',
    model: 'All Models', dept: 'All Departments', cc: 'All Cost Centers' };
  const SORT = {
    updated: (a, b) => String((b.rec && (b.rec.updated_at || b.rec.created_at)) || '').localeCompare(String((a.rec && (a.rec.updated_at || a.rec.created_at)) || '')),
    created: (a, b) => String((b.rec && b.rec.created_at) || '').localeCompare(String((a.rec && a.rec.created_at) || '')),
    id: (a, b) => (a.kind === b.kind ? (a.id || 0) - (b.id || 0) : a.kind.localeCompare(b.kind)),
    tag: (a, b) => String(a.vals[0] || '~').localeCompare(String(b.vals[0] || '~'), undefined, { numeric: true }),
  };

  function filtered(ignore) {
    const q = $('sl-q').value.trim().toLowerCase();
    return data.rows.filter(r => (ignore === 'type' || type === 'all' || r.kind === type)
      && (ignore === 'state' || state === 'all' || r.state === state)
      && Object.keys(SEL).every(k => ignore === k || !$(SEL[k]).value || F[k](r) === $(SEL[k]).value)
      && (!q || (r.vals.join(' ') + ' ' + r.codes + ' ' + (r.rec ? Object.values(r.rec).join(' ') : '')).toLowerCase().includes(q)));
  }

  function selects() {
    for (const k of Object.keys(SEL)) {
      const sel = $(SEL[k]), cur = sel.value, n = new Map();
      filtered(k).forEach(r => { const v = F[k](r); if (v) n.set(v, (n.get(v) || 0) + 1); });
      if (cur && !n.has(cur)) n.set(cur, 0);
      sel.innerHTML = `<option value="">${FIRST[k]}</option>` + [...n.keys()].sort().map(v => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(v)} (${n.get(v)})</option>`).join('');
    }
  }

  function chips() {
    const chip = (k, cur, label, n, attr) => `<button class="sc-chip${cur === k ? ' on' : ''}" data-${attr}="${k}">${label} <b>${n}</b></button>`;
    const byType = filtered('type'), bySt = filtered('state');
    const nT = (k) => byType.filter(r => k === 'all' || r.kind === k).length;
    const nS = (k) => bySt.filter(r => k === 'all' || r.state === k).length;
    $('sl-type').innerHTML = '<span class="sl-lab">Type</span>' + chip('all', type, 'All', nT('all'), 't') + chip('asset', type, '💻 Assets', nT('asset'), 't')
      + chip('server', type, '🖧 Servers &amp; network (IT)', nT('server'), 't') + (nT('old') || type === 'old' ? chip('old', type, '📄 Old draft only', nT('old'), 't') : '');
    const st = data.lastExport ? ['all', 'same', 'changed', 'new', 'nonum'] : ['all', 'noexport', 'nonum'];
    $('sl-state').innerHTML = '<span class="sl-lab">Snipe-IT</span>' + st.map(k => chip(k, state, k === 'all' ? 'All' : STATE[k][0], nS(k), 's')).join('')
      + (data.removed.length || state === 'removed' ? chip('removed', state, '🗑 Removed from list', data.removed.length, 's') : '');
    $('sl-type').querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => { type = b.dataset.t; limit = PAGE; render(); }));
    $('sl-state').querySelectorAll('[data-s]').forEach(b => b.addEventListener('click', () => { state = b.dataset.s; limit = PAGE; render(); }));
  }

  // One row, in the columns of the normal asset list.
  function rowHtml(r) {
    const a = r.rec || {}, srv = r.kind === 'server', old = r.kind === 'old';
    const num = r.vals[0] ? `<code style="font-size:12px;color:var(--brand)">${esc(r.vals[0])}</code>` : '<span class="text-muted">— no number</span>';
    const codes = r.codes ? `<br><span class="text-muted" style="font-size:10.5px">${esc(r.codes)}</span>` : '';
    const cat = r.vals[4] ? `<span class="badge ${srv ? 'sl-srv' : 'badge-office'}" style="font-size:10px">${esc(r.vals[4])}</span><br>` : '';
    const country = F.country(r), loc = F.loc(r);
    const label = r.vals[0] || a.hostname || a.brand_model || r.vals[2] || r.vals[1];
    return `<tr data-key="${esc(r.key)}" class="${r.state === 'changed' ? 'sl-row-changed' : ''}">
      <td class="text-muted text-sm lk-idc"><input type="checkbox" class="lk-sel" data-id="${r.i}" aria-label="Select row">${old ? '' : (srv ? 'S' : '') + r.id}</td>
      <td class="when-cell">${r.rec ? whenCell(a.created_at, a.updated_at, null) : '<span class="text-muted">—</span>'}
        <div><span class="sl-kind ${KIND[r.kind][1]}">${KIND[r.kind][0]}</span>${r.src === 'both' ? ' <span class="text-muted text-sm">+ old draft</span>' : ''}</div></td>
      <td>${a.fields_locked ? '<span title="Locked — Serial/Brand/Asset Code frozen">🔒</span> ' : ''}${num}${codes}</td>
      <td>${cat}${esc(a.brand_model || r.vals[2] || r.vals[1]) || '—'}</td>
      <td class="text-muted text-sm">${srv ? `${esc(a.hostname) || '—'}${a.ip_address ? `<br>${esc(a.ip_address)}` : ''}` : esc(a.computer_no) || '—'}</td>
      <td>${country ? `<span class="badge badge-factory">${esc(country)}</span>` : '—'}${loc ? `<div style="margin-top:3px">${typeof locationBadge === 'function' ? locationBadge(loc) : esc(loc)}</div>` : ''}</td>
      <td class="truncate" title="${esc(a.department || a.role || '')}">${esc(srv ? a.role : a.department) || '—'}${r.vals[9] ? `<br><span class="text-muted" style="font-size:10.5px">CC ${esc(r.vals[9])}</span>` : ''}</td>
      <td>${a.user_locked ? '<span title="Locked — User/AD changed">🔒</span> ' : ''}${esc(a.user_name || (old ? r.vals[5] : '')) || '—'}<div class="text-muted text-sm">${esc(a.ad_name || (srv || old ? '' : r.vals[5])) || ''}${r.vals[6] ? ` · ${esc(r.vals[6])}` : ''}</div></td>
      <td class="text-muted text-sm">${esc(a.serial_no || r.vals[7]) || '—'}</td>
      <td>${r.rec && typeof statusBadge === 'function' ? statusBadge(a.status) : esc(r.vals[8]) || '—'}</td>
      <td><span class="sc-k ${STATE[r.state][1]}">${STATE[r.state][0]}</span>
        ${r.reason ? `<div class="text-muted text-sm">${esc(r.reason)}</div>` : ''}
        ${r.fields.map(f => `<div class="sc-f text-sm"><b>${esc(f.col)}</b>: <span class="sc-old">${esc(f.snipe) || '<i>empty</i>'}</span> → <span class="sc-new">${esc(f.app) || '<i>empty</i>'}</span></div>`).join('')}
        ${r.note ? `<div class="text-muted text-sm">${esc(r.note)}</div>` : ''}</td>
      <td><div style="display:flex;gap:6px">
        ${old ? '' : `<button class="btn btn-ghost btn-sm" data-act="view" title="View">${SVG.view}</button>
        <button class="btn btn-ghost btn-sm" data-act="edit" title="Edit the ${srv ? 'server' : 'asset'} in the app (saved to the app; shows here as Changed until Snipe-IT is updated)">${SVG.edit}</button>`}
        <button class="btn btn-danger btn-sm" data-act="remove" data-label="${esc(label)}" title="Remove from the Snipe-IT list only — the ${srv ? 'server' : 'asset'} stays in the app">${SVG.del}</button>
      </div></td>
    </tr>`;
  }

  function render() {
    if (!data) return;
    if (!['all', 'removed'].includes(state) && !(data.lastExport ? ['same', 'changed', 'new', 'nonum'] : ['noexport', 'nonum']).includes(state)) state = 'all';
    selects(); chips();
    $('sl-all').closest('th').style.visibility = state === 'removed' ? 'hidden' : '';
    if (state === 'removed') return renderRemoved();
    const rows = filtered(), sort = SORT[$('sl-sort').value];
    if (sort) rows.sort(sort);
    $('sl-info').textContent = `${rows.length} row(s)${rows.length > limit ? ` · showing ${limit}` : ''}`;
    $('sl-tbody').innerHTML = rows.length ? rows.slice(0, limit).map(rowHtml).join('')
      : '<tr><td colspan="12"><div class="empty-state"><p>Nothing in this filter.</p></div></td></tr>';
    $('sl-more-box').innerHTML = rows.length > limit ? `<button class="btn btn-ghost btn-sm" id="sl-more">Show ${Math.min(PAGE, rows.length - limit)} more (${rows.length - limit} left)</button>` : '';
    const more = $('sl-more'); if (more) more.addEventListener('click', () => { limit += PAGE; render(); });
  }

  // Records taken out of the list — put them back.
  function renderRemoved() {
    $('sl-info').textContent = `${data.removed.length} removed from the Snipe-IT list (still in the app)`;
    $('sl-more-box').innerHTML = '';
    $('sl-tbody').innerHTML = !data.removed.length ? '<tr><td colspan="12"><div class="empty-state"><p>Nothing removed.</p></div></td></tr>'
      : data.removed.map(x => {
        const [kind, id] = x.key.split(':');
        return `<tr data-key="${esc(x.key)}">
          <td class="text-muted text-sm">${kind === 'old' ? '' : (kind === 'server' ? 'S' : '') + esc(id)}</td>
          <td class="text-sm">${esc(x.at)} UTC<div class="text-muted">${esc(x.by)}</div></td>
          <td><code style="font-size:12px;color:var(--brand)">${esc(x.label) || '—'}</code></td>
          <td colspan="5"><span class="sl-kind ${KIND[kind] ? KIND[kind][1] : ''}">${KIND[kind] ? KIND[kind][0] : esc(kind)}</span>
            ${x.country ? ` <span class="badge badge-factory">${esc(x.country)}</span>` : ''}
            ${kind !== 'old' ? ` <a class="text-sm" href="/${kind === 'server' ? 'server-inventory' : 'inventory'}.html?view=${esc(id)}" target="_blank" rel="noopener">open</a>` : ''}</td>
          <td colspan="3" class="text-muted text-sm">Not in the upload file. If Snipe-IT has it, it shows in 🔄 Check with Snipe-IT as ➖ — archive it there.</td>
          <td><button class="btn btn-ghost btn-sm" data-act="restore" title="Put back on the Snipe-IT list">↩ Put back</button></td>
        </tr>`;
      }).join('');
  }

  async function onAction(e) {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const key = b.closest('tr').dataset.key;
    if (b.dataset.act === 'restore') {
      try { await apiPost('/api/reports/snipeit-list/restore', { keys: [key] }); showToast('Back on the Snipe-IT list'); load(); }
      catch (err) { showToast(err.message || 'Could not save', 'error'); }
      return;
    }
    const r = data.rows.find(x => x.key === key); if (!r) return;
    if (b.dataset.act === 'remove') return remove([r]);
    if (r.kind === 'server') {   // servers are edited on their own page
      if (b.dataset.act === 'edit') serverOpened = true;
      window.open(`/server-inventory.html?${b.dataset.act === 'edit' ? 'edit' : 'view'}=${r.id}`, '_blank', 'noopener');
      return;
    }
    if (b.dataset.act === 'view' && typeof onView === 'function') onView(r.id);
    if (b.dataset.act === 'edit' && typeof onEdit === 'function') onEdit(r.id);
  }

  async function remove(rows) {
    if (!rows.length) return;
    const names = rows.slice(0, 5).map(r => r.vals[0] || (r.rec && (r.rec.hostname || r.rec.brand_model)) || r.vals[2]).join(', ') + (rows.length > 5 ? ` … (${rows.length})` : '');
    if (!confirm(`Remove from the Snipe-IT list?\n\n${names}\n\nOnly the Snipe-IT list changes: the ${rows.length === 1 ? 'record stays' : 'records stay'} in the app, nothing is deleted. You can put ${rows.length === 1 ? 'it' : 'them'} back under 🗑 Removed from list.`)) return;
    try {
      const r = await apiPost('/api/reports/snipeit-list/remove', { items: rows.map(x => ({
        key: x.key, tag: x.vals[0], country: countryOf(x),
        label: x.vals[0] || (x.rec && (x.rec.hostname || x.rec.brand_model)) || x.vals[2] || x.vals[1] })) });
      showToast(`${r.removed} removed from the Snipe-IT list (still in the app)`);
      load();
    } catch (err) { showToast(err.message || 'Could not save', 'error'); }
  }

  // Open / close the tab: the normal list (card, tools, stats) is hidden while the Snipe-IT list is shown.
  function setOpen(on) {
    open = on;
    card().style.display = on ? '' : 'none';
    hide($('inv-card'), on); hide(document.querySelector('.lk-tools'), on); hide($('summary-grid'), on);
    const tab = $('tab-snipe'), vm = $('view-mode');
    tab.classList.toggle('on', on); tab.setAttribute('aria-selected', String(on));
    document.querySelectorAll('.lk-tablist [data-vm]').forEach(t => {
      const sel = !on && vm && t.dataset.vm === vm.value;
      t.classList.toggle('on', sel); t.setAttribute('aria-selected', String(sel));
    });
    try { localStorage.setItem('assetSnipeOpen', on ? '1' : ''); } catch { /* ignore */ }
    if (on && !data) load();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const orig = window.loadAssets;
    if (typeof orig === 'function') window.loadAssets = function () { const p = orig.apply(this, arguments); if (open && data) load(); return p; };
    // Back from editing a server in its own tab: load again so the change shows.
    window.addEventListener('focus', () => { if (open && data && serverOpened) { serverOpened = false; load(); } });
    const t = setInterval(() => {
      if (!window.CURRENT_USER) return; clearInterval(t);
      if (typeof isITAdmin !== 'function' || !isITAdmin()) return;
      const list = document.querySelector('.lk-tablist'); if (!list) return;
      list.insertAdjacentHTML('beforeend', '<button type="button" role="tab" id="tab-snipe" aria-selected="false" title="IT admins: the records that go into Snipe-IT">Snipe-IT list</button>');
      $('tab-snipe').addEventListener('click', () => { if (!open) setOpen(true); });
      // "By user" / "List" close it (also when that view is already the chosen one).
      list.querySelectorAll('[data-vm]').forEach(b => b.addEventListener('click', () => { if (open) setOpen(false); }, true));
      let want = false;
      try { want = new URLSearchParams(location.search).get('tab') === 'snipe' || localStorage.getItem('assetSnipeOpen') === '1'; } catch { /* ignore */ }
      if (want && !new URLSearchParams(location.search).get('view')) setOpen(true);
    }, 100);
  });
})();
