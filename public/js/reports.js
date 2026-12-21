/* Reports & Export page logic */

const REPORTS = [
  { group: 'Overview', id: 'snipeit', title: 'Our app vs Snipe-IT', desc: 'Feature-by-feature comparison with the open-source Snipe-IT: where each is stronger, cost & running it, ideas to borrow.', href: '/snipeit-comparison.html' },
  { group: 'Overview', id: 'kpi', title: 'KPIs', desc: 'Utilisation and data quality by asset type × country; ghost assets, repair time, leaver recovery and depreciation per country.' },
  { group: 'Inventory', id: 'assets',   title: 'Asset Inventory',  desc: 'Every field we hold, keyed by ID — edit & re-upload below to sync.' },
  { group: 'Inventory', id: 'snipeit-export', title: 'Snipe-IT export (Hayat draft layout)', desc: 'IT admins. The Snipe-IT list (Vietnam assets with an asset code, all Thailand / Malaysia assets, IT servers & network devices) in the Snipe-IT draft columns (Asset Number(SAP), Category, Username, Serial, Cost Center, Price, Company Code …) — Excel with category headings + a flat import sheet + what to fix first, or a CSV for Snipe-IT → Admin → Import.',
    files: [['xlsx', '📊 Excel', 'Draft layout + flat import sheet + Check sheet'], ['csv', '🧾 CSV', 'Flat rows for the Snipe-IT importer']], merge: true, itAdmin: true },
  { group: 'Inventory', id: 'snipeit-upload', title: 'Snipe-IT upload file', desc: 'IT admins. Ready for Snipe-IT → Admin → Import: the Snipe-IT list merged with the old draft (kept on the server after 🔀 Excel + old draft), the 18 draft columns only, one row per asset. CSV to upload; Excel adds the rows left out and how to map the columns. A download by the IT team is recorded for 🔄 Check with Snipe-IT.',
    files: [['csv', '🧾 CSV for Snipe-IT', 'Upload this file in Snipe-IT → Admin → Import'], ['xlsx', '📊 Excel', 'Same rows + "Not in upload" + "How to upload"']], draftInfo: true, itAdmin: true },
  { group: 'Inventory', id: 'sap-mapping', title: 'SAP mapping (accounting file)', desc: 'IT admins. Upload the SAP fixed-asset file from accounting (Asset S4, Description SAP, Purchase Date, Currency, Cost Center SAP, Quantity): what is only in SAP, only in the app, suggested links and differences; saves SAP Description / SAP Cost Center on the assets.', href: '/sap-mapping.html', hrefLabel: '🔗 Open', itAdmin: true },
  { group: 'Inventory', id: 'users',    title: 'User Inventory',   desc: 'All people, keyed by ID — edit & re-upload below to sync.' },
  { group: 'Inventory', id: 'servers',  title: 'Server Inventory', desc: 'All servers with hostname, IP, OS, specs.' },
  { group: 'Inventory', id: 'summary',  title: 'Asset Summary',    desc: 'Counts by status, location, country, cost center & asset type.' },
  { group: 'Inventory', id: 'locked',   title: 'Locked Items',     desc: 'Records locked by a User Name / AD Name change, with cost center, dept, model, serial, codes & user.' },
  { group: 'Devices & users', id: 'devices',  title: 'Devices (Intune / Entra)', desc: 'Every device of AD users: compliance, last check-in / sign-in, linked asset — plus a sheet of differences to check.' },
  { group: 'Devices & users', id: 'activity', title: 'User activity (AD / Intune / Entra)', desc: 'AD account, last AD logon, Intune check-in, Entra sign-in, days since last seen — and who needs a check.', teams: ['IT', 'HR'] },
  { group: 'Devices & users', id: 'offboarding', title: 'Offboarding Reclaim', desc: 'Leaving personnel and the assets they hold.' },
  { group: 'Devices & users', id: 'leavers', title: 'Leavers — return checklist', desc: 'Every leaver\'s assets, Intune devices, M365 licence and AD account — done / late / open — and the 7-day recovery per country.', teams: ['IT', 'HR'] },
  { group: 'Devices & users', id: 'm365', title: 'Microsoft 365 licence reclaim', desc: 'Leavers still licensed, users with no activity for 60+ days and never-active accounts, per country and licence.' },
  { group: 'Maintenance', id: 'broken',      title: 'Broken & Stock + spare parts', desc: 'Broken and stock devices with the parts check of each broken laptop, spare parts per model and in total.' },
  { group: 'Maintenance', id: 'maintenance', title: 'Open Maintenance', desc: 'Open repairs/services across assets and servers.' },
  { group: 'Lifecycle & audit', id: 'stocktakes', title: 'Stocktakes (QR audit)', desc: 'Every stocktake with found / elsewhere / outside filter / unknown / missing, all scans, and the assets missing in closed stocktakes.' },
  { group: 'Lifecycle & audit', id: 'mydevices', title: 'My devices — confirmations', desc: 'Who confirmed their devices, who is waiting or not sent yet, devices people say are not with them — per country and department, with every answer (time, IP, signed name).', teams: ['IT', 'HR'] },
  { group: 'Lifecycle & audit', id: 'custody', title: 'Handover & return (e-signed)', desc: 'All signed handover / return records with person, asset, IT member, link to the PDF and its SHA-256.' },
  { group: 'Lifecycle & audit', id: 'depreciation', title: 'Depreciation & book value', desc: 'Book value of every asset (straight-line, 5 years), fully depreciated but still Active, ending in 12 months.' },
  { group: 'Lifecycle & audit', id: 'qrlog', title: 'QR labels & scans log', desc: 'Every label print with its purpose, every QR scan (who, when, where) and every photo.', admin: true },
  { group: 'Maintenance', id: 'warranty',    title: 'Warranty Due',     desc: 'Assets & servers expiring/expired within 90 days.' },
  { group: 'IT', id: 'health',   title: 'System Health', desc: 'Collectors, the latest status of every check, and the history of status changes.', teams: ['IT'] },
  { group: 'IT', id: 'licenses', title: 'Licenses',      desc: 'Licenses with seats used and renewal dates.' },
  { group: 'IT', id: 'network',  title: 'Network map',   desc: 'Network devices and switch ports per site (used / free), the internet lines\' latest check, and every change of the last 90 days.', teams: ['IT'] },
  { group: 'IT', id: 'budget-export', title: 'Budget vs actual (Excel)', desc: 'IT admins. Every budget line per country and year with the monthly budget and actual — the same data as the Budget page.', href: '/api/budget/export.xlsx', hrefLabel: '📊 Excel', itAdmin: true },
  { group: 'IT', id: 'logins',   title: 'Logins & security', desc: 'Global IT admins. Every login: rights, team, countries, two-step login, default passwords, last sign-in, failed sign-ins (30 days) — and what needs action.', teams: ['IT'], globalIt: true },
];

