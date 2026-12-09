# Hayat System Health collector

> **On the app's server instead of a PC:** the collector can run as a container next to the app, all day, with no
> office PC needed. See `deploy/MONITORING-ON-SERVER.md`.

A small program for an **always-on PC or VM inside the office**. Every minute it checks the
router, switches, servers and internal web apps listed in `config.json`, then sends the results
to **https://asset.hayat.io.vn → System Health**.

It only makes **outgoing HTTPS** calls. Nothing in the office is opened to the internet, and the
website never connects into the office network.

| Check type | What it tells you | Typical use |
|---|---|---|
| `snmp` | Up time, every interface up/down, live traffic (Mbps), link speed, IPs, how long each link has been up, the last hour of traffic, CPU / memory and devices seen (when the device offers them) | Routers (DrayTek), switches, UPS |
| `ping` | Is it answering, and how fast | Any device, internet (8.8.8.8) |
| `http` | Does the web page answer, HTTP code, response time | Internal web apps, device admin pages |
| `tcp`  | Is a port open | Server RDP 3389, SSH 22, file share 445 |

---

## 1. Turn on SNMP on the DrayTek Vigor2133 (read-only)

1. Open https://192.168.3.1 → **System Maintenance → SNMP**.
2. Tick **Enable SNMP Agent**.
3. **Get Community**: replace `public` with your own word (letters and numbers, e.g. `hayatMon2026`).
   Leave **Set Community** empty or different, so the collector can only read.
4. **Manager Host IP**: the IP of the collector PC (e.g. `192.168.3.50`), so only that PC is allowed to ask.
5. If your firmware offers **SNMPv3**, you can use it instead (user + SHA/AES keys). See the v3 example below.
6. **OK**. Leave SNMP access from WAN **off**.

> Update the router firmware first (3.9.9.2 or later for the Vigor2133). See System Maintenance → Firmware Upgrade.

## 2. Create the collector key on the website

1. Log in as an **IT admin** → **System Health** → **➕ Add collector**.
2. Name it after the PC (e.g. `HCM office PC`), and pick the site and country.
3. Copy the key that appears (`hc_…`). **It is shown only once.** If it's lost, delete the collector and add a new one.

## 3. Install on the collector PC (Windows)

1. Install **Node.js LTS** (version 18 or newer) from https://nodejs.org (default options).
2. Copy this `collector` folder to the PC, e.g. `C:\HayatCollector`.
3. In that folder, copy `config.example.json` to **`config.json`** and fill in:
   - `key`: the `hc_…` key from step 2
   - `community`: the Get Community from step 1
   - the checks you want (see below)
4. Open **PowerShell** in the folder and test:
   ```powershell
   npm install
   node collector.js --once
   ```
   Each check prints UP / WARN / DOWN, then `sent N checks`. The System Health page shows them within a minute.
5. Install it to start with Windows (run PowerShell **as Administrator**):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
   ```
   It runs as a scheduled task named **Hayat System Health Collector** and writes `collector.log` in the folder.
   Changes to `config.json` are picked up on the next round, with no restart needed.

**Linux:** `npm install`, then run `node collector.js` as a systemd service (Restart=always).

## 4. config.json

```json
{
  "server": "https://asset.hayat.io.vn",
  "key": "hc_…",
  "intervalSeconds": 60,
  "checks": [
    { "name": "DrayTek Vigor2133 (main router)", "type": "snmp", "host": "192.168.3.1",
      "version": "2c", "community": "hayatMon2026",
      "interfaces": [
        { "match": "^wan1$|wan 1", "label": "WAN 1" },
        { "match": "^wan2$|wan 2", "label": "WAN 2" },
        { "match": "wan3|usb|lte",  "label": "WAN 3 (4G backup)", "required": false }
      ] },
    { "name": "Router web page", "type": "http", "url": "https://192.168.3.1/", "slowMs": 3000 },
    { "name": "Internet", "type": "ping", "host": "8.8.8.8", "slowMs": 150 },
    { "name": "File server RDP", "type": "tcp", "host": "192.168.3.10", "port": 3389 }
  ]
}
```

- **`interfaces`** (SNMP): the ports to show. `match` is matched (ignoring case) against the interface
  name or description the device reports. Leave the list out the first time: the collector then
  shows every enabled interface, so you can see the real names (e.g. `WAN1`, `ppp0`) and fill in `match`.
- **`required`**: a required interface that is down turns the device **amber** (WARN).
  Add `"downIfAnyRequired": true` to the check to make it **red** instead. Use `"required": false` for
  backup lines (like the 4G USB WAN) so they're shown but don't raise an alert.
- **`slowMs`**: answering but slower than this turns it amber.
- **`http`**: internal self-signed certificates are accepted. Add `"verifyTls": true` to check the certificate.
  Old admin pages (DrayTek, NAS, cameras) that only speak old TLS are retried with old TLS allowed, and the summary
  says "old TLS". Add `"legacyTls": true` to use it from the start.
  401 / 403 count as "up" (the page answers, it just wants a login).
- **SNMPv3** example:
  `{ "type": "snmp", "host": "192.168.3.1", "version": "3", "user": "monitor", "authProtocol": "sha", "authKey": "…", "privProtocol": "aes", "privKey": "…" }`

## 5. Cisco devices from Server Inventory (no list to type)

The Cisco switches, routers, Nexus and wireless controller (WLC) are already in **Server Inventory**. Instead of
adding them to `checks` one by one, tick them on the website and give the collector their SNMP settings once.

**a) On each Cisco device, turn on read-only SNMP** (config mode, then `write memory`). Allow only the collector PC:

```
! SNMPv2c (simplest)
ip access-list standard SNMP-MONITOR
 permit host 192.168.3.50          ! the collector PC
