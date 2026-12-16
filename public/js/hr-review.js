/* Staff list for HR (/hr-review.html#t=<secret>) — no login. HR ticks who no longer works here, types their name and
   sends; IT then checks each line in User Inventory and sets the person to "No Hayat Member".
   Tab "↩ Return assets": HR takes equipment back (far sites — Thailand, Malaysia …). The person returning it and the
   HR member both sign; the asset goes back to Stock / Broken with a signed PDF record, like a return in Asset Inventory. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const token = (location.hash.match(/t=([A-Za-z0-9_-]+)/) || [])[1] || '';
  const post = async (path, body) => {
    const r = await fetch('/api/hr-review/public/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...body }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Something went wrong — please try again.');
    return d;
  };
  const sel = new Map();   // person id → { leaving_date, note }
  let D = null, A = null;   // A = assets for the Return tab (loaded when opened)

  function render() {
    const q = ($('hr-q') ? $('hr-q').value : '').trim().toLowerCase();
    const list = D.people.filter(p => !q || `${p.name} ${p.email} ${p.department} ${p.position}`.toLowerCase().includes(q));
    $('hr-list').innerHTML = list.length ? list.map(p => {
      const s = sel.get(p.id);
      return `<div class="hr-row${s ? ' on' : ''}${p.reported ? ' done' : ''}" data-id="${p.id}">
        <label class="hr-pick"><input type="checkbox" data-id="${p.id}"${s ? ' checked' : ''}${p.reported ? ' disabled' : ''}>
          <span><b>${esc(p.name)}</b><small>${esc([p.position, p.department].filter(Boolean).join(' · ') || p.company)}</small><small class="hr-mail">${esc(p.email)}</small></span></label>
        ${p.reported ? '<span class="hr-tag">Already sent to IT</span>' : ''}
        ${s ? `<div class="hr-extra"><label>Last working day <input type="date" data-f="leaving_date" data-id="${p.id}" value="${esc(s.leaving_date)}"></label>
          <label>Note (optional) <input type="text" maxlength="300" data-f="note" data-id="${p.id}" value="${esc(s.note)}" placeholder="e.g. resigned, contract ended"></label></div>` : ''}
      </div>`;
    }).join('') : '<p class="text-muted" style="padding:12px 0">No one matches.</p>';
    $('hr-count').textContent = sel.size ? `${sel.size} selected` : 'Nobody selected yet';
    $('hr-send').disabled = !sel.size;
  }

  async function open() {
    const box = $('hr-main');
    if (!token) { box.innerHTML = '<p>This link is not complete. Please open the full link you received from IT.</p>'; return; }
    try { D = await post('open', {}); } catch (e) { box.innerHTML = `<p>${esc(e.message)}</p>`; return; }
    $('hr-country').textContent = '— ' + D.country;
    document.title = `Staff list for HR — ${D.country}`;
    box.innerHTML = `
      <label class="hr-who" style="margin-bottom:12px">Your name (HR) <input id="hr-reporter" type="text" maxlength="80" placeholder="e.g. Suda Phan" autocomplete="name"></label>
      <div class="hr-tabs"><button type="button" class="hr-tab on" data-tab="left">👥 Who has left</button><button type="button" class="hr-tab" data-tab="ret">↩ Return assets — e-signed</button></div>
      <div id="hr-p-left">
      <h2 style="margin:0 0 6px">${esc(D.country)}: who no longer works at Hayat?</h2>
      <p class="text-muted" style="margin:0 0 14px">${D.people.length} active people. Tick everyone who has left (or is leaving), add the last working day if you know it, type your name and press <b>Send to IT</b>.
        Link valid until ${esc(String(D.expires_at).slice(0, 10))}.</p>
      <div class="hr-top">
        <input id="hr-q" type="search" placeholder="Search name, email, department…">
      </div>
      <div id="hr-list"></div>
      <div class="hr-bar"><span id="hr-count"></span><button class="btn btn-primary" id="hr-send" type="button" disabled>Send to IT</button></div>
      <div id="hr-msg" class="hr-msg" hidden></div>
      </div>
      <div id="hr-p-ret" hidden>
      <h2 style="margin:0 0 6px">${esc(D.country)}: take equipment back</h2>
      <p class="text-muted" style="margin:0 0 12px">Press <b>↩ Return</b> on the laptop / device you collect. The person returning it signs, then you sign as HR.
        The asset goes back to IT stock with a signed record, and IT is told at once.</p>
      <div class="hr-top"><input id="hr-aq" type="search" placeholder="Search person, asset code, serial, model…">
        <label class="hr-only"><input type="checkbox" id="hr-only" checked> Leavers only</label></div>
      <div id="hr-assets"><p class="text-muted">Loading…</p></div>
      </div>`;
    box.querySelector('.hr-tabs').addEventListener('click', (e) => {
      const t = e.target.closest('.hr-tab'); if (!t) return;
      box.querySelectorAll('.hr-tab').forEach(b => b.classList.toggle('on', b === t));
      $('hr-p-left').hidden = t.dataset.tab !== 'left'; $('hr-p-ret').hidden = t.dataset.tab !== 'ret';
      if (t.dataset.tab === 'ret' && !A) loadAssets();
    });
    $('hr-aq').addEventListener('input', renderAssets);
    $('hr-only').addEventListener('change', renderAssets);
    $('hr-assets').addEventListener('click', onAssetClick);
    $('hr-reporter').addEventListener('input', () => $('hr-reporter').classList.remove('hr-need'));
    $('hr-q').addEventListener('input', render);
    $('hr-list').addEventListener('change', (e) => {
      const t = e.target, id = Number(t.dataset.id);
      if (t.type === 'checkbox') { if (t.checked) sel.set(id, { leaving_date: '', note: '' }); else sel.delete(id); render(); }
      else if (t.dataset.f && sel.has(id)) sel.get(id)[t.dataset.f] = t.value;
    });
    $('hr-list').addEventListener('input', (e) => { const t = e.target, id = Number(t.dataset.id); if (t.dataset.f && sel.has(id)) sel.get(id)[t.dataset.f] = t.value; });
    $('hr-send').addEventListener('click', send);
    render();
  }

  async function send() {
    const reporter = $('hr-reporter').value.trim();
    if (reporter.length < 2) { needName(); return; }
    if (!confirm(`Send ${sel.size} person(s) to IT as no longer working?`)) return;
    $('hr-send').disabled = true;
    try {
      const r = await post('submit', { reporter, items: [...sel].map(([person_id, v]) => ({ person_id, ...v })) });
      const names = [...sel.keys()].map(id => (D.people.find(p => p.id === id) || {}).name).filter(Boolean);
      D.people.forEach(p => { if (sel.has(p.id)) p.reported = true; });
      sel.clear(); render();
      const m = $('hr-msg'); m.hidden = false;
      m.innerHTML = `✅ <b>Thank you, ${esc(reporter)}.</b> ${r.added} person(s) sent to IT${r.skipped ? ` (${r.skipped} were already sent)` : ''}: ${esc(names.join(', '))}. You can tick more and send again.`;
      m.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) { alert(e.message); $('hr-send').disabled = false; }
  }

  function needName() { const r = $('hr-reporter'); r.classList.add('hr-need'); r.focus(); r.scrollIntoView({ behavior: 'smooth', block: 'center' }); }

  // ── ↩ Return assets — e-signed ──────────────────────────────────────────────
  let openId = null, pads = null;
  async function loadAssets() {
    try { A = (await post('assets', {})).assets; } catch (e) { $('hr-assets').innerHTML = `<p>${esc(e.message)}</p>`; return; }
    if (!A.some(a => a.leaver)) $('hr-only').checked = false;
    renderAssets();
  }
  function renderAssets() {
    if (!A) return;
    const q = $('hr-aq').value.trim().toLowerCase(), only = $('hr-only').checked;
    const list = A.filter(a => (!only || a.leaver || a.done) && (!q || `${a.holder} ${a.email} ${a.code} ${a.serial} ${a.model} ${a.type} ${a.computer}`.toLowerCase().includes(q)));
    $('hr-assets').innerHTML = list.length ? list.map(a => `<div class="hr-row hr-asset${a.done ? ' done' : ''}${a.leaver ? ' lv' : ''}" data-id="${a.id}">
        <div class="hr-ah"><div><b>${esc(a.holder)}</b>${a.why ? ` <span class="hr-why">${esc(a.why)}</span>` : ''}
          <small>${esc([a.type, a.model].filter(Boolean).join(' · '))} · <b>${esc(a.code)}</b> · SN ${esc(a.serial || '—')}${a.computer ? ' · ' + esc(a.computer) : ''}${a.site ? ' · ' + esc(a.site) : ''}</small></div>
          ${a.done ? `<span class="hr-tag" style="margin:0">✓ Returned — record #${a.done}</span>`
            : `<button type="button" class="btn ${openId === a.id ? 'btn-ghost' : 'btn-primary'} btn-sm" data-ret="${a.id}">${openId === a.id ? 'Cancel' : '↩ Return'}</button>`}</div>
        ${openId === a.id && !a.done ? `<div class="hr-retf">
          <div class="hr-cond">Condition on return *
            <label><input type="radio" name="hr-st" value="Stock" checked> Good → back to <b>Stock</b></label>
            <label><input type="radio" name="hr-st" value="Broken"> <b>Broken</b></label></div>
          <label class="hr-fl">Note (accessories, damage…)<input type="text" id="hr-rnote" maxlength="500" placeholder="e.g. with charger, scratch on lid"></label>
          <div class="hr-sigs">
            <div><div class="hr-sl">1. Signature of <b>${esc(a.holder)}</b> (returning it) *</div><canvas class="sig-pad" id="hr-sig1"></canvas><button type="button" class="btn btn-ghost btn-sm" data-clear="1">Clear</button></div>
            <div><div class="hr-sl">2. Signature of <b>HR</b> (receiving it) *</div><canvas class="sig-pad" id="hr-sig2"></canvas><button type="button" class="btn btn-ghost btn-sm" data-clear="2">Clear</button></div>
          </div>
          <p class="text-muted" style="font-size:12.5px;margin:6px 0">${esc(a.holder)} confirms the equipment is returned with its accessories and in the condition described. Recorded with your name, the time and your network address.</p>
          <button type="button" class="btn btn-primary" data-save="${a.id}">Sign &amp; save</button></div>` : ''}
      </div>`).join('') : `<p class="text-muted" style="padding:12px 0">${only ? 'No equipment held by leavers. Untick “Leavers only” to see everyone’s.' : 'Nothing matches.'}</p>`;
    pads = openId ? [pad($('hr-sig1')), pad($('hr-sig2'))] : null;
  }
  async function onAssetClick(e) {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ret) { const id = Number(b.dataset.ret); openId = openId === id ? null : id; renderAssets(); return; }
    if (b.dataset.clear) { pads[Number(b.dataset.clear) - 1].clear(); return; }
    if (b.dataset.save) {
      const reporter = $('hr-reporter').value.trim();
      if (reporter.length < 2) { needName(); return; }
      if (pads[0].empty()) { alert('The person returning it must sign in box 1.'); return; }
      if (pads[1].empty()) { alert('HR must sign in box 2.'); return; }
      const a = A.find(x => x.id === Number(b.dataset.save));
      const status = (document.querySelector('input[name="hr-st"]:checked') || {}).value || 'Stock';
      b.disabled = true;
      try {
        const r = await post('return', { asset_id: a.id, reporter, status, note: $('hr-rnote').value, signature: pads[0].png(), hr_signature: pads[1].png() });
        a.done = r.docId; openId = null; renderAssets();
        alert(`✅ Saved. ${a.code} returned by ${a.holder} — ${status === 'Broken' ? 'Broken' : 'back to Stock'}. IT has been told (record #${r.docId}).`);
      } catch (err) { alert(err.message); b.disabled = false; }
    }
  }
  // Signature pad: draw with finger / pen / mouse.
  function pad(canvas) {
    const ctx = canvas.getContext('2d'), ratio = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * ratio; canvas.height = h * ratio; ctx.scale(ratio, ratio);
    const blank = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); };
    blank(); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0f172a';
    let drawing = false, strokes = 0, last = null;
    const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    canvas.onpointerdown = (e) => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); e.preventDefault(); };
    canvas.onpointermove = (e) => { if (!drawing) return; const p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; strokes++; e.preventDefault(); };
    canvas.onpointerup = canvas.onpointercancel = () => { drawing = false; };
    return { empty: () => strokes < 5, clear: () => { blank(); strokes = 0; }, png: () => canvas.toDataURL('image/png') };
  }

  document.addEventListener('DOMContentLoaded', open);
})();
