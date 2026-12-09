# Monitoring on the server (with the laptop as a backup)

The System Health collector used to run only on an office laptop, so every check stopped when the laptop was shut
down. It now also runs as a third container on **svrweb02** (in the **factory**, not on the HCM office network
192.168.3.x), next to the app, all day. The laptop keeps running too, as a second opinion and a backup: two cards
on the Monitoring page, **Factory server** (always on) and **HCM office** (the laptop, during office hours).

```
 svrweb02 (Docker project "asset-management")
   asset-management   the app (website)          ◀──┐ http://app:3000/api/health/ingest
   asset-cloudflared  Cloudflare tunnel             │
   asset-collector    collector (every minute) ─────┘
        │ ping  → the 3 factory lease lines + the HCM office lease line (5 pings each, every minute)
        │ (later, optional) SNMP → HCM DrayTek over the internet
```

It's the same program as on the laptop (`collector/collector.js`), built into a small image (`collector/Dockerfile`).
Its settings are in `deploy/collector/config.json` on the server. That file holds the collector key (and later any
SNMP passwords), so it is never committed and never copied into an image.

---

## Steps (about 10 minutes): the 4 lease lines first

The server pings the **3 factory lease lines** and the **HCM office lease line** every minute (5 pings each). The
HCM DrayTek is left alone for now (step 6, later).

### 1. Create a collector for the server (website)

Monitoring → **➕ Add collector** (IT admin):

- Name: `Factory server`
- Site: `Vietnam factory`, which is the Network map site name of the factory lines, so their box sits on this card
- Country: Vietnam

Copy the `hc_…` key. It is shown only once.

### 2. Give it the 3 factory lines (website)

1. Next to **Factory server**, click **🌐 Internet lines**.
2. Tick the 3 lines and choose each line's IP to ping: the same IPs that work today (116.109.42.65, 14.238.101.145,
   115.77.103.17). Then click **Save**.
3. Leave the 3 lines ticked on the **HCM office** collector (the laptop) too. Each card then shows the lines as seen
   from its own place: if the server is off, the laptop still checks them, and the other way round.

### 3. Get the new code (server)

```bash
cd /DATA/asset-management && git pull --ff-only
```

### 4. Create the collector settings (server)

```bash
cd /DATA/asset-management/deploy
cp collector/config.example.json collector/config.json
chmod 600 collector/config.json
nano collector/config.json
```

- `"server"` stays **`http://app:3000`**. The collector talks to the app inside Docker, not through the internet.
- `"key"`: the `hc_…` key from step 1.
- `"checks"` already has the **HCM office lease line** (`171.249.164.37`). The 3 factory lines come from the website
  (step 2), not from this file.
- Optional: add Google as a "does the factory have internet at all" check:
  `{ "name": "Internet (Google DNS)", "type": "ping", "host": "8.8.8.8", "count": 5, "slowMs": 300 }`
  (put a comma between two `{ … }` entries, and none after the last one).

### 5. Turn the collector on (server)

```bash
nano .env
```

Add `collector` to the profiles:

- Own tunnel (Option A): `COMPOSE_PROFILES=tunnel,collector`
- Shared ETL tunnel (Option B, `COMPOSE_PROFILES` was empty): `COMPOSE_PROFILES=collector`

Then build and start everything, and check it:

```bash
./update.sh
docker compose ps                         # asset-collector: Up
docker logs asset-collector --tail 20
```

The log should show `collector 1.2.x — 1 check(s)`, `From the website: 0 device(s), 3 internet line(s)` and then the
4 lines with `5/5 replies`. Within a minute the Monitoring page has a **Factory server** card (collector online) with
two boxes: **🌐 Internet lines · Vietnam factory** (3 lines) and **🌐 Internet lines · HCM office** (1 line).

### 5b. The laptop stays as a backup

Nothing to change on the laptop: it keeps its own key, card and checks (DrayTek, Google, VnExpress, the lines).

- **Two cards, two opinions.** If a line is down on both cards, it's really down. If it's down on only one, the problem
  is at that place (the factory's or the office's own internet), not the line.
- **Alerts come from each card.** When a line goes down while both are running, IT gets two 🔔 alerts, one per card,
  each with its card name.
- **Every evening** the laptop card shows "collector offline" (and an alert that it stopped reporting) when the laptop
  is shut down, and "reporting again" in the morning. That is expected.
- To stop the laptop later: PowerShell **as Administrator**:
  `Stop-ScheduledTask -TaskName 'Hayat System Health Collector'` then
  `Disable-ScheduledTask -TaskName 'Hayat System Health Collector'`.

### 6. Later (optional): the HCM DrayTek, from the factory server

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
