/* System Health page — live status pushed by the office collectors (see /collector).
   Refreshes every 30 s. Team IT only; IT admins can add / revoke / delete collectors and pick the Server Inventory
   devices each collector monitors by SNMP (Cisco: CPU, memory, temperature / fans / power supplies, PoE, serial). */

const HL_REFRESH_MS = 30000;
const HL = { up: ['#16a34a', 'Up'], warn: ['#d97706', 'Warning'], down: ['#dc2626', 'Down'], stale: ['#9ca3af', 'No data'], unknown: ['#9ca3af', 'Unknown'] };
const hEsc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const utc = (s) => (s ? new Date(String(s).replace(' ', 'T') + 'Z') : null);
function ago(s) {
  const d = utc(s); if (!d) return 'never';
  const sec = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}
const since = (s) => ago(s).replace(' ago', '');
const localTime = (s) => { const d = utc(s); return d ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'; };
const mbps = (b) => (b == null ? '—' : b >= 1e9 ? (b / 1e9).toFixed(1) + ' G' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' M' : b >= 1e3 ? Math.round(b / 1e3) + ' k' : Math.round(b) + ' ');
const pill = (st) => { const [c, l] = HL[st] || HL.unknown; return `<span class="hl-pill" style="--hl:${c}">${l}</span>`; };

let hlData = null, hlTimer = null;

async function loadHealth() {
  try {
    hlData = await apiGet('/api/health');
    renderHealth();
    document.getElementById('hl-updated').textContent = 'Updated ' + new Date().toLocaleTimeString('en-GB');
  } catch (e) {
    let m = 'Could not load System Health.';
    try { m = JSON.parse(e.message).error || m; } catch { /* keep */ }
    document.getElementById('hl-sites').innerHTML = `<div class="card"><div class="card-body text-muted">${hEsc(m)}</div></div>`;
  }
}

function renderHealth() {
  const { collectors, checks, events, canManage } = hlData;
  document.getElementById('btn-add-col').style.display = canManage ? '' : 'none';
  document.getElementById('hl-empty').style.display = checks.length ? 'none' : '';

  // Tiles: Systems / Up / Warning / Down / No data, split by country.
  const colById = new Map(collectors.map(c => [c.id, c]));
  const countryOf = (ch) => (colById.get(ch.collector_id) || {}).country || 'Unknown';
  const order = kpiCountryOrder(checks.reduce((m, ch) => { m[countryOf(ch)] = (m[countryOf(ch)] || 0) + 1; return m; }, {}));
  const tile = (label, color, test) => {
    const rows = checks.filter(test);
    const per = rows.reduce((m, ch) => { m[countryOf(ch)] = (m[countryOf(ch)] || 0) + 1; return m; }, {});
    return { label, color, value: rows.length, onClick: () => scrollToStatus(test),
      splits: order.map(c => ({ country: c, count: per[c] || 0, onClick: () => scrollToStatus(test) })) };
  };
  renderKpiTiles('hl-tiles', [
    tile('Systems', '#1a56db', () => true),
    tile('Up', '#16a34a', ch => ch.shown_status === 'up'),
    tile('Warning', '#d97706', ch => ch.shown_status === 'warn'),
    tile('Down', '#dc2626', ch => ch.shown_status === 'down'),
    tile('No data', '#9ca3af', ch => ch.shown_status === 'stale' || ch.shown_status === 'unknown'),
  ]);

  // One card per collector (site); worst status first inside each card.
  const rank = { down: 0, warn: 1, stale: 2, unknown: 3, up: 4 };
  // Internet lines: one table for all collectors (a row per line), not inside the collector cards.
  document.getElementById('hl-lines').innerHTML = linesTable(collectors, checks, colById);
  document.getElementById('hl-web').innerHTML = webList(checks, colById);
  document.getElementById('hl-sites').innerHTML = collectors.filter(c => !c.revoked || checks.some(ch => ch.collector_id === c.id)).map(col => {
    const mine = checks.filter(ch => ch.collector_id === col.id && !isLine(ch) && !isWeb(ch)).sort((a, b) => (rank[a.shown_status] - rank[b.shown_status]) || a.name.localeCompare(b.name));
    if (!mine.length) return '';
    return `<div class="card" style="margin-bottom:18px">
      <div class="card-header">
        <span class="card-title">${hEsc(col.site || col.name)}${col.country ? ` <span class="text-muted text-sm">· ${hEsc(col.country)}</span>` : ''}</span>
        <span class="text-sm ${col.online ? 'text-muted' : ''}" style="${col.online ? '' : 'color:#dc2626;font-weight:600'}">
          ${col.revoked ? 'collector revoked' : col.online ? `● collector online · ${hEsc(col.name)}` : `⚠ collector offline — last report ${ago(col.last_seen_at)}`}</span>
      </div>
      ${checkGroups(mine).map(groupBox).join('')}
    </div>`;
  }).join('');

  // Status changes
  const nameOf = (id) => { const c = colById.get(id); return c ? (c.site || c.name) : ''; };
  document.getElementById('hl-events').innerHTML = events.length ? events.map(e => `<tr>
      <td class="text-sm" style="white-space:nowrap">${localTime(e.created_at)}</td>
      <td class="text-sm"><b>${hEsc(e.name)}</b><div class="text-muted">${hEsc(nameOf(e.collector_id))}</div></td>
      <td class="text-sm" style="white-space:nowrap">${e.from_status === 'new' ? 'added' : pill(e.from_status)} → ${pill(e.to_status)}</td>
      <td class="text-sm text-muted">${hEsc(e.summary)}</td></tr>`).join('')
    : '<tr><td colspan="4" class="empty-state">No changes yet.</td></tr>';

  // Collectors
  document.getElementById('hl-collectors').innerHTML = collectors.length ? collectors.map(c => `<tr>
      <td><b>${hEsc(c.name)}</b>${c.revoked ? ' <span class="badge badge-retired">revoked</span>' : ''}</td>
      <td class="text-sm">${hEsc([c.site, c.country].filter(Boolean).join(' · ')) || '—'}</td>
      <td class="text-sm">${c.revoked ? '—' : c.online ? `<span style="color:#16a34a">● ${ago(c.last_seen_at)}</span>` : `<span style="color:#dc2626">${c.last_seen_at ? ago(c.last_seen_at) : 'never'}</span>`}</td>
      <td class="text-sm text-muted">${hEsc(c.version || '—')}${c.last_ip ? ' · ' + hEsc(c.last_ip) : ''}</td>
      <td style="white-space:nowrap">${c.revoked ? '' : `<button class="btn btn-ghost btn-sm" title="Server Inventory devices this collector checks by SNMP" onclick="openDevices(${c.id})">🖧 Devices${c.targets ? ` (${c.targets})` : ''}</button>
        <button class="btn btn-ghost btn-sm" title="Internet lines from the Network map this collector pings" onclick="openLines(${c.id})">🌐 Internet lines${c.lines ? ` (${c.lines})` : ''}</button>`}
        ${canManage ? `${c.revoked ? '' : `<button class="btn btn-ghost btn-sm" onclick="revokeCollector(${c.id}, ${jsArg(c.name)})">Revoke key</button>`}
        <button class="btn btn-ghost btn-sm" onclick="deleteCollector(${c.id}, ${jsArg(c.name)})">Delete</button>` : ''}</td></tr>`).join('')
    : `<tr><td colspan="5" class="empty-state">No collectors yet${canManage ? ' — click ➕ Add collector.' : '.'}</td></tr>`;
}

// ── Internet lines: one compact table ──────────────────────────────────────────
// A line = a Network map ISP line (net_device_id), or a config.json check named "Internet line · <name> (<site>)".
// The same line checked by several collectors (factory server, office laptop …) is one row with a column per collector.
const isLine = (c) => !!c.net_device_id || /^Internet line · /.test(c.name || '');
const lineSite = (c, col) => (c.line && c.line.site) || ((String(c.name).match(/\(([^)]*)\)$/) || [])[1]) || (col && (col.site || col.name)) || '';
const lineName = (c) => (c.line ? (c.line.alias || c.line.hostname) : String(c.name).replace(/^Internet line · /, '').replace(/ \([^)]*\)$/, ''));
const lineKey = (c, col) => (c.net_device_id ? 'n' + c.net_device_id : 'c' + (lineName(c) + '|' + lineSite(c, col)).toLowerCase());

