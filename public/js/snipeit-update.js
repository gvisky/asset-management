/* Update assets / servers from an edited Snipe-IT upload file (IT admins).
   Choose the Excel → POST /api/reports/snipeit-apply/preview (nothing saved) → per asset: app value → file value →
   tick → POST …/apply (each asset saved through the normal asset edit). See lib/snipeit-apply.js. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let items = [], show = 'change';
  const picked = new Set(), result = new Map();

  const errText = (e) => { try { return JSON.parse(e.message).error || e.message; } catch { return e.message; } };
  function fileToBase64(f) {
    return new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = bad; r.readAsDataURL(f); });
  }

  function pick() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.xlsx,.xls';
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      $('su-file').innerHTML = `⏳ Reading <b>${esc(f.name)}</b>…`; $('su-list').innerHTML = '';
      try {
        const r = await apiPost('/api/reports/snipeit-apply/preview', { xlsx_base64: await fileToBase64(f) });
        items = r.items; picked.clear(); result.clear();
        items.forEach(x => { if (x.changes && x.changes.length && !x.problems.length) picked.add(x.key); });
        $('su-file').innerHTML = `📄 <b>${esc(f.name)}</b> · sheet “${esc(r.sheet)}” · ${r.rows} rows`;
        render();
      } catch (e) { $('su-file').textContent = '⚠️ ' + (errText(e) || 'Could not read the file'); }
    };
    inp.click();
  }

  const kindOf = (x) => (x.skip ? 'skip' : x.problems && x.problems.length ? 'problem' : x.changes.length ? 'change' : 'info');
  function counts() {
    const c = { change: 0, problem: 0, skip: 0, info: 0 }; items.forEach(x => c[kindOf(x)]++); return c;
  }
  function visible() {
    const q = $('su-q').value.trim().toLowerCase();
    return items.filter(x => (show === 'all' || kindOf(x) === show) && (!q || [x.tag, x.model].join(' ').toLowerCase().includes(q)));
  }

  function render() {
    const c = counts();
    const chip = (k, label, n) => `<button class="sc-chip${show === k ? ' on' : ''}" data-show="${k}">${label} <b>${n}</b></button>`;
    $('su-chips').innerHTML = !items.length ? (result.size ? '' : '<span class="text-muted text-sm">No edited cells found — the file matches the app.</span>')
      : chip('change', '✏️ To save', c.change) + chip('problem', '⚠️ Needs a fix', c.problem) + chip('skip', '⏭️ Not in the app', c.skip)
        + chip('info', 'ℹ️ Not kept in the app', c.info) + chip('all', 'All', items.length);
    $('su-chips').querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => { show = b.dataset.show; render(); }));
    $('su-bar').hidden = !items.length;
    $('su-sub').textContent = items.length ? `${c.change} record(s) to save` : '';
    const rows = visible();
    $('su-list').innerHTML = !items.length ? '' : !rows.length ? '<p class="text-muted">Nothing in this filter.</p>'
      : `<div class="table-wrap"><table class="sc-table"><thead><tr><th style="width:28px"></th><th>Line</th><th>Asset</th><th>Model</th><th>What will change in the app</th></tr></thead><tbody>
      ${rows.map(x => {
        const res = result.get(x.key), can = kindOf(x) === 'change' && !(res && res.ok);
        return `<tr class="${picked.has(x.key) && can ? 'sc-picked' : ''}">
          <td>${can ? `<input type="checkbox" data-key="${esc(x.key)}" ${picked.has(x.key) ? 'checked' : ''}>` : ''}</td>
          <td class="text-muted">${x.line}</td>
          <td><b>${esc(x.tag)}</b>${x.kind === 'server' ? ' <span class="sl-kind sl-srv">Server / network</span>' : ''}${x.id ? ` <a class="text-sm" href="/${x.kind === 'server' ? 'server-inventory' : 'inventory'}.html?view=${x.id}" target="_blank" rel="noopener">open</a>` : ''}</td>
          <td>${esc(x.model)}</td>
          <td>${x.skip ? `<span class="text-muted">${esc(x.skip)}</span>` : ''}
            ${(x.changes || []).map(f => `<div class="sc-f"><b>${esc(f.col)}</b>: <span class="sc-old">${esc(f.app) || '<i>empty</i>'}</span> → <span class="sc-new">${esc(f.file) || '<i>empty</i>'}</span></div>`).join('')}
            ${(x.problems || []).map(p => `<div class="sc-f" style="color:#b45309">⚠️ ${esc(p)} — fix it in the file and upload again</div>`).join('')}
            ${(x.notSaved || []).length ? `<div class="text-muted text-sm">Not kept in the app: ${esc(x.notSaved.join(', '))}</div>` : ''}
            ${res ? (res.ok ? '<div class="sc-f" style="color:#166534">✅ Saved</div>' : `<div class="sc-f" style="color:#991b1b">❌ Not saved: ${esc(res.error)}</div>`) : ''}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
    $('su-list').querySelectorAll('input[data-key]').forEach(cb => cb.addEventListener('change', () => {
      const id = cb.dataset.key; cb.checked ? picked.add(id) : picked.delete(id); cb.closest('tr').classList.toggle('sc-picked', cb.checked); updateBtn();
    }));
    updateBtn();
  }

  const savable = () => [...picked].filter(id => { const x = items.find(i => i.key === id); const r = result.get(id); return x && kindOf(x) === 'change' && !(r && r.ok); });
  function updateBtn() {
    const n = savable().length;
    $('su-save').disabled = !n; $('su-save').textContent = `💾 Save to the app (${n})`;
    const vis = visible().filter(x => kindOf(x) === 'change');
    $('su-all').checked = vis.length > 0 && vis.every(x => picked.has(x.key));
  }

  async function save() {
    const ids = savable(); if (!ids.length) return;
    const btn = $('su-save'); btn.disabled = true; btn.textContent = `⏳ Saving ${ids.length}…`;
    try {
      const body = { items: ids.map(id => { const x = items.find(i => i.key === id); return { kind: x.kind, id: x.id, fields: Object.fromEntries(x.changes.map(f => [f.field, f.file])) }; }) };
      const r = await apiPost('/api/reports/snipeit-apply/apply', body);
      r.results.forEach(x => result.set(x.key, x));
      showToast(`${r.saved} record(s) saved${r.failed ? ` · ${r.failed} not saved — see the list` : ''}`, r.failed ? 'error' : 'success');
    } catch (e) { showToast(errText(e) || 'Could not save', 'error'); }
    render();
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('su-pick').addEventListener('click', pick);
    $('su-q').addEventListener('input', render);
    $('su-save').addEventListener('click', save);
    $('su-all').addEventListener('change', () => { visible().filter(x => kindOf(x) === 'change').forEach(x => ($('su-all').checked ? picked.add(x.key) : picked.delete(x.key))); render(); });
    const t = setInterval(() => {
      const u = window.CURRENT_USER; if (!u) return; clearInterval(t);
      if (u.team !== 'IT' || u.role !== 'admin') { $('su-pick').disabled = true; $('su-file').textContent = 'For IT admins only.'; }
    }, 100);
  });
})();
