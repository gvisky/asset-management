# Monitoring on the server (instead of a laptop)

The System Health collector used to run on an office laptop, so every check stopped when the laptop was shut down.
It now runs as a third container on **svrweb02**, next to the app, all day:

```
 svrweb02 (Docker project "asset-management")
   asset-management   the app (website)          ◀──┐ http://app:3000/api/health/ingest
   asset-cloudflared  Cloudflare tunnel             │
   asset-collector    collector (every minute) ─────┘
        │ ping  → the 3 factory lease lines + the HCM office lease line (public IPs)
        │ SNMP  → DrayTek 192.168.3.1 (the server's IP must be its SNMP "Manager Host")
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
- The checks are the laptop's: DrayTek, router web page, Google, VnExpress and the HCM lease line
  `171.249.164.37`. The 3 factory lines come from the website (🌐 Internet lines), not from this file.

Copying the laptop's whole `config.json` also works. Then change only `"server"` to `http://app:3000`.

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

### 6. Connect the DrayTek (in the office)

The DrayTek only answers SNMP to the IP set as **Manager Host**. That was the laptop (`192.168.3.52`), so the
DrayTek tile shows *"Answers ping but not SNMP"* until it's changed.

1. Find the server's LAN IP: `hostname -I` (e.g. `192.168.3.20`).
2. Check that the server reaches the router:

   ```bash
   docker exec asset-collector ping -c 3 192.168.3.1
   ```

   If there's no reply, the server is on another network (factory, data center …). The router must then be reachable
   through the site-to-site VPN or routing first. Use the server's address *as the DrayTek sees it* as Manager Host.
3. DrayTek → **System Maintenance → SNMP → Manager Host IP (IPv4) 1** → the server's IP, mask
   `255.255.255.255 / 32` → **OK**. Keep `192.168.3.52` in line 2 only if the laptop should still be able to test.
4. Within a minute the DrayTek tile turns 🟢 with WAN 1 / WAN 2 / LAN.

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

If the whole server or its internet is down, the collector can't report either. The Monitoring page then shows
"collector offline" and IT gets the "stopped reporting" alert.