function linesTable(collectors, checks, colById) {
  const lines = checks.filter(isLine);
  if (!lines.length) return '';
  const rows = new Map();
  for (const c of lines) {
    const col = colById.get(c.collector_id);
    const k = lineKey(c, col);
    if (!rows.has(k)) rows.set(k, { name: lineName(c), site: lineSite(c, col), line: c.line, by: new Map() });
    rows.get(k).by.set(c.collector_id, c);
  }
  const cols = collectors.filter(col => lines.some(c => c.collector_id === col.id));
  // The line's own status: up if any collector reaches it (a "down" seen from one place only is that place's problem).
  const overall = (r) => {
    const fresh = [...r.by.values()].map(c => c.shown_status).filter(st => st !== 'stale' && st !== 'unknown');
    return fresh.includes('up') ? 'up' : fresh.includes('warn') ? 'warn' : fresh.includes('down') ? 'down' : 'stale';
  };
  const list = [...rows.values()].sort((a, b) => a.site.localeCompare(b.site) || a.name.localeCompare(b.name));
  const cell = (c) => {
    if (!c) return '<td class="text-muted text-sm">—</td>';
    const st = c.shown_status, d = c.detail || {};
    const txt = st === 'stale' ? `no data ${since(c.last_seen_at)}` : d.sent > 1 ? `${d.received}/${d.sent}${d.received && c.latency_ms != null ? ` · ${c.latency_ms} ms` : ''}` : (c.latency_ms != null ? `${c.latency_ms} ms` : '');
    return `<td class="text-sm" style="white-space:nowrap" title="${hEsc(`${c.summary} · ${c.kind.toUpperCase()} ${c.target} · ${HL[st] ? HL[st][1] : st} for ${since(c.status_since)}`)}">
      <span class="hl-dot" style="display:inline-block;background:${(HL[st] || HL.unknown)[0]}"></span> ${hEsc(txt)}</td>`;
  };
  const counts = list.reduce((m, r) => { const st = overall(r); m[st] = (m[st] || 0) + 1; return m; }, {});
  const summary = [['down', '#dc2626', 'down'], ['warn', '#d97706', 'warning'], ['stale', '#9ca3af', 'no data'], ['up', '#16a34a', 'up']]
    .filter(([st]) => counts[st]).map(([st, c, l]) => `<span style="color:${c};font-weight:600">${counts[st]} ${l}</span>`).join(' · ');
  const site = (r, i) => (i === 0 || list[i - 1].site !== r.site ? hEsc(r.site) : '');
  return `<div class="card" style="margin-bottom:18px">
    <div class="card-header"><span class="card-title">🌐 Internet lines</span><span class="text-sm">${summary}</span></div>
    <div class="table-wrap"><table class="hl-lines">
      <thead><tr><th>Site</th><th>Line</th><th>Status</th>${cols.map(col => `<th title="${hEsc(col.online ? 'collector online' : 'collector offline — last report ' + ago(col.last_seen_at))}">From ${hEsc(col.name)}${col.online ? '' : ' <span style="color:#dc2626">⚠ offline</span>'}</th>`).join('')}<th>IP</th></tr></thead>
      <tbody>${list.map((r, i) => {
        const st = overall(r);
        const ips = [...new Set([...r.by.values()].map(c => c.target))].join(', ');
        return `<tr class="${site(r, i) ? 'hl-line-first' : ''}"><td class="text-sm text-muted">${site(r, i)}</td>
          <td><b>${hEsc(r.name)}</b>${r.line ? ` <a class="text-sm" href="/network-map.html?site=${encodeURIComponent(r.line.site || '')}&host=${encodeURIComponent(r.line.hostname)}" title="Open on the Network map">🌐</a>` : ''}</td>
          <td>${pill(st)}</td>${cols.map(col => cell(r.by.get(col.id))).join('')}<td class="text-sm text-muted">${hEsc(ips)}</td></tr>`;
      }).join('')}</tbody></table></div>
    <div class="text-muted text-sm" style="padding:6px 16px 10px">Each place pings the line 5 times a minute (replies · average time). The status is the line's: up when any place reaches it.
      Down from one place only means that place's own internet, not the line.</div></div>`;
}