// One report: title, description, and a choice of Excel (dashboard + data), PDF (dashboard) or HTML (interactive).
// One report per line: name + description on the left, Excel / PDF / HTML on the right.
function card(r) {
  const t = Date.now();
  return `<div class="rep-row">
    <div class="rep-info"><div class="rep-name">${r.title}${r.admin ? ' <span class="rep-tag">admins</span>' : r.teams ? ` <span class="rep-tag">${r.teams.join(' & ')}</span>` : ''}</div>
      <div class="rep-desc">${r.desc}</div>${r.draftInfo ? '<div class="rep-desc" id="snipe-draft">…</div>' : ''}</div>
    <div class="rep-btns">${r.files ? r.files.map(([ext, label, tip]) => `
      <a class="btn btn-sm rep-${ext}" href="/api/reports/${r.id}.${ext}?t=${t}" download title="${tip}">${label}</a>`).join('')
      + (r.merge ? `<button type="button" class="btn btn-sm rep-merge" data-merge="${r.id}" title="Choose the old draft file (.xlsx): one row per asset — Old + our system (old asset number kept) / Old only / Our system; column B keeps our ECC · S4 codes">🔀 Excel + old draft</button>` : '') : r.href ? `
      <a class="btn btn-sm rep-html" href="${r.href}" ${r.hrefLabel ? '' : 'target="_blank" rel="noopener" '}title="${r.hrefLabel ? 'Open the page' : 'Open the comparison page (print / save as PDF from there)'}">${r.hrefLabel || '🌐 HTML'}</a>` : `
      <a class="btn btn-sm rep-xlsx" href="/api/reports/${r.id}.xlsx?t=${t}" download title="Dashboard with charts + raw data sheets">📊 Excel</a>
      <a class="btn btn-sm rep-pdf" href="/api/reports/${r.id}.pdf?t=${t}" download title="Dashboard with charts">📄 PDF</a>
      <a class="btn btn-sm rep-html" href="/api/reports/${r.id}.html?t=${t}" target="_blank" rel="noopener" title="Interactive page: switch country, sort, hover the bars, search the data, CSV">🌐 HTML</a>`}
    </div>
  </div>`;
}
// Reports grouped by area; reports for one team only are shown to that team.
function renderReports(u) {
  const team = u && u.team;
  const list = REPORTS.filter(r => (!r.teams || r.teams.includes(team)) && (!r.admin || (u && u.role === 'admin'))
    && (!r.itAdmin || (team === 'IT' && u.role === 'admin'))
    && (!r.globalIt || (team === 'IT' && u.role === 'admin' && !String(u.country || '').trim())));
  const groups = [...new Set(list.map(r => r.group))];
  document.getElementById('report-grid').innerHTML = groups.map(g =>
    `<div class="rep-group"><div class="rep-group-title">${g}</div><div class="rep-list">${list.filter(r => r.group === g).map(card).join('')}</div></div>`).join('');
  document.querySelectorAll('[data-merge]').forEach(b => b.addEventListener('click', () => mergeOldDraft(b)));
  // IT team: compare the app with the last exported Snipe-IT upload file.
  const upBtns = team === 'IT' && u.role === 'admin' && document.querySelector('#snipe-draft') && document.querySelector('#snipe-draft').closest('.rep-row').querySelector('.rep-btns');
  if (upBtns) upBtns.insertAdjacentHTML('beforeend', '<a class="btn btn-sm rep-check" href="/snipeit-check.html" title="What changed in the app since the last export to Snipe-IT; confirm when Snipe-IT is updated">🔄 Check with Snipe-IT</a>'
    + '<a class="btn btn-sm rep-merge" href="/snipeit-update.html" title="Upload the edited Excel (sheet Upload (check)) to update the asset / server records — preview first">⬆️ Update app from file</a>'
    + '<a class="btn btn-sm rep-html" href="/inventory.html?tab=snipe" title="Assets → Snipe-IT list: every record that goes into Snipe-IT and where it stands">📋 Snipe-IT list</a>');
  loadDraftInfo();
}

