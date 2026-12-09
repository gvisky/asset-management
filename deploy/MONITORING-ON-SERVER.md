# Monitoring on the server (instead of a laptop)

The System Health collector used to run on an office laptop, so every check stopped when the laptop was shut down.
It now runs as a third container on **svrweb02** (in the **factory**, not on the HCM office network 192.168.3.x),
next to the app, all day:

```
 svrweb02 (Docker project "asset-management")
   asset-management   the app (website)          ◀──┐ http://app:3000/api/health/ingest
   asset-cloudflared  Cloudflare tunnel             │
   asset-collector    collector (every minute) ─────┘
        │ ping  → the 3 factory lease lines + the HCM office lease line (public IPs)
        │ SNMP  → HCM DrayTek: over the site-to-site VPN (192.168.3.1), or over the internet (its public IP)
        │ HTTPS → router web page, VnExpress
```

It's the same program as on the laptop (`collector/collector.js`), built into a small image (`collector/Dockerfile`).
Its settings are in `deploy/collector/config.json` on the server. That file holds the collector key and the SNMP
passwords, so it is never committed and never copied into an image.

---

## Steps (about 10 minutes, on the server)

### 1. Stop the laptop collector first

The server reuses the laptop's **collector key**, so the Monitoring page keeps the same "HCM office" card, its
3 factory lines and its history. Two programs must not report with the same key at once.

On the laptop, in PowerShell **as Administrator**:

```powershell
Stop-ScheduledTask -TaskName 'Hayat System Health Collector'
Disable-ScheduledTask -TaskName 'Hayat System Health Collector'
```

Keep `C:\HayatCollector\config.json`: you need its contents in step 3.

### 2. Get the new code

```bash
cd /DATA/asset-management && git pull --ff-only
```

### 3. Create the collector settings

```bash
cd /DATA/asset-management/deploy
cp collector/config.example.json collector/config.json
chmod 600 collector/config.json
nano collector/config.json
```