// 🔎 Internet & web checks (ping / http / tcp that are not lines or devices): one line each, under Collectors.
const isWeb = (c) => !isLine(c) && c.kind !== 'snmp' && !c.server_id;
function webList(checks, colById) {
  const list = checks.filter(isWeb);
  if (!list.length) return '';
  const rank = { down: 0, warn: 1, stale: 2, unknown: 3, up: 4 };
  list.sort((a, b) => (rank[a.shown_status] - rank[b.shown_status]) || a.name.localeCompare(b.name));
  return `<div class="card" style="margin-top:20px">
    <div class="card-header"><span class="card-title">🔎 Internet &amp; web checks</span>${groupCount(list)}</div>
    <div class="table-wrap"><table class="hl-lines"><tbody>${list.map(c => {
      const st = c.shown_status, col = colById.get(c.collector_id) || {};
      return `<tr title="${hEsc(`${c.kind.toUpperCase()} ${c.target} · ${HL[st] ? HL[st][1] : st} for ${since(c.status_since)}`)}">
        <td style="white-space:nowrap"><span class="hl-dot" style="display:inline-block;background:${(HL[st] || HL.unknown)[0]}"></span> <b>${hEsc(c.name)}</b></td>
        <td class="text-sm">${hEsc(st === 'stale' ? `no data ${since(c.last_seen_at)}` : c.summary)}</td>
        <td class="text-sm text-muted" style="white-space:nowrap">from ${hEsc(col.name || '')}</td></tr>`;
    }).join('')}</tbody></table></div></div>`;
}

// A collector's other checks in boxes: 🖧 Network devices (SNMP) · 🔎 Internet & web checks (ping / http / tcp).
function groupBox(g) {
  return `<div class="hl-group" style="--n:${g.items.length}">
    <div class="hl-group-h"><span>${g.icon} <b>${hEsc(g.title)}</b>${g.sub ? ` <span class="text-muted">· ${hEsc(g.sub)}</span>` : ''}</span>${groupCount(g.items)}</div>
    <div class="hl-grid">${g.items.map(checkCard).join('')}</div></div>`;
}
function checkGroups(list) {
  return [{ icon: '🖧', title: 'Network devices', sub: 'SNMP', items: list.filter(c => c.kind === 'snmp' || c.server_id) },
    { icon: '🔎', title: 'Internet & web checks', sub: '', items: list.filter(c => !(c.kind === 'snmp' || c.server_id)) }].filter(g => g.items.length);
}
// "3 up" or "1 down · 2 up" — the box's own summary.
function groupCount(items) {
  const n = (st) => items.filter(c => c.shown_status === st).length;
  const parts = [['down', '#dc2626', 'down'], ['warn', '#d97706', 'warning'], ['stale', '#9ca3af', 'no data'], ['unknown', '#9ca3af', 'unknown'], ['up', '#16a34a', 'up']]
    .filter(([st]) => n(st)).map(([st, c, l]) => `<span style="color:${c};font-weight:600">${n(st)} ${l}</span>`);
  return `<span class="text-sm">${parts.join(' · ')}</span>`;
}

