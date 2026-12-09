#!/usr/bin/env node
/* Hayat System Health collector — runs on an always-on PC / VM INSIDE the office network.

   Every minute it checks the systems listed in config.json and pushes the results to
   https://asset.hayat.io.vn (System Health page). Outgoing HTTPS only — nothing in the
   office has to be opened to the internet.

   Check types:
     snmp  router / switch / UPS: up time, interfaces (up/down, traffic), via SNMP v2c or v3 (read-only).
           Cisco devices (found by their SNMP id) also give CPU, memory, temperature / fans / power supplies, PoE power,
           interface errors, model / serial / IOS version and, on a wireless controller, the access points joined.
     ping  is the device answering?
     http  does an internal web app answer (and how fast)?
     tcp   is a port open (e.g. RDP 3389, SSH 22, SMB 445)?

   Usage:  node collector.js            run forever (every `intervalSeconds`)
           node collector.js --once     run the checks once, print them, send them, exit
           node collector.js --dry-run  run once and print, don't send
           node collector.js --config D:\path\config.json

   Internet lines: the ISP lines IT ticked on the website (Monitoring → Collectors → 🌐 Internet lines) are pinged 5 times
   every round: no reply = DOWN, some lost or slow = warning. Nothing to set in config.json.

   Devices from Server Inventory: with "inventory" in config.json, the collector also asks the website every few minutes
   which Server Inventory devices IT ticked for it (Monitoring → Collectors → Devices) and checks each one by SNMP with the
   settings of its profile ("inventory.profiles"; no profile → "inventory.snmp"). The SNMP passwords stay in config.json. */

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');

const VERSION = '1.3.0';
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const cfgPath = args.includes('--config') ? args[args.indexOf('--config') + 1] : path.join(__dirname, 'config.json');

function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  if (!cfg.server || !cfg.key) throw new Error('config.json needs "server" and "key"');
  cfg.intervalSeconds = Math.max(30, Number(cfg.intervalSeconds) || 60);
  cfg.checks = Array.isArray(cfg.checks) ? cfg.checks : [];
  // Each check needs a stable key; two checks on the same address get their name added.
  const seen = new Set();
  for (const c of cfg.checks) {
    let k = c.key || `${c.type}:${c.url || c.host || ''}${c.port ? ':' + c.port : ''}`;
    if (seen.has(k)) k += '#' + (c.name || seen.size);
    seen.add(k);
    c._key = k;
  }
  return cfg;
}

const log = (...a) => console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a);
const keyOf = (c) => c._key || c.key || `${c.type}:${c.url || c.host || ''}`;

// ── ping ──────────────────────────────────────────────────────────────────────
// `count` pings in one go (1 by default; internet lines use 5) → { ok, ms (average), sent, received }.
function ping(host, timeoutMs = 1500, count = 1) {
  const win = process.platform === 'win32';
  const n = Math.max(1, Math.min(20, Number(count) || 1));
  const a = win ? ['-n', String(n), '-w', String(timeoutMs), host] : ['-c', String(n), '-i', '0.5', '-W', String(Math.ceil(timeoutMs / 1000)), host];
  const t0 = Date.now();
  return new Promise((resolve) => {
    execFile('ping', a, { timeout: n * (timeoutMs + 1000) + 3000, windowsHide: true }, (err, stdout) => {
      if (err && err.code === 'ENOENT') return resolve({ ok: false, ms: null, missing: true, sent: n, received: 0 });
      // Windows prints "Destination host unreachable" with exit code 0 — only real reply lines (with TTL) count.
      const replies = String(stdout || '').split(/\r?\n/).filter(l => /ttl=/i.test(l));
      const times = replies.map(l => { const m = l.match(/time[=<]\s*([\d.]+)\s*ms/i); return m ? Number(m[1]) : null; }).filter(v => v != null);
      const received = replies.length;
      const ms = received ? (times.length ? Math.round(times.reduce((x, y) => x + y, 0) / times.length) : Date.now() - t0) : null;
      resolve({ ok: received > 0, ms, sent: n, received });
    });
  });
}

async function checkPing(c) {
  const r = await ping(c.host, c.timeoutMs, c.count);
  if (r.missing) return { status: 'unknown', latency_ms: null, summary: 'The ping command is not available on the collector PC' };
  if (!r.ok) return { status: 'down', latency_ms: null, summary: r.sent > 1 ? `No reply (${r.sent} pings lost)` : 'No reply to ping',
    detail: r.sent > 1 ? { sent: r.sent, received: 0, loss: 100 } : undefined };
  const lost = r.sent - r.received, loss = Math.round((lost / r.sent) * 100);
  return { status: lost ? 'warn' : 'up', latency_ms: r.ms,
    summary: r.sent > 1 ? `${r.received}/${r.sent} replies${lost ? ` (${loss}% loss)` : ''} · avg ${r.ms} ms` : `Reply in ${r.ms} ms`,
    detail: r.sent > 1 ? { sent: r.sent, received: r.received, loss } : undefined };
}