snmp-server community hayatMon2026 RO SNMP-MONITOR

! or SNMPv3 (recommended: user + SHA / AES passwords)
snmp-server view MONITOR iso included
snmp-server group MONITOR v3 priv read MONITOR access SNMP-MONITOR
snmp-server user monitor MONITOR v3 auth sha <auth-password> priv aes 128 <priv-password>
```

Nexus (NX-OS): `snmp-server user monitor network-operator auth sha <auth-password> priv aes-128 <priv-password>`.
WLC 5520 (AireOS): **Management → SNMP → Communities** (read-only) or **SNMP V3 Users**.

**b) On the website:** Monitoring → Collectors → **🖧 Devices** next to the collector. The list shows the network
devices and Cisco devices of the collector's country. Tick the ones to monitor, then **Save**. A device needs an IP
address, either on its Server Inventory record or as the management IP of its Network map device. The **Profile** column
is only needed when some devices use different SNMP settings (see c).

**c) In `config.json`, add `inventory`** with the SNMP settings. The collector asks the website for the ticked
devices every 10 minutes, so **no restart is needed** when you tick or untick devices:

```json
"inventory": {
  "snmp": { "version": "3", "user": "monitor", "authProtocol": "sha", "authKey": "…", "privProtocol": "aes", "privKey": "…" },
  "profiles": {
    "old-switches": { "version": "2c", "community": "hayatMon2026" },
    "wlc":          { "version": "2c", "community": "hayatMon2026", "minAps": 30 }
  }
}
```

`snmp` is used by every device whose Profile is blank. Type a profile name (e.g. `wlc`) in the website's Profile column
to use those settings instead. Limits can go in a profile too: `cpuWarn` (default 80 %), `memWarn` (90 %), `poeWarn`
(90 % of the PoE budget), `errorWarn` (100 interface errors a minute), `minAps` (a WLC with fewer joined APs → amber).

**What a Cisco tile shows** (each part only if the model answers it):

| Reading | Cisco MIB | Amber when |
|---|---|---|
| CPU % (5 min) | CISCO-PROCESS-MIB (NX-OS: CISCO-SYSTEM-EXT-MIB) | ≥ `cpuWarn` |
| Memory % | CISCO-MEMORY-POOL / ENHANCED-MEMPOOL (IOS-XE) / SYSTEM-EXT (NX-OS) | ≥ `memWarn` |
| Temperature, fans, power supplies | CISCO-ENVMON-MIB | any one not "normal" |
| PoE used / budget (W) per switch | POWER-ETHERNET-MIB | ≥ `poeWarn` |
| Ports up / total, described ports with traffic | IF-MIB | errors ≥ `errorWarn` |
| Model, serial, IOS version (each stack member) | ENTITY-MIB | the serial differs from Server Inventory (a note) |
| Access points joined (WLC) | AIRESPACE-WIRELESS-MIB | fewer than `minAps` |

For a switch, only ports with a **description** (`description Uplink to Nexus` on the interface) are listed. The rest
are counted ("ports up 40/52"), so describe the uplinks, servers and APs you care about. A tile links to the Server
Inventory record. The list the collector got last is saved in `targets-cache.json`, so a restart while the internet is
down still checks the same devices.

## 6. Internet lines from the Network map (ping)

The factory's ISP lines (leased line / FTTH routers) are already on the **Network map** with the role *ISP / external*
and their IP addresses (IP address, Gateway, Device IP). To watch them:

1. Monitoring → Collectors → **🌐 Internet lines** next to the collector inside that site.
2. Tick each line and pick the **IP to ping**. The **ISP gateway** of the line is suggested (✓): it sits on the ISP's side,
   so it only answers while the line itself works. The router's own LAN address only shows the box has power. If the map
   has no good IP, choose *Other IP…* and type one.
3. **Save.** The collector picks the list up within 10 minutes. Nothing to change in `config.json`.

Every minute each line gets **5 pings**:

| Result | Status |
|---|---|
| 5/5 replies, average ≤ 150 ms | 🟢 Up |
| Some lost (packet loss) or average > 150 ms | 🟠 Warning |
| No reply at all | 🔴 Down: IT gets an alert, and another one when the line is back |

Limits can be changed in `config.json`: `"inventory": { "linePings": 5, "lineSlowMs": 150 }`.

**A line that is not on the Network map** (e.g. the HCM office lease line) can be added in `config.json`. A check named
`Internet line · <name> (<site>)` is shown in the website's 🌐 Internet lines box of that site:

```json
{ "name": "Internet line · HCM LEASE LINE (HCM office)", "type": "ping", "host": "<ISP gateway of that line>", "count": 5, "slowMs": 150 }
```

Don't ping the line's own public IP from a collector at the same office: your own router answers it from inside, so it
can stay up while the line is down. Ping the ISP gateway of the line, or ping the public IP from a collector at another site.

If all lines of the site go down at once, the collector can't report either. The page then shows the collector as
**offline** and IT gets the "stopped reporting" alert, which means the whole site lost its internet.

## 7. What you see on the website

- **System Health** page: a tile per system (🟢 up, 🟠 warn, 🔴 down, ⚪ no data), grouped by
  collector / site, refreshing every 30 seconds. Router tiles list each interface with live ↓/↑ Mbps and up time.
- If a collector stops reporting for 3 minutes, its checks show **no data**, and the collector is marked offline.
- When something goes **DOWN** or comes **back up**, IT gets an entry in 🔔 Alerts.
- Only status changes are kept in history, not every minute's readings.

Keep `config.json` private: it holds the collector key and the SNMP community. It is excluded from Git.