// Which old draft the Snipe-IT upload file includes (kept by the last 🔀 Excel + old draft of the IT team).
async function loadDraftInfo() {
  const box = document.getElementById('snipe-draft'); if (!box) return;
  try {
    const { draft, canClear } = await apiGet('/api/reports/snipeit-upload/info');
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    box.innerHTML = draft
      ? `📎 Old draft included: <b>${esc(draft.name)}</b> · ${draft.rows} rows · ${esc(draft.at)} by ${esc(draft.by)}${canClear ? ' <a href="#" id="snipe-draft-clear">remove</a>' : ''}`
      : '📎 No old draft kept yet — our system only. Use 🔀 Excel + old draft above (IT team) to include it.';
    const x = document.getElementById('snipe-draft-clear');
    if (x) x.addEventListener('click', async (e) => {
      e.preventDefault();
      if (!confirm('Remove the old draft? The upload file will hold our system only.')) return;
      await apiDelete('/api/reports/snipeit-upload/draft'); loadDraftInfo();
    });
  } catch { box.textContent = ''; }
}

// Snipe-IT export + the old draft: pick the old .xlsx → the server marks each row Old + our system / Old only / Our system.
function mergeOldDraft(btn) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.xlsx,.xls';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    const label = btn.textContent; btn.disabled = true; btn.textContent = '⏳ Comparing…';
    try {
      const r = await fetch(`/api/reports/${btn.dataset.merge}.xlsx`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ xlsx_base64: await fileToBase64(f), name: f.name }) });
      if (!r.ok) { let m = 'Could not build the file'; try { m = (await r.json()).error || m; } catch {} throw new Error(m); }
      const blob = await r.blob();
      const name = (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || 'snipeit-old-and-ours.xlsx';
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      loadDraftInfo();
    } catch (e) { alert(e.message); }
    finally { btn.disabled = false; btn.textContent = label; }
  };
  inp.click();
}

// Read a File as base64 (without the data: prefix).
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

