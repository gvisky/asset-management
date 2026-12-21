# Disaster Recovery — Hayat IT Hub

Keep this file handy. It explains where everything is and how to get the app back if something breaks.
(Updated Dec 2026 for the server set-up. The old Render / Turso steps are gone.)

## Where everything lives
| Piece | Location | Source of truth? |
|-------|----------|------------------|
| **Code** | GitHub: `github.com/gvisky/asset-management` (branch `main`) | ✅ yes |
| **App** | Ubuntu server **svrweb02** (factory), Docker Compose in `/DATA/asset-management/deploy` | replaceable |
| **Live data** | One SQLite file on svrweb02: `/DATA/asset-management/deploy/data/assets.db` | ✅ yes |
| **Backups** | Nightly full snapshot: `/DATA/asset-management/deploy/backups/assets-<date>.db.gz` (kept 30 days) — plus an off-site copy if `BACKUP_RCLONE_REMOTE` is set | recovery copy |
| **Settings & secrets** | `deploy/.env` and `deploy/collector/config.json` on svrweb02 (never in GitHub) | ✅ keep a copy |
| **Web address** | `asset.hayat.io.vn` → Cloudflare Tunnel → svrweb02 | replaceable |

Everything the app knows (assets, people, users, signed PDFs, videos, budget, network map, audit log) is in the one
database file. The code is on GitHub. So: **keep the backups safe and keep a copy of `deploy/.env`** and nothing is lost.

## Credentials to keep somewhere safe (e.g. the company password manager)
- GitHub login (for the code)
- svrweb02 SSH login (sudo)
- Cloudflare login (the tunnel for `asset.hayat.io.vn`)
- A copy of `deploy/.env` (it has `ADMIN_PASS`, the tunnel token and other settings) and `deploy/collector/config.json`
- The owner login of the app (`viet`) with its two-step login recovery codes

---

## Every month (5 minutes) — check that backups work
On svrweb02:
```bash
cd /DATA/asset-management/deploy
ls -lh backups/ | tail -5          # a new assets-<date>.db.gz every night?
./restore.sh --check               # opens the newest one, checks it is healthy, shows what it holds — changes nothing
```
It must end with **✓ Snapshot is healthy** and the numbers (assets, people, users …) must look right.
If there is no new file, check the cron line (`crontab -l`) and `backups/backup.log`.

Make a backup by hand at any time (e.g. before a big change): `./backup.sh`

---

## Scenario A — The data is wrong or lost (deleted by mistake, broken file)
1. Find the last good snapshot: `ls -lh backups/` (one per night, `assets-YYYY-MM-DD_HHMM.db.gz`).
2. Check it: `./restore.sh --check backups/assets-<date>.db.gz`
3. Restore it: `./restore.sh backups/assets-<date>.db.gz` → type `RESTORE`.
   The app stops, **the current database is kept** in `backups/before-restore/`, the snapshot becomes the database,
   the app starts again. Changes made after that snapshot are lost.
4. Open the app and check. To go back to the database you had before the restore:
   `docker compose stop app && cp backups/before-restore/assets-<stamp>.db data/assets.db && docker compose start app`

*(Only one record deleted? Look in the app's **Recycle bin** first — deleted assets / servers can be restored there
without touching the backup.)*

## Scenario B — The app does not start / the page is down
```bash
cd /DATA/asset-management/deploy
docker compose ps                    # is "asset-management" up and healthy?
docker compose logs --tail=80 app    # the error
./update.sh --no-pull                # rebuild and restart the current code
```
If a new update broke it: go back to the previous version —
`git -C .. log --oneline -5`, then `git -C .. checkout <older-commit> && ./update.sh --no-pull`
(later `git -C .. checkout main` to follow GitHub again). The page loads but `asset.hayat.io.vn` does not → check the
Cloudflare tunnel (`docker compose ps`, Cloudflare dashboard → Zero Trust → Tunnels).

## Scenario C — svrweb02 is lost (disk, hardware) → a new server
1. New Ubuntu server with Docker: follow `deploy/DEPLOY-UBUNTU.md` steps 1–4 (get the code from GitHub).
2. Put back `deploy/.env` and `deploy/collector/config.json` from your safe copy.
3. Put the newest backup in place: copy `assets-<date>.db.gz` (from the off-site copy) into `deploy/backups/`, then
   `gunzip -c deploy/backups/assets-<date>.db.gz > deploy/data/assets.db`
4. `./update.sh` → the app starts with that data. Check with `./restore.sh --check`.
5. Point the Cloudflare tunnel to the new server (DEPLOY-UBUNTU.md step 5) and set up the nightly backup (step 7).

**Without an off-site copy, losing the server's disk loses the data since the last copy you made elsewhere.**
Set `BACKUP_RCLONE_REMOTE` in `deploy/.env` (OneDrive / company storage / B2) so each nightly backup is also copied off
the server — or copy `deploy/backups/` somewhere else at least once a week.

## Scenario D — Someone cannot sign in
- Forgot the password → a global IT admin: **Users & access → Edit → new password**.
- Lost the phone (two-step login) → **Reset 2-step**; they set it up again within 72 hours.
- The owner (`viet`) lost the password or phone → another global IT admin resets it (Edit / Reset 2-step).
  If there is no other global IT admin: restore the newest backup taken while the owner could still sign in
  (Scenario A), or ask the developer to reset it directly in the database file.

---

## Reference docs
- `deploy/DEPLOY-UBUNTU.md` — first-time server set-up, updates, nightly backups
- `PROJECT-STATUS.md` — modules, accounts, architecture
- `docs/MENU-LAYOUTS.md` — the two menu layouts and the brand
