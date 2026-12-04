/* SAP mapping (IT admins): the accounting file (SAP fixed assets) vs the IT assets — routes/sap.js, lib/sap-accounting.js.
   Shows the stored file's mapping; ⬆️ Upload accounting file → preview of the new file → 💾 Save. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const KIND = {
    sapOnly: ['📕 Only in SAP', 'sc-k-gone', 'In the accounting file, not in the app — add the asset, or put the S4 code on the asset that has it.'],
    suggest: ['🔗 Suggested link', 'sc-k-new', 'Not in the app by S4, but the SAP description names this app asset.'],
    notInSap: ['📗 Not in SAP', 'sc-k-changed', 'App asset with an S4 code SAP does not have — disposed in SAP, or a wrong code.'],
    noS4: ['· No S4 code', 'sl-st-none', 'App asset without an S4 code.'],
    matchDiff: ['✏️ Matched, differs', 'sc-k-changed', ''],
    match: ['✅ Matched', 'sl-st-same', ''],
    server: ['🖧 Server / network', 'sl-srv', 'The S4 code is on a server / network device.'],
  };
  const ORDER = ['sapOnly', 'suggest', 'notInSap', 'matchDiff', 'noS4', 'match', 'server'];
  let data = null, show = 'sapOnly', preview = null, file = null, limit = 300;
  const links = new Set();   // "assetId|s4" ticked in the preview
  const kindOf = (x) => (x.kind === 'match' ? (x.diffs.length ? 'matchDiff' : 'match') : x.kind);
  const errText = (e) => { try { return JSON.parse(e.message).error || e.message; } catch { return e.message; } };

  async function load() {
    try { data = await apiGet('/api/sap/mapping'); }
    catch (e) { $('sp-list').innerHTML = `<p class="text-muted">${esc(errText(e) || 'Could not load')}</p>`; return; }
    const l = data.last;
    $('sp-last').innerHTML = l ? `📄 Current SAP list: <b>${esc(l.name || 'accounting file')}</b> · ${l.records} SAP assets · imported <b>${esc(l.at)}</b> UTC by <b>${esc(l.by)}</b>`
      : '<span class="text-muted">No accounting file imported yet — upload it to see the mapping.</span>';
    $('sp-xlsx').style.display = data.counts ? '' : 'none';
    render();
  }

  function current() { return preview || data; }
  function chips() {
    const d = current(); if (!d || !d.counts) { $('sp-chips').innerHTML = ''; return; }
    const n = (k) => d.rows.filter(x => kindOf(x) === k).length;
    if (!n(show)) show = ORDER.find(k => n(k)) || 'match';
    $('sp-chips').innerHTML = `<span class="sl-lab">${preview ? 'Preview' : 'Mapping'}</span>` + ORDER.filter(k => n(k) || k === 'sapOnly')
      .map(k => `<button class="sc-chip${show === k ? ' on' : ''}" data-k="${k}">${KIND[k][0]} <b>${n(k)}</b></button>`).join('')
      + `<span class="text-muted text-sm" style="margin-left:6px">${d.counts.sap} SAP assets · ${d.counts.appAssets} app assets (${esc((d.countries || []).join(', '))})</span>`;
    $('sp-chips').querySelectorAll('[data-k]').forEach(b => b.addEventListener('click', () => { show = b.dataset.k; limit = 300; render(); }));
  }

  const sapCell = (s) => (!s ? '<span class="text-muted">—</span>' : `<b>${esc(s.s4)}</b>${s.quantity > 1 ? ` <span class="sc-k sc-k-new">× ${s.quantity}</span>` : ''}
    <div class="text-sm">${esc(s.description)}</div>
    <div class="text-muted text-sm">${esc(s.purchase_date)} · ${esc(s.currency)} · CC ${esc(s.cost_center)}${s.parts > 1 ? ` · ${s.parts} SAP lines` : ''}</div>`);
  const appCell = (a) => `<div class="sp-app"><a href="/inventory.html?view=${a.id}" target="_blank" rel="noopener">#${a.id}</a>
    <b>${esc(a.asset_s4 || a.asset_code || '—')}</b> ${a.type ? `<span class="badge badge-office" style="font-size:10px">${esc(a.type)}</span>` : ''} ${esc(a.model)}
    <div class="text-muted text-sm">${[a.serial && 'SN ' + a.serial, a.pc, a.user, a.status, [a.country, a.location].filter(Boolean).join(' · '), a.purchase_date && 'bought ' + a.purchase_date].filter(Boolean).map(esc).join(' · ')}</div>
    ${a.asset_description ? `<div class="text-muted text-sm">Description: ${esc(a.asset_description)}</div>` : ''}
    ${a.fromImport ? '<div class="text-sm" style="color:#b45309">Made by the first accounting import</div>' : ''}</div>`;

  function render() {
    chips();
    const d = current();
    if (!d || !d.counts) { $('sp-list').innerHTML = '<div class="card sc-ok">Upload the accounting file to start.</div>'; return; }
    const q = $('sp-q').value.trim().toLowerCase();
    const rows = d.rows.filter(x => kindOf(x) === show && (!q || JSON.stringify(x).toLowerCase().includes(q)));
    const tip = KIND[show][2];
    $('sp-list').innerHTML = (tip ? `<p class="text-muted text-sm" style="margin:4px 0 8px">${tip}</p>` : '')
      + (!rows.length ? '<p class="text-muted">Nothing here.</p>' : `<div class="table-wrap"><table class="sc-table sl-table"><thead><tr>
        ${show === 'suggest' && preview ? '<th style="width:28px"><input type="checkbox" id="sp-all" title="Tick all"></th>' : ''}
        <th>SAP (accounting)</th><th>App</th><th>${show === 'suggest' ? 'Why' : 'Check'}</th></tr></thead><tbody>
        ${rows.slice(0, limit).map(x => {
          const lk = show === 'suggest' && x.app[0] ? `${x.app[0].id}|${x.sap.s4}` : '';
          return `<tr>${show === 'suggest' && preview ? `<td><input type="checkbox" data-link="${esc(lk)}" ${links.has(lk) ? 'checked' : ''}></td>` : ''}
            <td>${sapCell(x.sap)}</td>
            <td>${x.servers ? x.servers.map(v => `<div><a href="/server-inventory.html?view=${v.id}" target="_blank" rel="noopener">S${v.id}</a> ${esc(v.hostname || v.model)} <span class="text-muted text-sm">${esc(v.category)}</span></div>`).join('')
              : (x.app.length ? x.app.map(appCell).join('') : '<span class="text-muted">— not in the app</span>')}</td>
            <td>${x.how ? esc(x.how) : ''}${x.diffs.map(f => `<div class="sc-f text-sm"${f.what === 'dup' ? ' style="color:#b45309"' : ''}>${esc(f.text)}${f.what === 'dup' && !preview ? ` <button class="btn btn-primary btn-sm sp-merge" data-drop="${f.id}" data-keep="${f.keep}" style="padding:1px 8px;font-size:11px">Merge</button>` : ''}</div>`).join('')}</td></tr>`;
        }).join('')}</tbody></table></div>
        ${rows.length > limit ? `<div style="text-align:center;margin-top:10px"><button class="btn btn-ghost btn-sm" id="sp-more">Show more (${rows.length - limit} left)</button></div>` : ''}`);
    $('sp-list').querySelectorAll('.sp-merge').forEach(b => b.addEventListener('click', () => merge(Number(b.dataset.drop), Number(b.dataset.keep))));
    const more = $('sp-more'); if (more) more.addEventListener('click', () => { limit += 300; render(); });
    $('sp-list').querySelectorAll('[data-link]').forEach(c => c.addEventListener('change', () => { c.checked ? links.add(c.dataset.link) : links.delete(c.dataset.link); linkInfo(); }));
    const all = $('sp-all');
    if (all) {
      all.checked = rows.length > 0 && rows.every(x => links.has(`${x.app[0].id}|${x.sap.s4}`));
      all.addEventListener('change', () => { rows.forEach(x => { const k = `${x.app[0].id}|${x.sap.s4}`; all.checked ? links.add(k) : links.delete(k); }); render(); linkInfo(); });
    }
    $('sp-sub').textContent = preview ? 'Preview' : '';
  }
  function linkInfo() { $('sp-linkn').innerHTML = preview && preview.counts.suggest ? `🔗 ${links.size} of ${preview.counts.suggest} suggested link(s) ticked — they get the S4 code` : ''; }

  async function merge(drop, keep) {
    if (!confirm(`Merge asset #${drop} into #${keep}?\n\n• #${drop} was made by the first accounting import (no serial, no user)\n• #${keep} keeps everything it has; its empty fields are filled from #${drop}\n• #${drop} goes to the Recycle Bin (can be restored)\n• Written to History Usage and the audit log`)) return;
    try { const r = await apiPost('/api/sap/merge', { drop, keep }); showToast(`Merged #${r.drop} into #${r.keep}${r.filled.length ? ' · filled ' + r.filled.join(', ') : ''}`); load(); }
    catch (e) { showToast(errText(e) || 'Could not merge', 'error'); }
  }
  function fileToBase64(f) { return new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = bad; r.readAsDataURL(f); }); }
  function pick() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.xlsx,.xls';
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      $('sp-list').innerHTML = `<p class="text-muted">⏳ Reading ${esc(f.name)}…</p>`;
      try {
        file = { name: f.name, b64: await fileToBase64(f) };
        preview = await apiPost('/api/sap/preview', { xlsx_base64: file.b64, name: f.name });
        links.clear(); preview.rows.filter(x => x.kind === 'suggest').forEach(x => links.add(`${x.app[0].id}|${x.sap.s4}`));
        const emptyDates = preview.rows.filter(x => x.kind === 'match').flatMap(x => x.diffs).filter(d => d.what === 'date' && !d.app).length;
        const diffDates = preview.rows.filter(x => x.kind === 'match').flatMap(x => x.diffs).filter(d => d.what === 'date' && d.app).length;
        $('sp-file').innerHTML = `📄 ${esc(f.name)} · sheet “${esc(preview.file.sheet)}” · ${preview.file.lines} lines = ${preview.file.records} SAP assets
          <span class="text-muted">· purchase date: ${emptyDates} empty in the app, ${diffDates} different</span>`;
        $('sp-apply').hidden = false; show = 'sapOnly'; linkInfo(); render();
      } catch (e) { showToast(errText(e) || 'Could not read the file', 'error'); preview = null; render(); }
    };
    inp.click();
  }
  async function save() {
    if (!preview || !file) return;
    const btn = $('sp-save'); btn.disabled = true; btn.textContent = '⏳ Saving…';
    try {
      const r = await apiPost('/api/sap/apply', { xlsx_base64: file.b64, name: file.name, fillDates: $('sp-fill').checked, useSapDates: $('sp-usesap').checked,
        links: [...links].map(k => { const [asset_id, s4] = k.split('|'); return { asset_id: Number(asset_id), s4 }; }) });
      const l = r.last;
      showToast(`Saved: SAP fields on ${l.written} assets · ${l.linked} linked · dates ${l.datesFilled} filled, ${l.datesReplaced} replaced`);
      preview = null; file = null; $('sp-apply').hidden = true; await load();
    } catch (e) { showToast(errText(e) || 'Could not save', 'error'); }
    btn.disabled = false; btn.textContent = '💾 Save';
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('sp-pick').addEventListener('click', pick);
    $('sp-save').addEventListener('click', save);
    $('sp-cancel').addEventListener('click', () => { preview = null; file = null; $('sp-apply').hidden = true; render(); });
    $('sp-q').addEventListener('input', render);
    const t = setInterval(() => {
      const u = window.CURRENT_USER; if (!u) return; clearInterval(t);
      if (u.team !== 'IT' || u.role !== 'admin') { $('sp-pick').disabled = true; $('sp-list').innerHTML = '<p class="text-muted">For IT admins only.</p>'; return; }
      load();
    }, 100);
  });
})();