// Generic sync uploader for the round-trippable .xlsx reports.
async function runSync({ endpoint, inputId, statusId, btnId, label }) {
  const input = document.getElementById(inputId);
  const status = document.getElementById(statusId);
  const btn = document.getElementById(btnId);
  const file = input.files && input.files[0];
  if (!file) { showToast(`Choose the ${label} .xlsx first`, 'error'); return; }
  if (!confirm(`Upload this file and update the ${label.toLowerCase()} database? Matching rows (by ID) will be overwritten.`)) return;

  btn.disabled = true;
  status.textContent = 'Uploading…';
  try {
    const xlsx_base64 = await fileToBase64(file);
    const r = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xlsx_base64, file_name: file.name }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Import failed');
    status.textContent = `✅ ${d.updated} updated, ${d.inserted} added, ${d.skipped} skipped (of ${d.total} rows).`;
    showToast(`Sync complete: ${d.updated} updated, ${d.inserted} added`);
    input.value = '';
  } catch (e) {
    status.textContent = '❌ ' + e.message;
    showToast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}
const runImport = () => runSync({ endpoint: '/api/assets/import', inputId: 'import-file', statusId: 'import-status', btnId: 'import-btn', label: 'Asset Inventory' });
const runImportUsers = () => runSync({ endpoint: '/api/personnel/import-sync', inputId: 'import-users-file', statusId: 'import-users-status', btnId: 'import-users-btn', label: 'User Inventory' });

// Budget Tracking sync: upload the (small, round-trippable) Budget .xlsx and replace.
async function runImportBudget() {
  const input = document.getElementById('budget-rep-file');
  const status = document.getElementById('budget-rep-status');
  const btn = document.getElementById('budget-rep-btn');
  const file = input.files && input.files[0];
  if (!file) { showToast('Choose the Budget .xlsx first', 'error'); return; }
  if (!confirm('Upload this file and REPLACE the budget data?')) return;
  btn.disabled = true; status.textContent = 'Uploading…';
  try {
    const xlsx_base64 = await fileToBase64(file);
    const r = await fetch('/api/budget/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xlsx_base64, file_name: file.name }),
    });
    const text = await r.text();
    const d = text ? JSON.parse(text) : {};
    if (!r.ok) throw new Error(d.error || ('Import failed (HTTP ' + r.status + ')'));
    const by = (d.plan || []).map(p => `${p.country} ${p.year}: ${p.action === 'skip' ? 'skipped' : p.lines + ' lines'}`).join(', ');
    status.textContent = `✅ Imported ${d.inserted} line items (${by}).`;
    showToast(`Budget synced: ${d.inserted} line items`);
    input.value = '';
  } catch (e) {
    status.textContent = '❌ ' + e.message;
    showToast(e.message, 'error');
  } finally { btn.disabled = false; }
}

document.addEventListener('DOMContentLoaded', () => {
  renderReports(window.CURRENT_USER);

  // Import / Sync — IT administrators only (wait for auth to resolve).
  const setupImport = (u) => {
    renderReports(u);
    if (!u || u.team !== 'IT' || u.role !== 'admin') return;
    const card = document.getElementById('import-card');
    if (card) card.style.display = '';
    const btn = document.getElementById('import-btn');
    if (btn && !btn.dataset.wired) { btn.dataset.wired = '1'; btn.addEventListener('click', runImport); }
    const ucard = document.getElementById('import-card-users');
    if (ucard) ucard.style.display = '';
    const ubtn = document.getElementById('import-users-btn');
    if (ubtn && !ubtn.dataset.wired) { ubtn.dataset.wired = '1'; ubtn.addEventListener('click', runImportUsers); }

    // Budget Tracking — download (cache-busted) + re-upload to sync.
    const bcard = document.getElementById('budget-report-card');
    if (bcard) bcard.style.display = '';
    const bdl = document.getElementById('budget-dl-btn');
    if (bdl) bdl.href = '/api/budget/export.xlsx?t=' + Date.now();
    const bbtn = document.getElementById('budget-rep-btn');
    if (bbtn && !bbtn.dataset.wired) { bbtn.dataset.wired = '1'; bbtn.addEventListener('click', runImportBudget); }
  };
  if (window.CURRENT_USER) setupImport(window.CURRENT_USER);
  else if (typeof ensureAuth === 'function') ensureAuth().then(setupImport);
});