// ── tcp port ─────────────────────────────────────────────────────────────────
function checkTcp(c) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const s = net.connect({ host: c.host, port: Number(c.port), timeout: c.timeoutMs || 3000 });
    const done = (ok, why) => { s.destroy(); const ms = Date.now() - t0;
      resolve({ status: ok ? 'up' : 'down', latency_ms: ok ? ms : null, summary: ok ? `Port ${c.port} open (${ms} ms)` : `Port ${c.port}: ${why}` }); };
    s.on('connect', () => done(true));
    s.on('timeout', () => done(false, 'no answer'));
    s.on('error', (e) => done(false, e.code || e.message));
  });
}

// ── http(s) ──────────────────────────────────────────────────────────────────
// Old router / NAS / camera admin pages often speak only old TLS (1.0 / 1.1, weak ciphers, legacy renegotiation), which
// Node refuses by default (EPROTO). For a device page we don't verify (no "verifyTls"), a TLS failure is tried once more
// accepting old TLS: we only want to know that the page answers. "legacyTls": true uses it from the start.
const crypto = require('crypto');
const LEGACY_TLS = { minVersion: 'TLSv1', ciphers: 'DEFAULT:@SECLEVEL=0',
  secureOptions: (crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT || 0) | (crypto.constants.SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION || 0) };
const isTlsError = (e) => /^(EPROTO|ECONNRESET)$|^ERR_SSL_|^ERR_TLS_/.test(String(e && e.code || '')) || /ssl|tls|handshake/i.test(String(e && e.message || ''));

function httpOnce(c, legacy) {
  const t0 = Date.now();
  const u = new URL(c.url);
  const mod = u.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    // Internal devices usually have self-signed certificates → not verified unless "verifyTls": true.
    const opts = { method: 'GET', timeout: c.timeoutMs || 8000, rejectUnauthorized: !!c.verifyTls,
      headers: { 'User-Agent': 'HayatHealthCollector/' + VERSION } };
    if (legacy && u.protocol === 'https:') Object.assign(opts, LEGACY_TLS, { agent: false });
    const req = mod.request(u, opts, (res) => {
      res.resume();
      const ms = Date.now() - t0;
      const okCodes = c.okStatus || [200, 201, 204, 301, 302, 303, 307, 308, 401, 403];
      const ok = okCodes.includes(res.statusCode);
      const slow = ok && c.slowMs && ms > c.slowMs;
      resolve({ status: !ok ? 'down' : slow ? 'warn' : 'up', latency_ms: ms,
        summary: `HTTP ${res.statusCode} in ${ms} ms${slow ? ' (slow)' : ''}${legacy ? ' · old TLS' : ''}` });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e) => resolve({ status: 'down', latency_ms: null, summary: `No answer (${e.code || e.message})`, _tls: isTlsError(e) }));
    req.end();
  });
}

async function checkHttp(c) {
  const https1 = String(c.url || '').startsWith('https:');
  let r = await httpOnce(c, https1 && !!c.legacyTls);
  if (r._tls && https1 && !c.legacyTls && !c.verifyTls) {
    const r2 = await httpOnce(c, true);
    if (r2.status !== 'down' || !r2._tls) r = r2;
  }
  delete r._tls;
  return r;
}

