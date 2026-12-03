/* Staff list for HR (/hr-review.html#t=<secret>) — no login. HR ticks who no longer works here, types their name and
   sends; IT then checks each line in User Inventory and sets the person to "No Hayat Member". */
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
  let D = null;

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
      <h2 style="margin:0 0 6px">${esc(D.country)}: who no longer works at Hayat?</h2>
      <p class="text-muted" style="margin:0 0 14px">${D.people.length} active people. Tick everyone who has left (or is leaving), add the last working day if you know it, type your name and press <b>Send to IT</b>.
        Link valid until ${esc(String(D.expires_at).slice(0, 10))}.</p>
      <div class="hr-top">
        <label class="hr-who">Your name <input id="hr-reporter" type="text" maxlength="80" placeholder="e.g. Nguyen Thi Lan (HR)" autocomplete="name"></label>
        <input id="hr-q" type="search" placeholder="Search name, email, department…">
      </div>
      <div id="hr-list"></div>
      <div class="hr-bar"><span id="hr-count"></span><button class="btn btn-primary" id="hr-send" type="button" disabled>Send to IT</button></div>
      <div id="hr-msg" class="hr-msg" hidden></div>`;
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
    if (reporter.length < 2) { $('hr-reporter').focus(); $('hr-reporter').classList.add('hr-need'); return; }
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

  document.addEventListener('DOMContentLoaded', open);
})();