- `"server"` stays **`http://app:3000`**. The collector talks to the app inside Docker, not through the internet.
- `"key"`: the `hc_…` key from the laptop's `config.json`.
- `authKey` / `privKey`: the DrayTek SNMPv3 passwords (the same as on the laptop).
- The checks are the laptop's: DrayTek, Google, VnExpress and the HCM lease line `171.249.164.37`. The 3 factory
  lines come from the website (🌐 Internet lines), not from this file. There's no VPN to the HCM office, so the
  DrayTek is reached over the internet (step 6 B). Its `"host"` is the HCM office's public IP, and the laptop's
  "Router web page" check (https://192.168.3.1) is left out.

If you copy the laptop's whole `config.json` instead, change `"server"` to `http://app:3000` and the DrayTek
`"host"` to the HCM public IP, and delete the "Router web page" check.

### 4. Turn the collector on

```bash
nano .env
```

Add `collector` to the profiles:

- Own tunnel (Option A): `COMPOSE_PROFILES=tunnel,collector`
- Shared ETL tunnel (Option B, `COMPOSE_PROFILES` was empty): `COMPOSE_PROFILES=collector`

Then build and start everything:

```bash
./update.sh
```

### 5. Check it

```bash
docker compose ps                         # asset-collector: Up
docker logs asset-collector --tail 20
```

The log should show `collector 1.2.x — 5 check(s)` and `From the website: 0 device(s), 3 internet line(s)`, followed by
one line per check. Within a minute the Monitoring page shows **collector online**, and its IP column shows the
Docker address.

### 6. Connect the HCM DrayTek (the server is in the factory)

The DrayTek only answers SNMP to the IP set as **Manager Host**. That was the laptop (`192.168.3.52`), so the
DrayTek tile shows *"Answers ping but not SNMP"* until it's changed. First see whether the factory reaches the
HCM office network:

```bash
docker exec asset-collector ping -c 3 192.168.3.1
```

**A. It answers: there is a site-to-site VPN (best).**

1. The server's factory IP: `hostname -I` (e.g. `10.x.x.x`). Across a VPN the DrayTek normally sees this address.
2. DrayTek → **System Maintenance → SNMP → Manager Host IP (IPv4) 1** → the server's factory IP, mask
   `255.255.255.255 / 32` → **OK**.
3. Nothing to change in `config.json` (`"host": "192.168.3.1"`). Within a minute the tile turns 🟢 with WAN 1 / WAN 2 / LAN.
   If it still says "not SNMP", the VPN may translate the address. Look at the DrayTek's
   **Diagnostics → Syslog** / **Data Flow Monitor** for the source IP the SNMP requests come from, and use that one.

**B. No answer: no VPN. Use SNMP over the internet, locked to the factory.**

1. The factory's public IP(s), as seen from the server: `docker exec asset-collector wget -qO- https://api.ipify.org`
   (run it a few times; with 3 lines there can be up to 3 different addresses).
2. DrayTek → **Objects Setting → IP Object**: add one object per factory public IP.
3. DrayTek → **System Maintenance → Management**:
   - tick **Allow management from the Internet**, tick **only** **SNMP Server** (leave HTTP/HTTPS/Telnet/SSH/FTP/TR069 unticked);
   - **Access List from the Internet**: the factory IP objects. Only those addresses may ask.
4. DrayTek → **System Maintenance → SNMP → Manager Host IP**: the factory public IP(s), mask `/32` each.
   Keep SNMPv1/v2c **off**: only SNMPv3 (SHA + AES, encrypted) answers.
5. In `config.json` set the DrayTek check's `"host"` to the HCM office public IP. Use a **fixed** address: DrayTek →
   **Online Status → Physical Connection** shows each WAN's IP. If the IPs change (PPPoE/FTTH), turn on
   **DrayDDNS** and use its name (e.g. `xxxx.drayddns.com`) as `"host"`. Remove the "Router web page" check:
   management from the internet stays off.
6. If the tile still says "not SNMP": the factory firewall (Palo Alto) must allow **UDP 161** out from the server to
   that IP. With 3 factory lines, the request can leave through any of them, so all 3 factory public IPs need to be in
   the DrayTek's access list and Manager Host lines (it has exactly 3 Manager Host lines).

Only SNMP is opened, and only to the factory's addresses. The web login, SSH and Telnet stay closed to the internet.
That matters because the router still runs 3.9.7, which has the known web-interface vulnerabilities.

---

## What the server checks, and what each result means

| Check | From the factory server | Down means |
|---|---|---|
| 3 factory lease lines (🌐 Internet lines, website) | ping the line's **ISP gateway** | that line's link to the ISP is broken |
| HCM lease line `171.249.164.37` | ping across the internet | the HCM office line (or the office) is off the internet |
| Google / VnExpress | ping / HTTPS | the factory's internet is down (all lines) |
| HCM DrayTek (SNMP) | VPN or internet (step 6) | router off, or its WAN 1 / WAN 2 down |

Pick each factory line's **Gateway** IP in 🌐 Internet lines where the map has one. A line set to its own router's
address (*Management IP*) is answered by the router in the factory, so it can stay 🟢 while the line beyond it is
down.

---

## Everyday

| What | Command (in `/DATA/asset-management/deploy`) |
|---|---|
| See what it's doing | `docker logs asset-collector --tail 30` |
| Change a check | `nano collector/config.json`: picked up within a minute, no restart |
| Restart it | `docker compose restart collector` |
| Update after a code change | `./update.sh` (rebuilds the app and the collector) |
| Stop it (go back to a PC) | remove `collector` from `COMPOSE_PROFILES`, then `docker compose up -d --remove-orphans` |

If `config.json` has a mistake, the collector keeps running with the last good settings and writes the problem in
its log (`Config problem … line X column Y`).

The collector reports to the app **inside the server**, so it keeps working when the factory's internet is down:
the line tiles turn 🔴 and the history is kept. The website itself (Cloudflare) can only be opened from inside the
factory until the internet is back. If the **server** is off, nothing is checked. The page then shows "collector
offline" and IT gets the "stopped reporting" alert once it's back.
