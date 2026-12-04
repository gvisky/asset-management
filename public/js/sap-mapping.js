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
    ignored: ['🗑 Removed (not IT)', 'sl-st-none', 'Taken out of "Only in SAP" (not IT assets) — SAP and the app are not changed. ↩ Put back shows a row again.'],
  };
  const ORDER = ['sapOnly', 'suggest', 'notInSap', 'matchDiff', 'noS4', 'match', 'server', 'ignored'];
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
        <th>SAP (accounting)</th><th>App</th><th>${show === 'suggest' ? 'Why' : ['sapOnly', 'ignored'].includes(show) && !preview ? 'Action' : 'Check'}</th></tr></thead><tbody>
        ${rows.slice(0, limit).map(x => {
          const lk = show === 'suggest' && x.app[0] ? `${x.app[0].id}|${x.sap.s4}` : '';
          return `<tr>${show === 'suggest' && preview ? `<td><input type="checkbox" data-link="${esc(lk)}" ${links.has(lk) ? 'checked' : ''}></td>` : ''}
            <td>${sapCell(x.sap)}</td>
            <td>${x.servers ? x.servers.map(v => `<div><a href="/server-inventory.html?view=${v.id}" target="_blank" rel="noopener">S${v.id}</a> ${esc(v.hostname || v.model)} <span class="text-muted text-sm">${esc(v.category)}</span></div>`).join('')
              : (x.app.length ? x.app.map(appCell).join('') : '<span class="text-muted">— not in the app</span>')}</td>
            <td>${actions(x)}${x.how ? esc(x.how) : ''}${x.diffs.map(f => `<div class="sc-f text-sm"${f.what === 'dup' ? ' style="color:#b45309"' : ''}>${esc(f.text)}${f.what === 'dup' && !preview ? ` <button class="btn btn-primary btn-sm sp-merge" data-drop="${f.id}" data-keep="${f.keep}" style="padding:1px 8px;font-size:11px">Merge</button>` : ''}</div>`).join('')}</td></tr>`;
        }).join('')}</tbody></table></div>
        ${rows.length > limit ? `<div style="text-align:center;margin-top:10px"><button class="btn btn-ghost btn-sm" id="sp-more">Show more (${rows.length - limit} left)</button></div>` : ''}`);
    $('sp-list').querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
      const x = d.rows.find(r => r.sap && r.sap.s4 === b.dataset.s4); if (!x) return;
      ({ add: openAdd, link: openLink, ignore: ignore, back: putBack })[b.dataset.act](x);
    }));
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

  // ── "Only in SAP": ➕ add to the app · 🔗 link to an app asset · 🗑 remove from the mapping (SAP is not changed) ──
  function actions(x) {
    if (preview || !x.sap) return '';
    const b = (act, label, cls, tip) => `<button class="btn btn-sm ${cls}" data-act="${act}" data-s4="${esc(x.sap.s4)}" title="${tip}">${label}</button>`;
    if (x.kind === 'sapOnly') return `<div class="sp-acts">${b('add', '➕ Add to app', 'btn-primary', 'Make a new asset in the app with this S4 code and SAP\'s description, date and cost center')}
      ${b('link', '🔗 Link', 'btn-ghost', 'The asset is in the app already (other or no S4 code) — give it this S4 code')}
      ${b('ignore', '🗑 Remove', 'btn-danger', 'Not an IT asset — take it out of this list. SAP and the app are not changed; you can put it back')}</div>`;
    if (x.kind === 'ignored') return `<div class="text-sm text-muted">Removed ${esc(x.ignored.at)} UTC by ${esc(x.ignored.by)}${x.ignored.reason ? ` — ${esc(x.ignored.reason)}` : ''}</div>
      <div class="sp-acts">${b('back', '↩ Put back', 'btn-ghost', 'Show it in Only in SAP again')}</div>`;
    return '';
  }
  // Guesses from the SAP description: serial (last serial-like word), type, model.
  const serialOf = (d) => { const t = String(d || '').split(/[\s\-_/,]+/).filter(w => w.length >= 6 && /\d/.test(w) && /^[A-Za-z0-9]+$/.test(w)); return t.length ? t[t.length - 1] : ''; };
  const TYPES = [[/laptop|notebook|thinkpad|yoga|e14|t14|t490|ideapad|latitude|elitebook/i, 'Laptop'], [/desktop|optiplex|m720|m70|thinkcentre|\bpc\b/i, 'Desktop'],
    [/ipad|surface go|tablet/i, 'Tablet'], [/iphone|cell ?fone|phone|galaxy/i, 'Mobile phone'], [/printer/i, 'Printer'], [/screen|monitor/i, 'Screen'],
    [/hand terminal/i, 'Hand terminals'], [/camera|cam\b/i, 'Camera'], [/\bups\b/i, 'UPS'], [/\btv\b/i, 'TV']];
  const typeOf = (d) => (TYPES.find(([re]) => re.test(d)) || [null, ''])[1];
  function dialog(html) {
    let o = $('sp-dlg');
    if (!o) { o = document.createElement('div'); o.className = 'modal-overlay'; o.id = 'sp-dlg'; document.body.appendChild(o); o.addEventListener('click', (e) => { if (e.target === o) o.classList.remove('open'); }); }
    o.innerHTML = `<div class="modal" style="max-width:620px">${html}</div>`;
    o.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => o.classList.remove('open')));
    o.classList.add('open');
    return o;
  }
  const sapHead = (x) => `<div class="sap-box" style="margin-bottom:12px"><b>${esc(x.sap.s4)}</b>${x.sap.quantity > 1 ? ` · quantity ${x.sap.quantity}` : ''} — ${esc(x.sap.description)}
    <div class="text-muted">bought ${esc(x.sap.purchase_date)} · ${esc(x.sap.currency)} · CC ${esc(x.sap.cost_center)} · ${esc(x.sap.country)}</div></div>`;

  function openAdd(x) {
    const d = x.sap.description, serial = serialOf(d);
    const model = d.replace(serial, '').replace(/[\s\-_/,]+$/, '').trim();
    const f = (id, label, val, extra = '') => `<div class="form-group"><label class="form-label">${label}</label><input class="form-control" id="${id}" value="${esc(val)}" ${extra}></div>`;
    const o = dialog(`<div class="modal-header"><span class="modal-title">➕ Add to the app from SAP</span><button class="modal-close" data-close aria-label="Close">✕</button></div>
      <div class="modal-body">${sapHead(x)}
        <div class="form-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          ${f('sa-type', 'Asset Type', typeOf(d), 'list="sa-types"')}${f('sa-model', 'Brand / Model', model)}
          ${f('sa-serial', 'Serial #', serial)}${f('sa-pc', 'Computer No', '')}
          <div class="form-group"><label class="form-label">Location</label><select class="form-control" id="sa-loc"><option value="">—</option><option>Office</option><option>Factory</option></select></div>
          <div class="form-group"><label class="form-label">Status</label><select class="form-control" id="sa-status"><option>Active</option><option>Stock</option><option>Broken</option></select></div>
          ${f('sa-dept', 'Department', '')}${f('sa-user', 'User Name', '')}
        </div>
        <datalist id="sa-types">${['Laptop', 'Desktop', 'Tablet', 'Mobile phone', 'Printer', 'Screen', 'Hand terminals', 'Camera', 'UPS', 'TV', 'IP phone'].map(t => `<option>${t}</option>`).join('')}</datalist>
        <p class="text-muted text-sm" style="margin:8px 0 0">Saved like ➕ Add Asset (audit, History Usage) with Asset S4 ${esc(x.sap.s4)}, Asset Description, Cost Center and Purchase Date from SAP.
          ${x.sap.quantity > 1 ? `<b>SAP quantity is ${x.sap.quantity}</b> — this adds one asset; add the others the same way or with ➕ Add Asset.` : ''}</p></div>
      <div class="modal-footer"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="sa-ok">➕ Add to the app</button></div>`);
    $('sa-ok').addEventListener('click', async () => {
      const btn = $('sa-ok'); btn.disabled = true;
      try {
        const r = await apiPost('/api/sap/add', { s4: x.sap.s4, asset_type: $('sa-type').value, brand_model: $('sa-model').value, serial_no: $('sa-serial').value,
          computer_no: $('sa-pc').value, location: $('sa-loc').value, status: $('sa-status').value, department: $('sa-dept').value, user_name: $('sa-user').value });
        o.classList.remove('open'); showToast(`Asset #${r.id} added with S4 ${x.sap.s4}`); load();
      } catch (e) { showToast(errText(e) || 'Could not add', 'error'); btn.disabled = false; }
    });
  }

  function openLink(x) {
    const o = dialog(`<div class="modal-header"><span class="modal-title">🔗 Link to an asset in the app</span><button class="modal-close" data-close aria-label="Close">✕</button></div>
      <div class="modal-body">${sapHead(x)}
        <input class="form-control" id="sl-find" type="search" placeholder="Search the app: serial, PC no., model, user, ECC / S4 code, #id…" value="${esc(serialOf(x.sap.description))}">
        <div id="sl-found" style="margin-top:10px;max-height:340px;overflow:auto"></div>
        <p class="text-muted text-sm" style="margin:8px 0 0">The asset you pick gets Asset S4 <b>${esc(x.sap.s4)}</b> and SAP's values (empty Purchase Date, Cost Center and Asset Description are filled from SAP); a line is written to its History Usage.</p></div>
      <div class="modal-footer"><button class="btn btn-ghost" data-close>Cancel</button></div>`);
    let t;
    const find = async () => {
      const q = $('sl-find').value.trim(); const box = $('sl-found');
      if (q.length < 2) { box.innerHTML = '<p class="text-muted text-sm">Type at least 2 characters.</p>'; return; }
      box.innerHTML = '<p class="text-muted text-sm">Searching…</p>';
      try {
        const id = /^#?(\d{1,6})$/.exec(q);
        const list = id ? [await apiGet('/api/assets/' + id[1])].filter(Boolean) : (await apiGet('/api/assets?' + new URLSearchParams({ search: q, limit: 15, page: 1 }))).data || [];
        box.innerHTML = !list.length ? '<p class="text-muted text-sm">No asset found — try the serial, the PC no. or the user.</p>' : list.map(a => `<div class="sp-pick">
            <div><a href="/inventory.html?view=${a.id}" target="_blank" rel="noopener">#${a.id}</a> <b>${esc(a.asset_s4 || a.asset_code || 'no code')}</b>
              ${a.asset_type ? `<span class="badge badge-office" style="font-size:10px">${esc(a.asset_type)}</span>` : ''} ${esc(a.brand_model)}
              <div class="text-muted text-sm">${[a.serial_no && 'SN ' + a.serial_no, a.computer_no, a.user_name, a.status, a.country, a.asset_description].filter(Boolean).map(esc).join(' · ')}</div></div>
            <button class="btn btn-primary btn-sm" data-pick="${a.id}">Link</button></div>`).join('');
        box.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', async () => {
          const a = list.find(z => String(z.id) === b.dataset.pick);
          if (a.asset_s4 && a.asset_s4 !== x.sap.s4 && !confirm(`Asset #${a.id} has S4 ${a.asset_s4} now. Change it to ${x.sap.s4}?`)) return;
          b.disabled = true;
          try { await apiPost('/api/sap/link', { s4: x.sap.s4, asset_id: a.id }); o.classList.remove('open'); showToast(`Asset #${a.id} linked to S4 ${x.sap.s4}`); load(); }
          catch (e) { showToast(errText(e) || 'Could not link', 'error'); b.disabled = false; }
        }));
      } catch (e) { box.innerHTML = `<p class="text-muted text-sm">${esc(errText(e) || 'Search failed')}</p>`; }
    };
    $('sl-find').addEventListener('input', () => { clearTimeout(t); t = setTimeout(find, 300); });
    find();
  }

  async function ignore(x) {
    const reason = prompt(`Remove ${x.sap.s4} "${x.sap.description}" from Only in SAP?\n\nOnly this list changes — SAP and the app are not touched; you can put it back.\n\nReason (optional), e.g. "not an IT asset":`, 'Not an IT asset');
    if (reason === null) return;
    try { await apiPost('/api/sap/ignore', { s4s: [x.sap.s4], reason }); showToast(`${x.sap.s4} removed from Only in SAP`); load(); }
    catch (e) { showToast(errText(e) || 'Could not save', 'error'); }
  }
  async function putBack(x) {
    try { await apiPost('/api/sap/unignore', { s4s: [x.sap.s4] }); showToast(`${x.sap.s4} is back in Only in SAP`); load(); }
    catch (e) { showToast(errText(e) || 'Could not save', 'error'); }
  }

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