// An SNMP device with interfaces (router / switch): the whole row of its box — device facts, then a table of its
// interfaces with IP, link speed, how long up, traffic now and over the last hour.
const fmtDur = (sec) => { if (sec == null) return '—'; const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };
const fmtSpeed = (mb) => (!mb ? '—' : mb >= 1000 ? `${mb / 1000} Gbps` : `${mb} Mbps`);
function spark(hist) {
  if (!Array.isArray(hist) || hist.length < 2) return '<span class="text-muted">collecting…</span>';
  const W = 150, H = 26, max = Math.max(1, ...hist.map(p => Math.max(p[0], p[1])));
  const pts = (k) => hist.map((p, i) => `${((i / (hist.length - 1)) * W).toFixed(1)},${(H - 1 - (p[k] / max) * (H - 2)).toFixed(1)}`).join(' ');
  const top = (k) => Math.max(...hist.map(p => p[k])) * 1000;
  return `<svg class="hl-spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Traffic, last ${hist.length} min">
    <title>Last ${hist.length} min · peak ↓ ${mbps(top(0))}bps ↑ ${mbps(top(1))}bps</title>
    <polyline points="${pts(0)}" fill="none" stroke="#1a56db" stroke-width="1.5"/><polyline points="${pts(1)}" fill="none" stroke="#16a34a" stroke-width="1.2" opacity=".85"/></svg>`;
}
// "DrayTek Corporation, Router Model: Vigor2133, Version: 3.9.7_Anphat, Build …" → model and firmware.
function deviceFacts(descr) {
  const t = String(descr || '');
  const model = (t.match(/Model[:\s]+([^,;]+)/i) || [])[1] || '';
  const ver = (t.match(/Version[:\s]+([^\s,;]+)/i) || [])[1] || '';
  return { model: model.trim(), ver: ver.replace(/,$/, '') };
}
function snmpWide(ch) {
  const st = ch.shown_status, [color] = HL[st] || HL.unknown, d = ch.detail || {};
  const f = deviceFacts(d.sysDescr), host = d.host || {};
  const bar = (pct, warnAt) => { const p = Math.max(0, Math.min(100, Number(pct) || 0)); const c = p >= warnAt ? '#dc2626' : p >= warnAt - 15 ? '#d97706' : '#16a34a';
    return `<span class="hl-bar" style="display:inline-block;width:70px;vertical-align:middle"><i style="width:${p}%;background:${c}"></i></span>`; };
  const facts = [
    f.model ? ['Model', hEsc(f.model)] : null,
    f.ver ? ['Firmware', hEsc(f.ver)] : null,
    d.uptime ? ['Up time', hEsc(d.uptime)] : null,
    d.ports ? ['Ports up', `${d.ports.up}/${d.ports.total}`] : null,
    d.arp ? ['Devices seen', `<span title="Addresses in the router's ARP table (LAN devices it talked to recently)">${d.arp}</span>`] : null,
    host.cpu != null ? ['CPU', `${bar(host.cpu, 80)} ${host.cpu}%`] : null,
    host.memPct != null ? ['Memory', `${bar(host.memPct, 90)} ${host.memPct}%${host.memMB ? ` <span class="text-muted">of ${host.memMB} MB</span>` : ''}`] : null,
  ].filter(Boolean);
  const ifaces = Array.isArray(d.interfaces) ? d.interfaces : [];
  // Columns the device has no data for (old collector, or not offered) are left out.
  const has = { ip: ifaces.some(i => (i.ips || []).length), speed: ifaces.some(i => i.speed), since: ifaces.some(i => i.since != null),
    hist: ifaces.some(i => Array.isArray(i.hist)), err: ifaces.some(i => i.errors) };
  const rows = ifaces.map(i => {
    const ok = i.oper === 'up';
    const c = ok ? (i.errors >= 100 ? '#d97706' : '#16a34a') : (i.required ? '#dc2626' : '#9ca3af');
    return `<tr><td style="white-space:nowrap"><span class="hl-dot" style="display:inline-block;background:${c}"></span> <b>${hEsc(i.label)}</b>${i.alias && i.label === i.name ? ` <span class="text-muted">${hEsc(i.alias)}</span>` : ''}</td>
      ${has.ip ? `<td class="text-sm">${hEsc((i.ips || []).join(', ')) || '<span class="text-muted">—</span>'}</td>` : ''}
      ${has.speed ? `<td class="text-sm">${ok ? fmtSpeed(i.speed) : ''}</td>` : ''}
      ${has.since ? `<td class="text-sm" title="${ok ? 'Up' : 'Down'} since the last change of state">${i.since == null ? '—' : ok ? fmtDur(i.since) : `<span class="text-muted">down ${fmtDur(i.since)}</span>`}</td>` : ''}
      <td class="hl-rate">${ok ? `↓ ${mbps(i.inBps)}bps` : `<span style="color:${c}">${i.oper === 'missing' ? 'not found' : 'down'}</span>`}</td><td class="hl-rate">${ok ? `↑ ${mbps(i.outBps)}bps` : ''}</td>
      ${has.hist ? `<td>${ok ? spark(i.hist) : ''}</td>` : ''}
      ${has.err ? `<td class="text-sm">${i.errors ? `<span style="color:#d97706" title="Errors in the last minute">${i.errors} err</span>` : ''}</td>` : ''}</tr>`;
  }).join('');
  const inv = ch.server;
  // One line: name · summary · facts … status
  const sum = st === 'stale' ? `No report for ${since(ch.last_seen_at)} — last: ${ch.summary}` : ch.summary;
  return `<div class="hl-card hl-wide hl-${st}" style="--hl:${color}" data-status="${st}">
    <div class="hl-oneline"><span class="hl-name">${hEsc(ch.name)}</span>
      <span class="hl-facts">${sum && st !== 'up' ? `<span>${hEsc(sum)}</span>` : ''}${facts.map(([k, v]) => `<span><span class="text-muted">${k}</span> <b>${v}</b></span>`).join('')}</span>
      <span style="margin-left:auto">${pill(st)}</span></div>
    ${d.cisco ? ciscoBlock(d.cisco, inv) : ''}
    ${rows ? `<div class="table-wrap"><table class="hl-iftbl"><thead><tr><th>Interface</th>${has.ip ? '<th>IP</th>' : ''}${has.speed ? '<th>Speed</th>' : ''}${has.since ? '<th>Up for</th>' : ''}<th>↓ now</th><th>↑ now</th>
      ${has.hist ? '<th>Last hour <span class="text-muted" style="font-weight:400;text-transform:none">(<span style="color:#1a56db">↓</span> <span style="color:#16a34a">↑</span>)</span></th>' : ''}${has.err ? '<th></th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>` : ''}
    ${ch.server_id ? `<div class="hl-meta">🗄 <a href="/server-inventory.html?view=${ch.server_id}">Server Inventory record</a>${inv && inv.brand_model ? ` · ${hEsc(inv.brand_model)}` : ''}</div>` : ''}
    <div class="hl-foot"><span>${hEsc(ch.kind.toUpperCase())} · ${hEsc(ch.target)}${d.sysName ? ` · ${hEsc(d.sysName)}` : ''}</span><span title="Status since ${localTime(ch.status_since)}">${HL[st] ? HL[st][1] : st} for ${since(ch.status_since)}</span></div>
  </div>`;
}

function checkCard(ch) {
  if (ch.kind === 'snmp' && ch.detail && Array.isArray(ch.detail.interfaces) && ch.detail.interfaces.length) return snmpWide(ch);
  const st = ch.shown_status;
  const [color] = HL[st] || HL.unknown;
  const d = ch.detail || {};
  const ifaces = Array.isArray(d.interfaces) ? d.interfaces : [];
  const IF_SHOWN = 8;
  const ifRows = ifaces.map((i, n) => {
    const ok = i.oper === 'up';
    const c = ok ? (i.errors >= 100 ? '#d97706' : '#16a34a') : (i.required ? '#dc2626' : '#9ca3af');
    const label = i.alias && i.label === i.name ? `${i.label} · ${i.alias}` : i.label;
    return `<div class="hl-if"${n >= IF_SHOWN ? ' hidden data-more' : ''}><span class="hl-dot" style="background:${c}"></span><span class="hl-if-name" title="${hEsc(i.name)}${i.alias ? ' · ' + hEsc(i.alias) : ''}${i.errors ? ` · ${i.errors} errors in the last minute` : ''}">${hEsc(label)}</span>
      ${ok ? `<span class="hl-rate">↓ ${mbps(i.inBps)}bps</span><span class="hl-rate">↑ ${mbps(i.outBps)}bps</span>`
           : `<span class="hl-rate" style="color:${c}">${i.oper === 'missing' ? 'not found' : 'down'}</span><span></span>`}</div>`;
  }).join('') + (ifaces.length > IF_SHOWN ? `<button class="hl-more" onclick="this.parentElement.querySelectorAll('[data-more]').forEach(x => x.hidden = false); this.remove()">+ ${ifaces.length - IF_SHOWN} more ports</button>` : '');
  const inv = ch.server;   // the Server Inventory record this check belongs to
  return `<div class="hl-card hl-${st}" style="--hl:${color}" data-status="${st}">
    <div class="hl-head"><span class="hl-name">${hEsc(ch.name)}</span>${pill(st)}</div>
    <div class="hl-summary">${hEsc(st === 'stale' ? `No report for ${since(ch.last_seen_at)} — last: ${ch.summary}` : ch.summary) || '&nbsp;'}</div>
    ${d.uptime ? `<div class="hl-meta">Up time <b>${hEsc(d.uptime)}</b>${d.sysName ? ` · ${hEsc(d.sysName)}` : ''}${d.ports ? ` · ports up <b>${d.ports.up}</b>/${d.ports.total}` : ''}</div>` : ''}
    ${d.cisco ? ciscoBlock(d.cisco, inv) : ''}
    ${ifRows ? `<div class="hl-ifs">${ifRows}</div>` : ''}
    ${d.sent > 1 ? `<div class="hl-meta">Last round: <b>${d.received}/${d.sent}</b> replies${d.loss ? ` · <span style="color:${d.loss >= 100 ? '#dc2626' : '#d97706'}">${d.loss}% loss</span>` : ''}</div>` : ''}
    ${ch.line ? `<div class="hl-meta">🌐 <a href="/network-map.html?site=${encodeURIComponent(ch.line.site || '')}&host=${encodeURIComponent(ch.line.hostname)}">Network map: ${hEsc(ch.line.hostname)}</a>${ch.line.site ? ` · ${hEsc(ch.line.site)}` : ''}</div>` : ''}
    ${ch.server_id ? `<div class="hl-meta">🗄 <a href="/server-inventory.html?view=${ch.server_id}">Server Inventory record</a>${inv && inv.brand_model ? ` · ${hEsc(inv.brand_model)}` : ''}</div>` : ''}
    <div class="hl-foot"><span>${hEsc(ch.kind.toUpperCase())} · ${hEsc(ch.target)}</span><span title="Status since ${localTime(ch.status_since)}">${HL[st] ? HL[st][1] : st} for ${since(ch.status_since)}</span></div>
  </div>`;
}

// Cisco: CPU / memory bars, temperature, fans, power supplies, PoE, joined APs, model / serial / IOS
// (+ a note when the serial the device reports is not the one in Server Inventory).
function ciscoBlock(x, inv) {
  const bar = (pct, warnAt) => { const p = Math.max(0, Math.min(100, Number(pct) || 0));
    const c = p >= warnAt ? '#dc2626' : p >= warnAt - 15 ? '#d97706' : '#16a34a';
    return `<div class="hl-bar"><i style="width:${p}%;background:${c}"></i></div>`; };
  const okCount = (list) => { const bad = list.filter(e => e.state !== 'normal');
    return bad.length ? `<span style="color:#dc2626" title="${hEsc(bad.map(e => `${e.name}: ${e.state}`).join('\n'))}">${bad.length} ${hEsc(bad[0].state)}</span>`
      : `<span style="color:#16a34a">${list.length} OK</span>`; };
  const rows = [];
  if (x.cpu != null) rows.push(`<span class="hl-cx-l">CPU</span>${bar(x.cpu, 80)}<span class="hl-cx-v">${x.cpu}%</span>`);
  if (x.memPct != null) rows.push(`<span class="hl-cx-l">Memory</span>${bar(x.memPct, 90)}<span class="hl-cx-v">${x.memPct}%</span>`);
  const temps = (x.temps || []).filter(t => t.value != null);
  if ((x.temps || []).length) {
    const hot = temps.length ? Math.max(...temps.map(t => t.value)) : null;
    rows.push(`<span class="hl-cx-l">Temperature</span><span class="text-muted" title="${hEsc((x.temps || []).map(t => `${t.name}: ${t.value != null ? t.value + ' °C, ' : ''}${t.state}`).join('\n'))}">${(x.temps || []).length} sensor(s)</span><span class="hl-cx-v">${hot != null ? hot + ' °C · ' : ''}${okCount(x.temps)}</span>`);
  }
  if ((x.fans || []).length) rows.push(`<span class="hl-cx-l">Fans</span><span></span><span class="hl-cx-v">${okCount(x.fans)}</span>`);
  if ((x.psus || []).length) rows.push(`<span class="hl-cx-l">Power supply</span><span></span><span class="hl-cx-v">${okCount(x.psus)}</span>`);
  for (const p of (x.poe || [])) rows.push(`<span class="hl-cx-l">PoE${(x.poe || []).length > 1 ? ' #' + p.unit : ''}</span>${bar(p.power ? (p.used / p.power) * 100 : 0, 90)}<span class="hl-cx-v">${p.used ?? '—'} / ${p.power} W</span>`);
  if (x.aps != null) rows.push(`<span class="hl-cx-l">Access points</span><span></span><span class="hl-cx-v">${x.aps} joined</span>`);
  const ch = (x.chassis || [])[0];
  const serials = (x.chassis || []).map(c => c.serial).filter(Boolean);
  const norm = (v) => String(v || '').replace(/[^0-9a-z]/gi, '').toUpperCase();
  const mismatch = inv && inv.serial_no && serials.length && !serials.some(s => norm(s) === norm(inv.serial_no));
  return `${rows.length ? `<div class="hl-cx">${rows.join('')}</div>` : ''}
    ${ch ? `<div class="hl-meta" title="${hEsc((x.chassis || []).map(c => [c.model, c.serial, c.software].filter(Boolean).join(' · ')).join('\n'))}">${hEsc([ch.model, ch.serial && 'S/N ' + ch.serial, ch.software && 'SW ' + ch.software].filter(Boolean).join(' · '))}${x.chassis.length > 1 ? ` · stack of ${x.chassis.length}` : ''}</div>` : ''}
    ${mismatch ? `<div class="hl-note">⚠ The device reports serial <b>${hEsc(serials.join(', '))}</b>; Server Inventory has <b>${hEsc(inv.serial_no)}</b> — wrong IP address on the record, or the serial needs fixing?</div>` : ''}`;
}

function scrollToStatus(test) {
  const first = hlData.checks.find(test);
  if (!first) return;
  const el = [...document.querySelectorAll('.hl-card')].find(x => x.dataset.status === first.shown_status);
  if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('hl-flash'); setTimeout(() => el.classList.remove('hl-flash'), 1500); }
}

// ── Collectors (IT admin) ─────────────────────────────────────────────────────
function setupCollectorModal() {
  const ov = document.getElementById('col-overlay');
  const body = document.getElementById('col-body');
  const save = document.getElementById('col-save');
  const form = body.innerHTML;
  const close = () => { ov.classList.remove('open'); body.innerHTML = form; save.style.display = ''; loadHealth(); };
  document.getElementById('btn-add-col').addEventListener('click', () => {
    body.innerHTML = form; save.style.display = '';
    if (typeof fillCountrySelects === 'function') fillCountrySelects(body);
    ov.classList.add('open');
    document.getElementById('col-name').focus();
  });
  save.addEventListener('click', async () => {
    const name = document.getElementById('col-name').value.trim();
    if (!name) { showToast('Give the collector a name', 'error'); return; }
    save.disabled = true;
    try {
      const r = await apiPost('/api/health/collectors', { name, site: document.getElementById('col-site').value.trim(),
        country: document.getElementById('col-country').value });
      save.style.display = 'none';
      body.innerHTML = `<p class="text-sm" style="margin-top:0">✅ Collector <b>${hEsc(r.name)}</b> created. Put this key in <code>config.json</code> on the office PC
        (<code>"key": "…"</code>). <b>It is shown only once.</b></p>
        <div style="display:flex;gap:8px"><input class="form-control" id="col-key" readonly value="${hEsc(r.key)}" style="font-family:monospace">
        <button class="btn btn-primary btn-sm" id="col-copy">Copy</button></div>
        <p class="text-muted text-sm">Next: on the PC run <code>npm install</code>, <code>node collector.js --once</code> to test, then <code>install-windows.ps1</code>. Steps: <code>collector/README.md</code>.</p>`;
      document.getElementById('col-copy').addEventListener('click', async () => {
        const inp = document.getElementById('col-key'); inp.select();
        try { await navigator.clipboard.writeText(inp.value); } catch { document.execCommand('copy'); }
        showToast('Key copied');
      });
    } catch (err) {
      let m = 'Could not create the collector'; try { m = JSON.parse(err.message).error || m; } catch { /* keep */ }
      showToast(m, 'error');
    } finally { save.disabled = false; }
  });
  document.getElementById('col-close').addEventListener('click', close);
  document.getElementById('col-cancel').addEventListener('click', close);
}

// ── Devices from Server Inventory (per collector) ─────────────────────────────
// Network devices / Cisco devices of the collector's country; ticked ones are checked by SNMP with the settings of their
// profile in the collector's config.json (blank = "inventory.snmp"). IT admins save; other IT users can look.
let hlDev = null;
async function openDevices(colId) {
  let ov = document.getElementById('dev-ov');
  if (!ov) {
    document.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="dev-ov"><div class="modal" style="max-width:1000px">
      <div class="modal-header"><span class="modal-title" id="dev-t">Devices</span><button class="modal-close" onclick="closeDevices()" aria-label="Close">✕</button></div>
      <div class="modal-body" style="padding-top:10px">
        <p class="text-sm text-muted" style="margin:0 0 8px">Tick the Server Inventory devices this collector should check by <b>SNMP</b> every minute (up time, ports,
          traffic; Cisco also CPU, memory, temperature, fans, power supplies, PoE and serial). The collector picks the list up within 10 minutes.
          SNMP passwords stay on the collector PC: <b>Profile</b> names a set of settings in its <code>config.json</code> (<code>inventory.profiles</code>);
          blank = <code>inventory.snmp</code>. A device needs an IP address (Server Inventory, or its Network map device).</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <input class="form-control" id="dev-q" placeholder="Search name, model, IP, location…" style="max-width:300px">
          <select class="form-control" id="dev-f" style="max-width:220px">
            <option value="">All network devices</option><option value="cisco">Cisco only</option><option value="picked">Monitored only</option><option value="ip">With an IP address</option></select>
          <span class="text-muted text-sm" id="dev-n" style="align-self:center"></span>
        </div>
        <div class="table-wrap" style="max-height:52vh;overflow:auto"><table class="hl-dev-tbl">
          <thead><tr><th style="width:28px"></th><th>Device</th><th>Model</th><th>Category</th><th>IP</th><th>Location</th><th>Profile</th><th>Now</th></tr></thead>
          <tbody id="dev-b"></tbody></table></div>
      </div>
      <div class="modal-footer"><button class="btn btn-ghost" onclick="closeDevices()">Close</button><button class="btn btn-primary" id="dev-save">Save</button></div>
    </div></div>`);
    ov = document.getElementById('dev-ov');
    document.getElementById('dev-q').addEventListener('input', renderDevices);
    document.getElementById('dev-f').addEventListener('change', renderDevices);
    document.getElementById('dev-b').addEventListener('change', (e) => {
      const tr = e.target.closest('tr[data-id]'); if (!tr) return;
      const d = hlDev.devices.find(x => x.id === Number(tr.dataset.id)); if (!d) return;
      if (e.target.matches('.dev-pick')) d.picked = e.target.checked;
      if (e.target.matches('.dev-prof')) d.profile = e.target.value.trim();
      renderCount();
    });
    document.getElementById('dev-save').addEventListener('click', saveDevices);
  }
  document.getElementById('dev-b').innerHTML = '<tr><td colspan="8" class="empty-state">Loading…</td></tr>';
  ov.classList.add('open');
  try {
    hlDev = await apiGet(`/api/health/collectors/${colId}/devices`);
    const c = hlDev.collector;
    document.getElementById('dev-t').textContent = `Devices checked by "${c.name}"${c.country ? ` · ${c.country}` : ''}`;
    document.getElementById('dev-save').style.display = hlData && hlData.canManage ? '' : 'none';
    renderDevices();
  } catch (e) {
    let m = 'Could not load the devices'; try { m = JSON.parse(e.message).error || m; } catch { /* keep */ }
    document.getElementById('dev-b').innerHTML = `<tr><td colspan="8" class="empty-state">${hEsc(m)}</td></tr>`;
  }
}
function closeDevices() { document.getElementById('dev-ov').classList.remove('open'); }
function renderCount() {
  const n = hlDev.devices.filter(d => d.picked).length;
  const shown = document.querySelectorAll('#dev-b tr[data-id]').length;
  document.getElementById('dev-n').textContent = `${n} ticked · showing ${shown} of ${hlDev.devices.length}`;
}
function renderDevices() {
  const q = document.getElementById('dev-q').value.trim().toLowerCase();
  const f = document.getElementById('dev-f').value;
  const can = hlData && hlData.canManage;
  const rows = hlDev.devices.filter(d => (!q || [d.name, d.model, d.ip, d.location, d.category, d.serial].join(' ').toLowerCase().includes(q))
    && (!f || (f === 'cisco' ? d.vendor === 'cisco' : f === 'picked' ? d.picked : !d.no_ip)));
  document.getElementById('dev-b').innerHTML = rows.length ? rows.map(d => `<tr data-id="${d.id}" class="${d.no_ip ? 'hl-noip' : ''}">
      <td><input type="checkbox" class="dev-pick" ${d.picked ? 'checked' : ''} ${!can || (d.no_ip && !d.picked) ? 'disabled' : ''} aria-label="Monitor ${hEsc(d.name)}"></td>
      <td><a href="/server-inventory.html?view=${d.id}" target="_blank" rel="noopener">${hEsc(d.name)}</a>${d.it_ot === 'OT' ? ' <span class="badge">OT</span>' : ''}</td>
      <td>${hEsc(d.model)}</td><td>${hEsc(d.category)}</td>
      <td>${d.no_ip ? '<span title="Add the management IP in Server Inventory (or on the Network map device) to monitor it">no IP</span>'
        : `${hEsc(d.ip)}${d.ip_from_map ? ' <span class="text-muted" title="Management IP of its device on the Network map (the Server Inventory record has none)">(map)</span>' : ''}`}</td>
      <td>${hEsc(d.location)}</td>
      <td><input class="form-control dev-prof" value="${hEsc(d.profile)}" placeholder="default" style="max-width:110px;padding:2px 6px;font-size:12px" ${can && !d.no_ip ? '' : 'disabled'}></td>
      <td>${d.check ? pill(d.check.status) : d.picked ? '<span class="text-muted">waiting</span>' : ''}</td></tr>`).join('')
    : '<tr><td colspan="8" class="empty-state">No device matches. Network devices (switch, router, firewall, WLC, access point …) and Cisco devices of this country are listed here.</td></tr>';
  renderCount();
}
async function saveDevices() {
  const btn = document.getElementById('dev-save'); btn.disabled = true;
  try {
    const targets = hlDev.devices.filter(d => d.picked).map(d => ({ server_id: d.id, profile: d.profile || '' }));
    const r = await apiPut(`/api/health/collectors/${hlDev.collector.id}/targets`, { targets });
    showToast(`Saved — ${r.targets} device(s) monitored${r.added ? `, ${r.added} added` : ''}${r.removed ? `, ${r.removed} removed` : ''}`);
    closeDevices(); loadHealth();
  } catch (e) {
    let m = 'Could not save'; try { m = JSON.parse(e.message).error || m; } catch { /* keep */ }
    showToast(m, 'error');
  } finally { btn.disabled = false; }
}

