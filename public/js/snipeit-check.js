/* Check with Snipe-IT (IT admins) — the app now vs what Snipe-IT has (the last exported upload file + confirmations).
   GET /api/reports/snipeit-check → changes: new / changed (column by column) / gone. Tick rows → POST …/confirm
   ("Snipe-IT updated") → they no longer show. See lib/snipeit-sync.js. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const KIND = { changed: ['✏️ Changed', 'sc-k-changed'], new: ['➕ New in app', 'sc-k-new'], gone: ['➖ Not in app any more', 'sc-k-gone'] };
  let data = null, show = 'all';
  const picked = new Set();

  async function load() {
    $('sc-list').innerHTML = '<p class="text-muted">Checking…</p>';
    try { data = await apiGet('/api/reports/snipeit-check'); }
    catch (e) { $('sc-list').innerHTML = `<p class="text-muted">${esc(e.message || 'Could not load')}</p>`; return; }
    picked.clear();
    const le = data.lastExport, c = data.counts;
    $('sc-last').innerHTML = le
      ? `📤 Last export of the Snipe-IT upload file: <b>${esc(le.at)}</b> UTC by <b>${esc(le.by_user)}</b> · ${le.rows} assets · ${esc(le.kind.toUpperCase())} · ${esc(le.scope)}
         <span class="text-muted">· Snipe-IT holds ${c.inSnipe} assets for your countries</span>`
      : '📤 <b>No export recorded yet.</b> Download the <a href="/reports.html">Snipe-IT upload file</a> (CSV or Excel) and upload it to Snipe-IT — that becomes the starting point of this check.';
    $('sc-sub').textContent = le ? `${c.changed + c.new + c.gone} to update` : '';
    const chip = (k, label, n) => `<button class="sc-chip${show === k ? ' on' : ''}" data-show="${k}">${label} <b>${n}</b></button>`;
    $('sc-chips').innerHTML = !le ? '' : chip('all', 'All', c.changed + c.new + c.gone) + chip('changed', '✏️ Changed', c.changed)
      + chip('new', '➕ New in app', c.new) + chip('gone', '➖ Not in app any more', c.gone)
      + (data.untagged ? `<span class="text-muted text-sm" style="margin-left:8px">${data.untagged} assets have no asset number and are not in the upload file</span>` : '');
    $('sc-chips').querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => { show = b.dataset.show; load.render(); $('sc-chips').querySelectorAll('[data-show]').forEach(x => x.classList.toggle('on', x === b)); }));
    render();
  }

  function visible() {
    if (!data) return [];
    const q = $('sc-q').value.trim().toLowerCase();
    return data.changes.filter(x => (show === 'all' || x.kind === show)
      && (!q || [x.tag, x.model, x.user, x.country, x.codes].join(' ').toLowerCase().includes(q)));
  }

  function what(x) {
    if (x.kind === 'new') return '<span class="text-muted">Not in Snipe-IT yet — import it (it is in the upload file).</span>';
    if (x.kind === 'gone') return '<span class="text-muted">In Snipe-IT, but the app no longer has this asset number (deleted, or its number changed) — archive / check it in Snipe-IT.</span>';
    return x.fields.map(f => `<div class="sc-f"><b>${esc(f.col)}</b>: <span class="sc-old">${esc(f.snipe) || '<i>empty</i>'}</span> → <span class="sc-new">${esc(f.app) || '<i>empty</i>'}</span></div>`).join('');
  }

  function render() {
    if (!data) return;
    const rows = visible();
    if (!data.lastExport) { $('sc-list').innerHTML = ''; updateBtn(); return; }
    if (!data.changes.length) { $('sc-list').innerHTML = '<div class="card sc-ok">✅ Snipe-IT and the app match — nothing to update.</div>'; updateBtn(); return; }
    if (!rows.length) { $('sc-list').innerHTML = '<p class="text-muted">Nothing in this filter.</p>'; updateBtn(); return; }
    $('sc-list').innerHTML = `<div class="table-wrap"><table class="table sc-table"><thead><tr>
        <th style="width:28px"></th><th>Change</th><th>Asset Number(SAP)</th><th>Model</th><th>User</th><th>Country</th><th>What to update in Snipe-IT</th></tr></thead><tbody>
      ${rows.map(x => `<tr class="${picked.has(x.tag) ? 'sc-picked' : ''}">
        <td><input type="checkbox" data-tag="${esc(x.tag)}" ${picked.has(x.tag) ? 'checked' : ''}></td>
        <td><span class="sc-k ${KIND[x.kind][1]}">${KIND[x.kind][0]}</span></td>
        <td><b>${esc(x.tag)}</b>${x.codes ? `<div class="text-muted text-sm">${esc(x.codes)}</div>` : ''}</td>
        <td>${esc(x.model)}</td><td>${esc(x.user)}</td><td>${esc(x.country)}</td>
        <td>${what(x)}${x.since ? `<div class="text-muted text-sm">Snipe-IT copy: ${esc(x.since)} UTC by ${esc(x.sinceBy)}${x.how === 'confirmed' ? ' (confirmed)' : ' (export)'}</div>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>`;
    $('sc-list').querySelectorAll('input[data-tag]').forEach(cb => cb.addEventListener('change', () => {
      cb.checked ? picked.add(cb.dataset.tag) : picked.delete(cb.dataset.tag);
      cb.closest('tr').classList.toggle('sc-picked', cb.checked); updateBtn();
    }));
    updateBtn();
  }
  load.render = render;

  function updateBtn() {
    const n = picked.size;
    $('sc-confirm').disabled = !n;
    $('sc-confirm').textContent = `✅ Snipe-IT updated (${n})`;
    const vis = visible();
    $('sc-all').checked = vis.length > 0 && vis.every(x => picked.has(x.tag));
  }

  async function confirmPicked() {
    const tags = [...picked]; if (!tags.length) return;
    const btn = $('sc-confirm'); btn.disabled = true; btn.textContent = '⏳ Saving…';
    try {
      const r = await apiPost('/api/reports/snipeit-check/confirm', { tags });
      showToast(`${r.confirmed} asset(s) marked as updated in Snipe-IT`);
      await load();
    } catch (e) { showToast(e.message || 'Could not save', 'error'); updateBtn(); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('sc-q').addEventListener('input', render);
    $('sc-refresh').addEventListener('click', load);
    $('sc-confirm').addEventListener('click', confirmPicked);
    $('sc-all').addEventListener('change', () => { visible().forEach(x => ($('sc-all').checked ? picked.add(x.tag) : picked.delete(x.tag))); render(); });
    const t = setInterval(() => {
      if (!window.CURRENT_USER) return; clearInterval(t);
      if (window.CURRENT_USER.team !== 'IT' || window.CURRENT_USER.role !== 'admin') { $('sc-list').innerHTML = '<p class="text-muted">This check is for IT admins only.</p>'; $('sc-last').textContent = ''; return; }
      load();
    }, 100);
  });
})();
