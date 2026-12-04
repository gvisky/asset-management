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

  function card() {
    let c = $('snipe-card');
    if (c) return c;
    c = document.createElement('div');
    c.className = 'card'; c.id = 'snipe-card'; c.style.display = 'none';
    c.innerHTML = `
      <div class="sl-head">
        <div>
          <div class="sl-title">📋 Snipe-IT list <span class="text-muted text-sm">· IT admins</span></div>
          <div class="text-muted text-sm">What goes into Snipe-IT: Vietnam assets with an asset code · all Thailand &amp; Malaysia assets ·
            IT servers &amp; network devices (not OT) · rows of the kept old draft. The same rows as the Snipe-IT upload file.</div>
          <div id="sl-last" class="text-sm" style="margin-top:4px"></div>
        </div>
        <div class="sl-btns">
          <a class="btn btn-sm rep-csv" href="/api/reports/snipeit-upload.csv" download title="Upload this in Snipe-IT → Admin → Import. The download is recorded as what Snipe-IT has.">🧾 CSV for Snipe-IT</a>
          <a class="btn btn-sm rep-xlsx" href="/api/reports/snipeit-upload.xlsx" download title="Upload (check) sheet + upload sheet + rows left out. The download is recorded as what Snipe-IT has.">📊 Excel</a>
          <a class="btn btn-sm rep-check" href="/snipeit-check.html" title="What changed since the last export; confirm when Snipe-IT is updated">🔄 Check with Snipe-IT</a>
          <a class="btn btn-sm rep-merge" href="/snipeit-update.html" title="Upload the edited Excel (sheet Upload (check)) to update the app — preview first">⬆️ Update app from file</a>
          <button class="btn btn-ghost btn-sm" id="sl-refresh" title="Load again">↻</button>
        </div>
      </div>
      <div class="sc-chips" id="sl-type"></div>
      <div class="sc-chips" id="sl-state"></div>
      <div class="lk-bar" style="margin-top:10px">
        <div class="search-box" style="min-width:240px;flex:1">
          <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="text" id="sl-q" placeholder="Search asset number, model, user, serial, hostname…">
        </div>
        <select class="filter-select" id="sl-country"><option value="">All countries</option></select>
        <select class="filter-select" id="sl-cat"><option value="">All categories</option></select>
      </div>
      <div id="sl-list"><p class="text-muted">Loading…</p></div>`;
    $('inv-card').insertAdjacentElement('afterend', c);
    $('sl-q').addEventListener('input', () => { limit = PAGE; render(); });
    $('sl-country').addEventListener('change', () => { limit = PAGE; render(); });
    $('sl-cat').addEventListener('change', () => { limit = PAGE; render(); });
    $('sl-refresh').addEventListener('click', load);
    // Downloads change "what Snipe-IT has": reload the states shortly after.
    c.querySelectorAll('a[download]').forEach(a => a.addEventListener('click', () => setTimeout(load, 2500)));
    return c;
  }

  async function load() {
    $('sl-list').innerHTML = '<p class="text-muted">Loading…</p>';
    try { data = await apiGet('/api/reports/snipeit-list'); }
    catch (e) { $('sl-list').innerHTML = `<p class="text-muted">${esc(e.message || 'Could not load')}</p>`; return; }
    const le = data.lastExport;
    $('sl-last').innerHTML = (le
      ? `📤 Last export: <b>${esc(le.at)}</b> UTC by <b>${esc(le.by_user)}</b> · ${le.rows} rows · ${esc(String(le.kind).toUpperCase())}`
      : '📤 <b>No export recorded yet</b> — download the CSV or Excel above and upload it to Snipe-IT; then this list shows what changed.')
      + (data.draft ? ` · 🔀 old draft: ${esc(data.draft.name)} (${data.draft.rows} rows)` : '')
      + (data.gone.length ? ` · <a href="/snipeit-check.html">➖ ${data.gone.length} in Snipe-IT but no longer in the app</a>` : '');
    const opts = (sel, vals, first) => {
      const cur = sel.value;
      sel.innerHTML = `<option value="">${first}</option>` + vals.map(v => `<option${v === cur ? ' selected' : ''}>${esc(v)}</option>`).join('');
    };
    opts($('sl-country'), [...new Set(data.rows.map(countryOf).filter(Boolean))].sort(), 'All countries');
    opts($('sl-cat'), [...new Set(data.rows.map(r => r.vals[4]).filter(Boolean))].sort(), 'All categories');
    render();
  }

  function filtered(ignore) {
    const q = $('sl-q').value.trim().toLowerCase(), co = $('sl-country').value, cat = $('sl-cat').value;
    return data.rows.filter(r => (ignore === 'type' || type === 'all' || r.kind === type)
      && (ignore === 'state' || state === 'all' || r.state === state)
      && (!co || countryOf(r) === co) && (!cat || r.vals[4] === cat)
      && (!q || (r.vals.join(' ') + ' ' + r.codes).toLowerCase().includes(q)));
  }

  function chips() {
    const chip = (k, cur, label, n, attr) => `<button class="sc-chip${cur === k ? ' on' : ''}" data-${attr}="${k}">${label} <b>${n}</b></button>`;
    const byType = filtered('type'), bySt = filtered('state');
    const nT = (k) => byType.filter(r => k === 'all' || r.kind === k).length;
    const nS = (k) => bySt.filter(r => k === 'all' || r.state === k).length;
    $('sl-type').innerHTML = '<span class="sl-lab">Type</span>' + chip('all', type, 'All', nT('all'), 't') + chip('asset', type, '💻 Assets', nT('asset'), 't')
      + chip('server', type, '🖧 Servers &amp; network (IT)', nT('server'), 't') + (nT('old') || type === 'old' ? chip('old', type, '📄 Old draft only', nT('old'), 't') : '');
    const st = data.lastExport ? ['all', 'same', 'changed', 'new', 'nonum'] : ['all', 'noexport', 'nonum'];
    $('sl-state').innerHTML = '<span class="sl-lab">Snipe-IT</span>' + st.map(k => chip(k, state, k === 'all' ? 'All' : STATE[k][0], nS(k), 's')).join('');
    $('sl-type').querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => { type = b.dataset.t; limit = PAGE; render(); }));
    $('sl-state').querySelectorAll('[data-s]').forEach(b => b.addEventListener('click', () => { state = b.dataset.s; limit = PAGE; render(); }));
  }

  function link(r) {
    if (!r.id) return '';
    const page = r.kind === 'server' ? 'server-inventory' : 'inventory';
    return `<a class="text-sm" href="/${page}.html?view=${r.id}" target="_blank" rel="noopener">open</a>`;
  }

  function render() {
    if (!data) return;
    if (state !== 'all' && !(data.lastExport ? ['same', 'changed', 'new', 'nonum'] : ['noexport', 'nonum']).includes(state)) state = 'all';
    chips();
    const rows = filtered();
    if (!rows.length) { $('sl-list').innerHTML = '<p class="text-muted" style="margin-top:12px">Nothing in this filter.</p>'; return; }
    const v = (r, i) => esc(r.vals[i]);
    $('sl-list').innerHTML = `<div class="text-muted text-sm" style="margin:10px 0 6px">${rows.length} row(s)</div>
      <div class="table-wrap"><table class="sc-table sl-table"><thead><tr>
        <th>Type</th><th>Asset Number(SAP)</th><th>Device / Model</th><th>Category</th><th>Username</th><th>Serial</th>
        <th>Status</th><th>Company · Site</th><th>Snipe-IT</th></tr></thead><tbody>
      ${rows.slice(0, limit).map(r => `<tr>
        <td><span class="sl-kind ${KIND[r.kind][1]}">${KIND[r.kind][0]}</span>${r.src === 'both' ? '<div class="text-muted text-sm">+ old draft</div>' : ''}</td>
        <td><b>${v(r, 0) || '<i class="text-muted">none</i>'}</b> ${link(r)}${r.codes ? `<div class="text-muted text-sm">${esc(r.codes)}</div>` : ''}</td>
        <td>${v(r, 1)}${r.vals[2] && r.vals[2] !== r.vals[1] ? `<div class="text-muted text-sm">${v(r, 2)}</div>` : ''}</td>
        <td>${v(r, 4)}</td>
        <td>${v(r, 5)}${r.vals[6] ? `<div class="text-muted text-sm">${v(r, 6)}</div>` : ''}</td>
        <td>${v(r, 7)}</td><td>${v(r, 8)}</td>
        <td>${v(r, 15)}${r.vals[17] ? ` · ${v(r, 17)}` : ''}</td>
        <td><span class="sc-k ${STATE[r.state][1]}">${STATE[r.state][0]}</span>
          ${r.reason ? `<div class="text-muted text-sm">${esc(r.reason)}</div>` : ''}
          ${r.fields.map(f => `<div class="sc-f text-sm"><b>${esc(f.col)}</b>: <span class="sc-old">${esc(f.snipe) || '<i>empty</i>'}</span> → <span class="sc-new">${esc(f.app) || '<i>empty</i>'}</span></div>`).join('')}
          ${r.note ? `<div class="text-muted text-sm">${esc(r.note)}</div>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>
      ${rows.length > limit ? `<div style="text-align:center;margin-top:10px"><button class="btn btn-ghost btn-sm" id="sl-more">Show ${Math.min(PAGE, rows.length - limit)} more (${rows.length - limit} left)</button></div>` : ''}`;
    const more = $('sl-more'); if (more) more.addEventListener('click', () => { limit += PAGE; render(); });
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