// ── snmp ─────────────────────────────────────────────────────────────────────
let snmp = null;
function snmpLib() {
  if (!snmp) {
    try { snmp = require('net-snmp'); }
    catch { throw new Error('SNMP module missing — run "npm install" in the collector folder'); }
  }
  return snmp;
}
const OID = {
  sysDescr: '1.3.6.1.2.1.1.1.0', sysObjectID: '1.3.6.1.2.1.1.2.0', sysUpTime: '1.3.6.1.2.1.1.3.0', sysName: '1.3.6.1.2.1.1.5.0',
  ifDescr: '1.3.6.1.2.1.2.2.1.2', ifType: '1.3.6.1.2.1.2.2.1.3', ifAdmin: '1.3.6.1.2.1.2.2.1.7', ifOper: '1.3.6.1.2.1.2.2.1.8',
  ifIn: '1.3.6.1.2.1.2.2.1.10', ifOut: '1.3.6.1.2.1.2.2.1.16',
  ifName: '1.3.6.1.2.1.31.1.1.1.1', ifHCIn: '1.3.6.1.2.1.31.1.1.1.6', ifHCOut: '1.3.6.1.2.1.31.1.1.1.10',
  ifAlias: '1.3.6.1.2.1.31.1.1.1.18', ifInErrors: '1.3.6.1.2.1.2.2.1.14', ifOutErrors: '1.3.6.1.2.1.2.2.1.20',
  ifSpeed: '1.3.6.1.2.1.2.2.1.5', ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15', ifLastChange: '1.3.6.1.2.1.2.2.1.9',
  ipAdEntIfIndex: '1.3.6.1.2.1.4.20.1.2',          // IP-MIB: the router's own addresses → interface
  arpPhys: '1.3.6.1.2.1.4.22.1.2',                 // ipNetToMediaPhysAddress (index ifIndex.ip): devices seen (ARP)
  hrCpu: '1.3.6.1.2.1.25.3.3.1.2',                 // HOST-RESOURCES-MIB: CPU load per processor (%)
  hrStType: '1.3.6.1.2.1.25.2.3.1.2', hrStUnits: '1.3.6.1.2.1.25.2.3.1.4', hrStSize: '1.3.6.1.2.1.25.2.3.1.5', hrStUsed: '1.3.6.1.2.1.25.2.3.1.6',
};
const HR_RAM = '1.3.6.1.2.1.25.2.1.2';
// Cisco (enterprise 9) and standard MIBs Cisco devices answer — each part is optional: a model that does not have it
// just shows nothing for it.
const CISCO = {
  cpu5min: '1.3.6.1.4.1.9.9.109.1.1.1.1.8',        // CISCO-PROCESS-MIB cpmCPUTotal5minRev (%), one row per CPU
  cpu1min: '1.3.6.1.4.1.9.9.109.1.1.1.1.7',
  memUsed: '1.3.6.1.4.1.9.9.48.1.1.1.5',           // CISCO-MEMORY-POOL-MIB (bytes) — row 1 = Processor
  memFree: '1.3.6.1.4.1.9.9.48.1.1.1.6',
  memName: '1.3.6.1.4.1.9.9.48.1.1.1.2',
  hcMemUsed: '1.3.6.1.4.1.9.9.221.1.1.1.1.18',     // CISCO-ENHANCED-MEMPOOL-MIB (IOS-XE: Catalyst 9000, ISR 4000)
  hcMemFree: '1.3.6.1.4.1.9.9.221.1.1.1.1.20',
  hcMemName: '1.3.6.1.4.1.9.9.221.1.1.1.1.3',
  sysCpu: '1.3.6.1.4.1.9.9.305.1.1.1.0',           // CISCO-SYSTEM-EXT-MIB (NX-OS: Nexus) — % CPU / % memory
  sysMem: '1.3.6.1.4.1.9.9.305.1.1.2.0',
  tempDescr: '1.3.6.1.4.1.9.9.13.1.3.1.2', tempValue: '1.3.6.1.4.1.9.9.13.1.3.1.3', tempState: '1.3.6.1.4.1.9.9.13.1.3.1.6',
  fanDescr: '1.3.6.1.4.1.9.9.13.1.4.1.2', fanState: '1.3.6.1.4.1.9.9.13.1.4.1.3',   // CISCO-ENVMON-MIB
  psuDescr: '1.3.6.1.4.1.9.9.13.1.5.1.2', psuState: '1.3.6.1.4.1.9.9.13.1.5.1.3',
  poePower: '1.3.6.1.2.1.105.1.3.1.1.2',           // POWER-ETHERNET-MIB: PoE budget (W) / used (W) per switch
  poeUsed: '1.3.6.1.2.1.105.1.3.1.1.4',
  entClass: '1.3.6.1.2.1.47.1.1.1.1.5',            // ENTITY-MIB: class 3 = chassis
  entModel: '1.3.6.1.2.1.47.1.1.1.1.13', entSerial: '1.3.6.1.2.1.47.1.1.1.1.11', entSw: '1.3.6.1.2.1.47.1.1.1.1.10',
  apName: '1.3.6.1.4.1.14179.2.2.1.1.3',           // AIRESPACE-WIRELESS-MIB: access points joined to a WLC
};
const ENV_STATE = { 1: 'normal', 2: 'warning', 3: 'critical', 4: 'shutdown', 5: 'not present', 6: 'not working' };

function snmpSession(c) {
  const s = snmpLib();
  const opts = { port: c.port || 161, timeout: c.timeoutMs || 3000, retries: 1 };
  if (String(c.version || '2c') === '3') {
    const user = { name: c.user, level: s.SecurityLevel.noAuthNoPriv };
    if (c.authKey) {
      user.level = s.SecurityLevel.authNoPriv;
      user.authProtocol = /sha/i.test(c.authProtocol || 'sha') ? s.AuthProtocols.sha : s.AuthProtocols.md5;
      user.authKey = c.authKey;
    }
    if (c.privKey) {
      user.level = s.SecurityLevel.authPriv;
      user.privProtocol = /aes/i.test(c.privProtocol || 'aes') ? s.PrivProtocols.aes : s.PrivProtocols.des;
      user.privKey = c.privKey;
    }
    return s.createV3Session(c.host, user, { ...opts, version: s.Version3 });
  }
  return s.createSession(c.host, c.community || 'public', { ...opts, version: s.Version2c });
}