// ── Internet lines from the Network map (per collector) ───────────────────────
// Every Network map device with role "ISP / external" (leased line / FTTH routers). Tick a line, pick the IP to ping
// (the ISP gateway of that line is suggested: it answers only while the line works) or type another. IT admins save.
let hlLines = null;
async function openLines(colId) {
  let ov = document.getElementById('ln-ov');
  if (!ov) {
    document.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="ln-ov"><div class="modal" style="max-width:980px">
      <div class="modal-header"><span class="modal-title" id="ln-t">Internet lines</span><button class="modal-close" onclick="closeLines()" aria-label="Close">✕</button></div>
      <div class="modal-body" style="padding-top:10px">
        <p class="text-sm text-muted" style="margin:0 0 8px">The ISP lines on the <b>Network map</b> (devices with role <i>ISP / external</i>). Tick the lines this collector
          should <b>ping every minute</b> (5 pings): no reply → <b>Down</b> and an alert, packet loss or slower than 150 ms → <b>Warning</b>.
          Pick the IP to ping: best the <b>ISP gateway</b> of that line (it sits on the ISP side, so it only answers while the line works);
          the router's own address only shows the box is on. The collector picks the list up within 10 minutes.</p>
        <div class="table-wrap" style="max-height:52vh;overflow:auto"><table class="hl-dev-tbl">
          <thead><tr><th style="width:28px"></th><th>Site</th><th>Line</th><th>Model</th><th>IP to ping</th><th>Now</th></tr></thead>
          <tbody id="ln-b"></tbody></table></div>
      </div>
      <div class="modal-footer"><span class="text-muted text-sm" id="ln-n" style="margin-right:auto"></span><button class="btn btn-ghost" onclick="closeLines()">Close</button><button class="btn btn-primary" id="ln-save">Save</button></div>
    </div></div>`);
    ov = document.getElementById('ln-ov');
    const body = document.getElementById('ln-b');
    const sync = (tr) => {
      const l = hlLines.lines.find(x => x.device_id === Number(tr.dataset.id)); if (!l) return;
      l.picked = tr.querySelector('.ln-pick').checked;
      const sel = tr.querySelector('.ln-sel'), other = tr.querySelector('.ln-ip');
      other.style.display = sel.value === '__other' ? '' : 'none';
      l.ip = sel.value === '__other' ? other.value.trim() : sel.value;
      if (l.picked && !l.ip) other.focus();
      renderLineCount();
    };
    body.addEventListener('change', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) sync(tr); });
    body.addEventListener('input', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr && e.target.matches('.ln-ip')) sync(tr); });
    document.getElementById('ln-save').addEventListener('click', saveLines);
  }
  document.getElementById('ln-b').innerHTML = '<tr><td colspan="6" class="empty-state">Loading…</td></tr>';
  ov.classList.add('open');
  try {
    hlLines = await apiGet(`/api/health/collectors/${colId}/lines`);
    const c = hlLines.collector;
    document.getElementById('ln-t').textContent = `Internet lines pinged by "${c.name}"${c.site ? ` · ${c.site}` : ''}`;
    document.getElementById('ln-save').style.display = hlData && hlData.canManage ? '' : 'none';
    for (const l of hlLines.lines) if (!l.picked) l.ip = l.suggested;
    renderLines();
  } catch (e) {
    let m = 'Could not load the lines'; try { m = JSON.parse(e.message).error || m; } catch { /* keep */ }
    document.getElementById('ln-b').innerHTML = `<tr><td colspan="6" class="empty-state">${hEsc(m)}</td></tr>`;
  }
}
function closeLines() { document.getElementById('ln-ov').classList.remove('open'); }
function renderLineCount() { document.getElementById('ln-n').textContent = `${hlLines.lines.filter(l => l.picked).length} line(s) ticked`; }
function renderLines() {
  const can = hlData && hlData.canManage;
  document.getElementById('ln-b').innerHTML = hlLines.lines.length ? hlLines.lines.map(l => {
    const known = l.ips.some(x => x.ip === l.ip);
    const opts = l.ips.map(x => `<option value="${hEsc(x.ip)}"${x.ip === l.ip ? ' selected' : ''}>${hEsc(x.ip)} — ${hEsc(x.name)}${x.ip === l.suggested ? ' ✓' : ''}</option>`).join('')
      + `<option value="__other"${!known ? ' selected' : ''}>Other IP…</option>`;
    return `<tr data-id="${l.device_id}">
      <td><input type="checkbox" class="ln-pick" ${l.picked ? 'checked' : ''} ${can ? '' : 'disabled'} aria-label="Ping ${hEsc(l.alias || l.hostname)}"></td>
      <td>${hEsc(l.site)}</td>
      <td><a href="/network-map.html?site=${encodeURIComponent(l.site)}&host=${encodeURIComponent(l.hostname)}" target="_blank" rel="noopener">${hEsc(l.hostname)}</a>${l.alias ? `<div class="text-muted">${hEsc(l.alias)}</div>` : ''}</td>
      <td>${hEsc(l.model)}</td>
      <td style="white-space:nowrap"><select class="form-control ln-sel" style="display:inline-block;width:auto;max-width:240px;padding:2px 6px;font-size:12px" ${can ? '' : 'disabled'}>${opts}</select>
        <input class="form-control ln-ip" value="${hEsc(known ? '' : l.ip)}" placeholder="e.g. 113.161.1.1" style="display:${known ? 'none' : 'inline-block'};width:130px;padding:2px 6px;font-size:12px" ${can ? '' : 'disabled'}></td>
      <td>${l.check ? `${pill(l.check.status)}<div class="text-muted" style="font-size:11px">${hEsc(l.check.summary)}</div>` : l.picked ? '<span class="text-muted">waiting</span>' : ''}</td></tr>`;
  }).join('') : '<tr><td colspan="6" class="empty-state">No internet lines on the Network map yet. Give the ISP routers the role <b>ISP / external</b> on the Network map (with their IP addresses), then open this again.</td></tr>';
  renderLineCount();
}
async function saveLines() {
  const btn = document.getElementById('ln-save');
  const lines = hlLines.lines.filter(l => l.picked).map(l => ({ device_id: l.device_id, ip: l.ip || '' }));
  const bad = hlLines.lines.find(l => l.picked && !/^\d{1,3}(\.\d{1,3}){3}$/.test(l.ip || ''));
  if (bad) { showToast(`Pick or type the IP to ping for ${bad.alias || bad.hostname}`, 'error'); return; }
  btn.disabled = true;
  try {
    const r = await apiPut(`/api/health/collectors/${hlLines.collector.id}/lines`, { lines });
    showToast(`Saved — ${r.lines} line(s) pinged${r.removed ? `, ${r.removed} removed` : ''}`);
    closeLines(); loadHealth();
  } catch (e) {
    let m = 'Could not save'; try { m = JSON.parse(e.message).error || m; } catch { /* keep */ }
    showToast(m, 'error');
  } finally { btn.disabled = false; }
}

async function revokeCollector(id, name) {
  if (!confirm(`Revoke the key of "${name}"? That PC can no longer send checks (its last results stay until you delete it).`)) return;
  try { await apiPost(`/api/health/collectors/${id}/revoke`, {}); showToast('Key revoked'); loadHealth(); }
  catch { showToast('Could not revoke', 'error'); }
}
async function deleteCollector(id, name) {
  if (!confirm(`Delete "${name}" and all its checks and history?`)) return;
  try { await apiDelete(`/api/health/collectors/${id}`); showToast('Collector deleted'); loadHealth(); }
  catch { showToast('Could not delete', 'error'); }
}

document.addEventListener('DOMContentLoaded', () => {
  // IT team only.
  setTimeout(() => { const u = window.CURRENT_USER; if (u && u.team !== 'IT') window.location.href = '/'; }, 400);
  loadHealth();
  setupCollectorModal();
  if (typeof loadAlertButton === 'function') loadAlertButton('alert-btn-slot', '');
  document.getElementById('btn-refresh').addEventListener('click', loadHealth);
  hlTimer = setInterval(() => { if (!document.hidden) loadHealth(); }, HL_REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadHealth(); });
});