const snmpGet = (sess, oids) => new Promise((resolve, reject) => {
  sess.get(oids, (err, vbs) => {
    if (err) return reject(err);
    const out = {};
    vbs.forEach((vb, i) => { out[oids[i]] = snmpLib().isVarbindError(vb) ? null : vb.value; });
    resolve(out);
  });
});
// Walk a column → { index: value }. A missing column (e.g. no 64-bit counters) returns {};
// a device that never finishes answering is cut off after `limitMs` with what arrived so far.
const snmpWalk = (sess, base, limitMs = 8000) => new Promise((resolve) => {
  const out = {};
  const timer = setTimeout(() => resolve(out), limitMs);
  sess.subtree(base, 20, (vbs) => {
    for (const vb of vbs) if (!snmpLib().isVarbindError(vb)) out[vb.oid.slice(base.length + 1)] = vb.value;
  }, () => { clearTimeout(timer); resolve(out); });
});

const text = (v) => (v == null ? '' : Buffer.isBuffer(v) ? v.toString('utf8').replace(/\0/g, '').trim() : String(v));
// SNMP numbers: plain numbers, or a big-endian Buffer for 64-bit counters (Counter64).
const num = (v) => {
  if (v == null) return null;
  if (Buffer.isBuffer(v)) return v.length ? Number(BigInt('0x' + v.toString('hex'))) : 0;
  return Number(v);
};
function fmtUptime(ticks) {
  let s = Math.floor(Number(ticks) / 100);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
const fmtBps = (b) => (b == null ? '—' : b >= 1e9 ? (b / 1e9).toFixed(1) + ' Gbps' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' Mbps'
  : b >= 1e3 ? (b / 1e3).toFixed(0) + ' kbps' : Math.round(b) + ' bps');

const lastCounters = new Map();   // check key → { t, ifIndex → { in, out } }
const histories = new Map();      // check key → Map(ifIndex → [[in kbps, out kbps], …]) — the last hour
const HISTORY_POINTS = 60;

async function checkSnmp(c, key) {
  let sess;
  try {
    sess = snmpSession(c);
    const sys = await snmpGet(sess, [OID.sysDescr, OID.sysUpTime, OID.sysName, OID.sysObjectID]);
    const [descr, type, admin, oper, name, alias, hcIn, hcOut, inErr, outErr] = await Promise.all(
      [OID.ifDescr, OID.ifType, OID.ifAdmin, OID.ifOper, OID.ifName, OID.ifAlias, OID.ifHCIn, OID.ifHCOut, OID.ifInErrors, OID.ifOutErrors]
        .map(o => snmpWalk(sess, o, (c.timeoutMs || 3000) * 3)));
    const use64 = Object.keys(hcIn).length > 0;
    const [in32, out32] = use64 ? [{}, {}] : await Promise.all([OID.ifIn, OID.ifOut].map(o => snmpWalk(sess, o, (c.timeoutMs || 3000) * 3)));
    // Extra readings (each optional — a device that hasn't got one just shows nothing for it): link speed, when each
    // interface last changed state, the router's own IPs, devices seen (ARP), CPU / memory (HOST-RESOURCES-MIB).
    const lim2 = (c.timeoutMs || 3000) * 2;
    const [spd, hspd, lastCh, ipIdx, arp, hrCpu, hrType, hrUnits, hrSize, hrUsed] = await Promise.all(
      [OID.ifSpeed, OID.ifHighSpeed, OID.ifLastChange, OID.ipAdEntIfIndex, OID.arpPhys, OID.hrCpu, OID.hrStType, OID.hrStUnits, OID.hrStSize, OID.hrStUsed]
        .map(o => snmpWalk(sess, o, lim2)));
    const ipsOf = {};
    for (const [ip, idx] of Object.entries(ipIdx)) if (!/^127\./.test(ip)) (ipsOf[num(idx)] = ipsOf[num(idx)] || []).push(ip);
    const arpOf = {};
    for (const k of Object.keys(arp)) { const idx = Number(k.split('.')[0]); arpOf[idx] = (arpOf[idx] || 0) + 1; }
    const upTicks = num(sys[OID.sysUpTime]);

    const now = Date.now();
    const prev = lastCounters.get(key);
    const counters = {};
    let ifaces = Object.keys(descr).map(idx => {
      const inC = num(use64 ? hcIn[idx] : in32[idx]), outC = num(use64 ? hcOut[idx] : out32[idx]);
      const errC = (num(inErr[idx]) || 0) + (num(outErr[idx]) || 0);
      counters[idx] = { in: inC, out: outC, err: errC };
      let inBps = null, outBps = null, errors = null;
      const p = prev && prev.c[idx];
      if (p && p.in != null && inC != null && inC >= p.in && outC >= p.out) {      // skip counter reset / wrap
        const dt = (now - prev.t) / 1000;
        if (dt > 0) { inBps = ((inC - p.in) * 8) / dt; outBps = ((outC - p.out) * 8) / dt; }
      }
      if (p && p.err != null && errC >= p.err) errors = errC - p.err;               // new errors since the last round
      const mbps = num(hspd[idx]) || (num(spd[idx]) ? Math.round(num(spd[idx]) / 1e6) : null);
      const lc = num(lastCh[idx]);
      return { index: Number(idx), name: text(name[idx]) || text(descr[idx]), descr: text(descr[idx]), alias: text(alias[idx]),
        type: num(type[idx]), admin: num(admin[idx]) === 1 ? 'up' : 'down', oper: num(oper[idx]) === 1 ? 'up' : 'down',
        inBps, outBps, inTotal: inC, outTotal: outC, errors,
        speed: mbps || null, since: lc != null && upTicks != null && upTicks >= lc ? Math.round((upTicks - lc) / 100) : null,
        ips: ipsOf[Number(idx)] || [], arp: arpOf[Number(idx)] || 0 };
    });
    const allIfaces = ifaces;
    lastCounters.set(key, { t: now, c: counters });
    // Last hour of traffic per interface (one sample a round, kept in memory; starts again when the collector restarts).
    const hist = histories.get(key) || new Map();
    for (const i of ifaces) if (i.inBps != null) {
      const h = hist.get(i.index) || [];
      h.push([Math.round(i.inBps / 1000), Math.round(i.outBps / 1000)]);   // kbps
      while (h.length > HISTORY_POINTS) h.shift();
      hist.set(i.index, h);
    }
    histories.set(key, hist);
    // CPU / memory from HOST-RESOURCES-MIB (routers and servers that have it).
    const cpus = Object.values(hrCpu).map(num).filter(v => v != null);
    const ramIdx = Object.keys(hrType).find(k => String(hrType[k]) === HR_RAM);
    const host = {
      cpu: cpus.length ? Math.round(cpus.reduce((a, b) => a + b, 0) / cpus.length) : null,
      memPct: ramIdx && num(hrSize[ramIdx]) > 0 ? Math.round((num(hrUsed[ramIdx]) / num(hrSize[ramIdx])) * 100) : null,
      memMB: ramIdx && num(hrSize[ramIdx]) > 0 ? Math.round((num(hrSize[ramIdx]) * (num(hrUnits[ramIdx]) || 1)) / 1048576) : null,
    };
    const arpTotal = Object.values(arpOf).reduce((a, b) => a + b, 0);

    // Which interfaces to show: the ones listed in config ("interfaces"), else every enabled non-loopback one.
    const want = Array.isArray(c.interfaces) && c.interfaces.length ? c.interfaces : null;
    if (want) {
      ifaces = want.map(w => {
        const re = new RegExp(w.match, 'i');
        const f = ifaces.find(i => re.test(i.name) || re.test(i.descr) || re.test(i.alias));
        return f ? { ...f, label: w.label || f.name, required: w.required !== false }
                 : { label: w.label || w.match, name: w.match, oper: 'missing', required: w.required !== false };
      });
    } else if (c.server_id) {
      // A Server Inventory device (often a 48-port switch): only the ports with a description (uplinks, servers, APs …)
      // and the ones with errors; the rest is counted.
      ifaces = ifaces.filter(i => i.admin === 'up' && i.type !== 24 && (i.alias || i.errors > 0) && !/^(vlan|loopback|null|nve|mgmt)/i.test(i.name))
        .map(i => ({ ...i, label: i.name, required: false }));
    } else {
      ifaces = ifaces.filter(i => i.admin === 'up' && i.type !== 24).map(i => ({ ...i, label: i.name, required: false }));
    }
    const downReq = ifaces.filter(i => i.required && i.oper !== 'up');
    const main = ifaces.find(i => i.required && i.oper === 'up' && i.inBps != null) || ifaces.find(i => i.inBps != null);
    // Physical ports (Ethernet), for the "ports up" count.
    const phys = allIfaces.filter(i => i.type === 6 || i.type === 117 || /ethernet|gigabit|^(gi|te|fa|tw|fo|hu|eth)\d/i.test(i.name));
    const errIf = allIfaces.filter(i => i.errors >= (c.errorWarn || 100));

    const isCisco = c.vendor === 'cisco' || /^1\.3\.6\.1\.4\.1\.9\./.test(String(sys[OID.sysObjectID] || '')) || /cisco/i.test(text(sys[OID.sysDescr]));
    const cisco = isCisco ? await ciscoDetail(sess, c) : null;
    const warns = [];
    if (downReq.length) warns.push(`${downReq.map(i => i.label).join(', ')} down`);
    if (errIf.length) warns.push(`errors on ${errIf.slice(0, 3).map(i => i.name).join(', ')}${errIf.length > 3 ? ` +${errIf.length - 3}` : ''}`);
    if (cisco) warns.push(...cisco.warnings);

    const summary = [`Up ${fmtUptime(sys[OID.sysUpTime])}`, ...warns.slice(0, 3),
      cisco && cisco.cpu != null && !warns.some(w => /^CPU/.test(w)) ? `CPU ${cisco.cpu}%` : '',
      cisco && cisco.memPct != null && !warns.some(w => /^memory/.test(w)) ? `Mem ${cisco.memPct}%` : '',
      !downReq.length && main ? `${main.label} ↓${fmtBps(main.inBps)} ↑${fmtBps(main.outBps)}` : ''].filter(Boolean).join(' · ');
    return {
      status: downReq.length && c.downIfAnyRequired ? 'down' : warns.length ? 'warn' : 'up',
      latency_ms: null,
      summary,
      detail: { sysName: text(sys[OID.sysName]), sysDescr: text(sys[OID.sysDescr]).slice(0, 200),
        uptime: fmtUptime(sys[OID.sysUpTime]), uptimeTicks: num(sys[OID.sysUpTime]), counters64: use64,
        ports: phys.length ? { up: phys.filter(i => i.oper === 'up').length, total: phys.length, enabled: phys.filter(i => i.admin === 'up').length } : null,
        cisco: cisco ? { ...cisco, warnings: undefined } : null,
        host: host.cpu != null || host.memPct != null ? host : null,
        arp: arpTotal || null,
        interfaces: ifaces.slice(0, 64).map((i, n) => ({ label: i.label, name: i.name, alias: i.alias, oper: i.oper, required: !!i.required,
          inBps: i.inBps == null ? null : Math.round(i.inBps), outBps: i.outBps == null ? null : Math.round(i.outBps),
          errors: i.errors || 0, speed: i.speed || null, since: i.since, ips: (i.ips || []).slice(0, 3), arp: i.arp || 0,
          // the last hour as kbps pairs, for the first interfaces only (keeps the report small)
          hist: n < 8 && i.index != null ? (hist.get(i.index) || []) : undefined })) },
    };
  } catch (e) {
    // SNMP silent: is the device at least answering ping?
    const p = await ping(c.host);
    if (p.missing) return { status: 'down', latency_ms: null, summary: `No SNMP reply: ${e.message || e}` };
    return { status: p.ok ? 'warn' : 'down', latency_ms: p.ms,
      summary: p.ok ? `Answers ping (${p.ms} ms) but not SNMP — check SNMP settings / community` : `No reply (SNMP and ping): ${e.message || e}` };
  } finally {
    try { sess && sess.close(); } catch { /* ignore */ }
  }
}

// Cisco health: CPU, memory, environment, PoE, chassis model / serial / software, WLC access points.
// Limits (config, per check or in the inventory profile): cpuWarn (80 %), memWarn (90 %), poeWarn (90 %), minAps.
async function ciscoDetail(sess, c) {
  const lim = (c.timeoutMs || 3000) * 2;
  const W = (oid) => snmpWalk(sess, oid, lim);
  const [cpu5, cpu1, memU, memF, memN, hcU, hcF, hcN, tD, tV, tS, fD, fS, pD, pS, poeP, poeU, eC, eM, eSn, eSw, aps] = await Promise.all([
    W(CISCO.cpu5min), W(CISCO.cpu1min), W(CISCO.memUsed), W(CISCO.memFree), W(CISCO.memName), W(CISCO.hcMemUsed), W(CISCO.hcMemFree),
    W(CISCO.hcMemName), W(CISCO.tempDescr), W(CISCO.tempValue), W(CISCO.tempState), W(CISCO.fanDescr), W(CISCO.fanState),
    W(CISCO.psuDescr), W(CISCO.psuState), W(CISCO.poePower), W(CISCO.poeUsed), W(CISCO.entClass), W(CISCO.entModel), W(CISCO.entSerial),
    W(CISCO.entSw), c.wlc === false ? {} : W(CISCO.apName)]);
  let sysExt = {};
  try { sysExt = await snmpGet(sess, [CISCO.sysCpu, CISCO.sysMem]); } catch { sysExt = {}; }
  const vals = (o) => Object.values(o).map(num).filter(v => v != null && Number.isFinite(v));
  const warnings = [];

  // CPU: the busiest CPU (stacks / dual-supervisor have one row each).
  const cpus = vals(cpu5).length ? vals(cpu5) : vals(cpu1);
  let cpu = cpus.length ? Math.max(...cpus) : num(sysExt[CISCO.sysCpu]);
  if (cpu != null && !Number.isFinite(cpu)) cpu = null;
  // Memory: the Processor pool (old MIB, then IOS-XE's enhanced MIB), else NX-OS %.
  const pool = (used, free, names) => {
    const idx = Object.keys(used).find(i => /processor|system|dram|heap/i.test(text(names[i]))) || Object.keys(used)[0];
    if (idx == null) return null;
    const u = num(used[idx]), f = num(free[idx]);
    return u != null && f != null && u + f > 0 ? Math.round((u / (u + f)) * 100) : null;
  };
  let memPct = pool(memU, memF, memN);
  if (memPct == null) memPct = pool(hcU, hcF, hcN);
  if (memPct == null && num(sysExt[CISCO.sysMem]) != null) memPct = num(sysExt[CISCO.sysMem]);
  if (cpu != null && cpu >= (c.cpuWarn || 80)) warnings.push(`CPU high (${cpu}%)`);
  if (memPct != null && memPct >= (c.memWarn || 90)) warnings.push(`memory high (${memPct}%)`);

  // Environment: temperatures, fans, power supplies — anything not "normal" (and present) is a warning.
  const env = (descr, state, value) => Object.keys(state).map(i => ({ name: text(descr[i]) || `#${i}`, state: ENV_STATE[num(state[i])] || String(num(state[i])),
    ...(value ? { value: num(value[i]) } : {}) })).filter(e => e.state !== 'not present').slice(0, 16);
  const temps = env(tD, tS, tV), fans = env(fD, fS), psus = env(pD, pS);
  const bad = (list, what) => { const b = list.filter(e => e.state !== 'normal'); if (b.length) warnings.push(`${what} ${b[0].state}${b.length > 1 ? ` (${b.length})` : ''}`); };
  bad(temps, 'temperature'); bad(fans, 'fan'); bad(psus, 'power supply');

  // PoE: budget and use per switch (stack member).
  const poe = Object.keys(poeP).map(i => ({ unit: Number(i), power: num(poeP[i]), used: num(poeU[i]) })).filter(p => p.power > 0);
  const poeHigh = poe.find(p => p.used != null && (p.used / p.power) * 100 >= (c.poeWarn || 90));
  if (poeHigh) warnings.push(`PoE ${poeHigh.used}/${poeHigh.power} W`);

  // Chassis (class 3): model, serial, software. Stacks have one chassis per member.
  const chassis = Object.keys(eC).filter(i => num(eC[i]) === 3)
    .map(i => ({ model: text(eM[i]), serial: text(eSn[i]), software: text(eSw[i]) })).filter(x => x.model || x.serial).slice(0, 8);

  const apCount = Object.keys(aps).length;
  if (c.minAps && apCount < c.minAps) warnings.push(`${apCount} of ${c.minAps} access points joined`);
  return { cpu, memPct, temps, fans, psus, poe, chassis, aps: apCount || null, warnings };
}

// ── Devices from Server Inventory (inventory targets) ───────────────────────
// Asked again every `inventory.refreshMinutes` (10); the last answer is kept in targets-cache.json, so a restart while
// the internet is down still checks the same devices.
const cachePath = path.join(path.dirname(cfgPath), 'targets-cache.json');
let invTargets = null, invFetchedAt = 0;
async function inventoryChecks(cfg) {
  const inv = cfg.inventory || {};
  if (inv.enabled === false) return [];
  const every = Math.max(2, Number(inv.refreshMinutes) || 10) * 60000;
  if (!invTargets || Date.now() - invFetchedAt > every) {
    const count = (x) => `${x.targets.length} device(s), ${x.lines.length} internet line(s)`;
    try {
      const res = await fetch(cfg.server.replace(/\/+$/, '') + '/api/health/targets', {
        headers: { Authorization: 'Bearer ' + cfg.key, 'User-Agent': 'HayatHealthCollector/' + VERSION }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const got = { targets: j.targets || [], lines: j.lines || [] };
      if (!invTargets || JSON.stringify(got) !== JSON.stringify(invTargets)) log(`From the website: ${count(got)} to monitor`);
      invTargets = got; invFetchedAt = Date.now();
      try { fs.writeFileSync(cachePath, JSON.stringify(got)); } catch { /* read-only folder: fine */ }
    } catch (e) {
      if (!invTargets) {
        try { const c = JSON.parse(fs.readFileSync(cachePath, 'utf8')); invTargets = Array.isArray(c) ? { targets: c, lines: [] } : { targets: c.targets || [], lines: c.lines || [] }; }
        catch { invTargets = { targets: [], lines: [] }; }
      }
      invFetchedAt = Date.now() - every + 60000;   // try again in a minute
      log('could not get the device list from the website:', e.message, `(using ${count(invTargets)} known)`);
    }
  }
  const profiles = inv.profiles || {};
  const devices = invTargets.targets.map(t => {
    const p = (t.profile && profiles[t.profile]) || inv.snmp || {};
    return { ...p, name: t.name + (t.location ? ` (${t.location})` : ''), type: 'snmp', host: t.host, server_id: t.server_id,
      vendor: t.vendor, _key: `inv:${t.server_id}`, _noProfile: !!t.profile && !profiles[t.profile] ? t.profile : '' };
  });
  // Internet lines (Network map): 5 pings each; slower than "lineSlowMs" (default 150 ms) on average → warning.
  const lines = invTargets.lines.map(l => ({ name: l.name + (l.site ? ` (${l.site})` : ''), type: 'ping', host: l.host, count: inv.linePings || 5,
    timeoutMs: 1500, slowMs: inv.lineSlowMs || 150, net_device_id: l.device_id, _key: `line:${l.device_id}` }));
  return [...devices, ...lines];
}

// ── run one round ─────────────────────────────────────────────────────────────
async function runCheck(c) {
  const key = keyOf(c);
  const base = { key, name: c.name || key, kind: c.type, target: c.url || [c.host, c.port].filter(Boolean).join(':'),
    ...(c.server_id ? { server_id: c.server_id } : {}), ...(c.net_device_id ? { net_device_id: c.net_device_id } : {}) };
  if (c._noProfile) return { ...base, status: 'unknown', summary: `SNMP profile "${c._noProfile}" is not in config.json (inventory.profiles)` };
  if (c.server_id && String(c.version || '2c') !== '3' && !c.community) return { ...base, status: 'unknown', summary: 'No SNMP community in config.json (inventory.snmp)' };
  try {
    let r;
    if (c.type === 'snmp') r = await checkSnmp(c, key);
    else if (c.type === 'ping') r = await checkPing(c);
    else if (c.type === 'http') r = await checkHttp(c);
    else if (c.type === 'tcp') r = await checkTcp(c);
    else r = { status: 'unknown', summary: `Unknown check type "${c.type}"` };
    // Optional "slowMs": answering but slower than that → amber.
    if (r.status === 'up' && c.slowMs && r.latency_ms != null && r.latency_ms > c.slowMs) {
      r.status = 'warn';
      if (c.type === 'ping') r.summary += ` (slow, over ${c.slowMs} ms)`;
    }
    return { ...base, ...r };
  } catch (e) {
    return { ...base, status: 'unknown', summary: `Check failed: ${e.message || e}` };
  }
}

async function send(cfg, checks) {
  const res = await fetch(cfg.server.replace(/\/+$/, '') + '/api/health/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key, 'User-Agent': 'HayatHealthCollector/' + VERSION },
    body: JSON.stringify({ version: VERSION, checks }),
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
  return JSON.parse(body);
}

// Keep the log small when running for months: print a check only when its status changes
// (every round with --once / --dry-run), plus an hourly "still running" line.
const lastStatus = new Map();
let rounds = 0, sendFailing = false;
const allChecks = async (cfg) => [...cfg.checks, ...await inventoryChecks(cfg)];
async function round(cfg, verbose) {
  const results = await Promise.all((await allChecks(cfg)).map(runCheck));
  for (const r of results) {
    if (verbose || lastStatus.get(r.key) !== r.status) log(`${r.status.toUpperCase().padEnd(7)} ${r.name} — ${r.summary}`);
    lastStatus.set(r.key, r.status);
  }
  if (flag('--dry-run')) return;
  try {
    const r = await send(cfg, results);
    if (verbose || sendFailing || r.changes) log(`sent ${r.received} checks${r.changes ? `, ${r.changes} status change(s)` : ''}`);
    sendFailing = false;
  } catch (e) { log('could not send to the website:', e.message); sendFailing = true; }
  if (!verbose && ++rounds % Math.round(3600 / cfg.intervalSeconds) === 0) log(`running — ${results.filter(r => r.status === 'up').length}/${results.length} up`);
}

// Running as a service it must never stop: an unexpected error is logged and the next round goes on.
const once = flag('--once') || flag('--dry-run');
if (!once) {
  process.on('uncaughtException', (e) => log('unexpected error (still running):', (e && e.stack) || e));
  process.on('unhandledRejection', (e) => log('unexpected error (still running):', (e && e.stack) || e));
}

(async () => {
  let cfg;
  for (;;) {
    try { cfg = loadConfig(); break; }
    catch (e) {
      const msg = `Config problem (${cfgPath}): ${e.message}`;
      if (once) { console.error(msg); process.exit(1); }
      // As a service: a typo in config.json must not stop monitoring for good — say so, try again in a minute.
      log(msg, '— fix config.json; trying again in 60 s');
      await new Promise(r => setTimeout(r, 60000));
    }
  }
  log(`Hayat System Health collector ${VERSION} — ${cfg.checks.length} check(s), every ${cfg.intervalSeconds}s → ${cfg.server}`);
  if (once) {
    // SNMP traffic rates need two samples — take a second one shortly after the first.
    const snmpChecks = (await allChecks(cfg)).filter(c => c.type === 'snmp');
    if (snmpChecks.length) { await Promise.all(snmpChecks.map(runCheck)); await new Promise(r => setTimeout(r, 5000)); }
    await round(cfg, true);
    return;
  }
  for (;;) {
    const t0 = Date.now();
    try { cfg = loadConfig(); } catch (e) { log('config problem, keeping the previous one:', e.message); }
    try { await round(cfg, false); } catch (e) { log('round failed (still running):', (e && e.message) || e); }
    await new Promise(r => setTimeout(r, Math.max(1000, cfg.intervalSeconds * 1000 - (Date.now() - t0))));
  }
})();
