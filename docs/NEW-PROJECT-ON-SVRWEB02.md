# Add a new live project to svrweb02

A step-by-step template for putting **another web project** on the same Ubuntu server that runs **Hayat IT Hub**
(asset-management) and the ETL stack, in the same proven way:

**Docker Compose · own folder on /DATA · own port on 127.0.0.1 only · Cloudflare Tunnel · nightly backups.**

Nothing in this guide touches the running projects. Replace these placeholders everywhere:

| Placeholder | Meaning | Example |
|---|---|---|
| `<project>` | short name, lower case, dashes (folder, Docker project, containers) | `hr-portal` |
| `<repo>` | GitHub repository | `gvisky/hr-portal` |
| `<port>` | free port on the server, for local tests only | `3020` |
| `<sub>` | sub-domain for the public address | `hr` → `hr.hayat.io.vn` |
| `<app-port>` | port the program listens on **inside** its container | `3000` |

---

## 0. The rules that keep projects apart

| Rule | Why |
|---|---|
| Everything under **`/DATA/<project>`** (code, `deploy/data`, `deploy/backups`) | one folder per project, on the data drive; easy to back up / move / delete |
| `name: <project>` at the top of its `docker-compose.yml` | own Docker project and network — `docker compose` commands never touch other stacks |
| `container_name: <project>` (and `<project>-…` for helpers) | clear names in `docker ps`, no clashes |
| Ports only as **`127.0.0.1:<port>:<app-port>`** | nothing is opened to the network; people come in through the Cloudflare Tunnel |
| Secrets only in **`deploy/.env`** (`chmod 600`, in `.gitignore`) | never in GitHub, never in the image |
| Log rotation + `restart: unless-stopped` + a `healthcheck` | the disk does not fill up; the app comes back after a reboot; `docker ps` shows *healthy* |
| Its own **nightly backup** and a monthly **check** | a backup you never checked is not a backup |

### Ports and names already used on svrweb02 (keep this list up to date)

| Project | Folder | Local port | Public address | Tunnel |
|---|---|---|---|---|
| Hayat IT Hub (asset-management) | `/DATA/asset-management` | `3010` | asset.hayat.io.vn | own (`asset-cloudflared`) or ETL's |
| ETL stack | (its own folder) | (see its guide) | — | its own `cloudflared` |
| **`<project>`** | `/DATA/<project>` | `<port>` | `<sub>.hayat.io.vn` | see step 5 |

Before choosing `<port>`, check it is free: `ss -ltnp | grep -E ':<port>\b' || echo free`.

---

## 1. Prepare the project (in its GitHub repo)

The repo needs these files. They are the same pattern as asset-management (copy them from
`gvisky/asset-management` → `Dockerfile`, `.dockerignore`, `deploy/` and adapt). Minimal versions:

### `Dockerfile` (Node example)
```dockerfile
FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production PORT=3000
ARG APP_COMMIT=local
ENV APP_COMMIT=${APP_COMMIT}
RUN mkdir -p /data && chown node:node /data
USER node                      # do not run as root
EXPOSE 3000
CMD ["node", "server.js"]
```
*(Python: `FROM python:3.12-slim`, `pip install --no-cache-dir -r requirements.txt`, a user made with
`useradd -u 1000 app` + `USER app`, `CMD ["gunicorn", "-b", "0.0.0.0:3000", "app:app"]`. The slim image has no
`wget` — in the healthcheck use `["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3000/api/version')"]`.
The rest of this guide is the same.)*

### `.dockerignore`
```
node_modules
.git
*.md
deploy/.env
deploy/data
deploy/backups
```

### A version / health address in the app
`GET /api/version` → `{"commit":"<APP_COMMIT>","started":"…"}` (no login, no secrets). `update.sh`, the Docker
healthcheck and the monitoring use it.

### `deploy/docker-compose.yml`
```yaml
name: <project>

services:
  app:
    build:
      context: ..
      args:
        APP_COMMIT: ${APP_COMMIT:-local}
    image: <project>:latest
    container_name: <project>
    restart: unless-stopped
    env_file: .env
    environment:
      PORT: "<app-port>"
      DB_PATH: /data/app.db              # if it uses SQLite
    volumes:
      - ${DATA_DIR:-./data}:/data         # the project's data
      - ./backups:/app/backups            # nightly backups
    ports:
      - "127.0.0.1:${LOCAL_PORT:-<port>}:<app-port>"   # server only — never 0.0.0.0
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:<app-port>/api/version"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 40s
    deploy:
      resources:
        limits: { memory: 768m }          # a runaway project cannot starve the others
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "5" }

  # Option A — its own Cloudflare Tunnel (COMPOSE_PROFILES=tunnel in .env)
  cloudflared:
    image: cloudflare/cloudflared:latest
    container_name: <project>-cloudflared
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: ${TUNNEL_TOKEN:-}
    depends_on: [app]
    profiles: ["tunnel"]
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }
```

### `deploy/docker-compose.shared-tunnel.yml` (Option B — reuse an existing tunnel)
```yaml
services:
  app:
    networks: [default, shared]
networks:
  shared:
    external: true
    name: ${SHARED_TUNNEL_NETWORK:?set SHARED_TUNNEL_NETWORK in .env}
```

### `deploy/.env.example` (no real values — the real `.env` stays on the server)
```bash
# <project> — server settings. cp .env.example .env && chmod 600 .env && nano .env. Never commit .env.
NODE_ENV=production
ADMIN_PASS=                     # first admin password (if the app has logins)
# … the project's own settings / API keys …

# Cloudflare Tunnel — Option A: own tunnel
TUNNEL_TOKEN=
COMPOSE_PROFILES=tunnel
# Option B: reuse another stack's tunnel (empty COMPOSE_PROFILES, set both lines)
#COMPOSE_FILE=docker-compose.yml:docker-compose.shared-tunnel.yml
#SHARED_TUNNEL_NETWORK=asset-management_default

LOCAL_PORT=<port>
#DATA_DIR=./data
BACKUP_KEEP_DAYS=30
#BACKUP_RCLONE_REMOTE=onedrive:server-backups/<project>
```

### `deploy/update.sh` (first start and every update)
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "Missing deploy/.env — cp .env.example .env && nano .env"; exit 1; }
if [ "${1:-}" != "--no-pull" ]; then git -C .. pull --ff-only; fi
export APP_COMMIT="$(git -C .. rev-parse --short HEAD)"
mkdir -p backups data
docker compose build
docker compose up -d --remove-orphans
PORT="$(grep -E '^LOCAL_PORT=' .env | cut -d= -f2)"; PORT="${PORT:-<port>}"
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/version" >/dev/null 2>&1; then
    echo "✓ Running: $(curl -fsS "http://127.0.0.1:${PORT}/api/version")"; docker compose ps; exit 0; fi
  sleep 2
done
echo "✗ No answer on 127.0.0.1:${PORT}"; docker compose logs --tail=60 app; exit 1
```

### `deploy/backup.sh` (nightly)
SQLite: copy asset-management's `deploy/backup.sh` + `scripts/db-snapshot.js` (a consistent copy of the open
database, gzipped, kept `BACKUP_KEEP_DAYS` days, optional rclone off-site copy) and `deploy/restore.sh` +
`scripts/db-check.js` (`--check` = read-only monthly check, restore keeps the old file aside).
Other databases — the same idea, one dated file per night:
```bash
# PostgreSQL in the same compose project (service "db"):
docker compose exec -T db pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "backups/<project>-$(date +%F_%H%M).sql.gz"
find backups -name '<project>-*.gz' -mtime +"${BACKUP_KEEP_DAYS:-30}" -delete
```
Files uploaded by users (if not in the database): `tar czf backups/files-$(date +%F).tgz -C data uploads`.

Commit all of this to the repo (`deploy/.env` is **not** committed — add `deploy/.env`, `deploy/data/`,
`deploy/backups/` to `.gitignore`).

---

## 2. Check the server (2 min)

```bash
ssh <you>@svrweb02
docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}'   # what runs now — do not touch these
ss -ltnp | grep -E ':<port>\b' || echo "port <port> is free"
df -h / /DATA            # / needs ~0.5–1 GB per image; /DATA holds code, data, backups
free -h                  # memory left for one more app
```

## 3. Get the code (3 min) — a read-only deploy key per project

```bash
ssh-keygen -t ed25519 -f ~/.ssh/<project>_deploy -N "" -C "<project> server"
cat ~/.ssh/<project>_deploy.pub
```
GitHub → **`<repo>` → Settings → Deploy keys → Add deploy key** → paste, **leave "Allow write access" unticked**.
```bash
cat >> ~/.ssh/config <<'EOF'
Host github-<project>
  HostName github.com
  User git
  IdentityFile ~/.ssh/<project>_deploy
EOF
git clone github-<project>:<repo>.git /DATA/<project>
cd /DATA/<project>/deploy
chmod +x update.sh backup.sh restore.sh 2>/dev/null || true
```
*(One key per repository: GitHub does not allow the same deploy key on two repos, and a leaked key then only
exposes one project.)*

## 4. Settings and a private test (10 min)

```bash
cp .env.example .env && chmod 600 .env && nano .env     # fill in; COMPOSE_PROFILES= (empty) for now
mkdir -p data backups && sudo chown -R 1000:1000 data backups   # the app runs as user "node" (uid 1000), not root
./update.sh --no-pull                                    # build + start → "✓ Running: {"commit":…}"
```
Test from your PC without opening anything:
```bash
ssh -L <port>:127.0.0.1:<port> <you>@svrweb02
```
→ open **http://localhost:<port>** on your PC. Log in, try the main pages.
```bash
docker compose ps              # must say (healthy)
docker compose logs -f app     # live log (Ctrl+C to leave)
```

## 5. Publish it: `<sub>.hayat.io.vn` (Cloudflare Tunnel)

Pick **one**:

**Option A — its own tunnel** (independent; recommended for a separate business app)
1. Cloudflare **Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared**, name `<project>`.
2. "Install connector" → **Docker** → copy only the token (`eyJ…`) → `.env`: `TUNNEL_TOKEN=eyJ…`, `COMPOSE_PROFILES=tunnel`.
3. `./update.sh --no-pull` → the tunnel shows **HEALTHY** in Cloudflare.
4. Tunnel → **Public Hostname → Add**: subdomain `<sub>`, domain `hayat.io.vn`, type **HTTP**, URL **`app:<app-port>`**.

**Option B — reuse an existing tunnel** (asset-management's or the ETL one; one less container)
1. `docker network ls` → the network of the stack whose `cloudflared` you reuse
   (asset-management: `asset-management_default`; ETL: e.g. `smartetl_default`).
2. `.env`: `COMPOSE_FILE=docker-compose.yml:docker-compose.shared-tunnel.yml`, `SHARED_TUNNEL_NETWORK=<that network>`,
   `COMPOSE_PROFILES=` (empty).
3. `./update.sh --no-pull`
4. In **that** tunnel → **Public Hostname → Add**: `<sub>` . `hayat.io.vn`, type **HTTP**, URL **`<project>:<app-port>`**
   (the container name).

Check **https://<sub>.hayat.io.vn/api/version** shows the commit.

**Who may open it** — if the app has no login of its own (or only for staff): Cloudflare **Zero Trust → Access →
Applications → Add (self-hosted)** → `<sub>.hayat.io.vn`, policy *Allow* → emails ending in `@hayat.com.tr`
(Microsoft / one-time PIN). Add **Bypass** rules only for paths that must work without it (webhooks, public
links, health check from a collector).

**Rollback**: delete the public hostname (the address stops), nothing else changes. `docker compose down`
stops the project; `/DATA/<project>` keeps code and data.

## 6. Nightly backup + monthly check

```bash
crontab -e
# add (choose another minute than the other projects, e.g. asset-management uses 02:15):
35 2 * * * /DATA/<project>/deploy/backup.sh >> /DATA/<project>/deploy/backups/backup.log 2>&1
```
- Next morning: `ls -lh /DATA/<project>/deploy/backups/` — a new file?
- **Off the server**: set `BACKUP_RCLONE_REMOTE` (OneDrive / company storage) or copy `deploy/backups/` somewhere
  else every week. Without this, losing the server's disk loses the data.
- **Once a month**: open the newest backup and check it (`./restore.sh --check` for the SQLite pattern; for
  PostgreSQL restore it into a throw-away container and count a few tables).
- Keep a copy of `deploy/.env` in the company password manager.

## 7. Watch it from Hayat IT Hub (optional, 2 min)

- **Monitoring → Collectors → web checks**: add `https://<sub>.hayat.io.vn/api/version` — the server's collector
  checks it every minute and System Health / the Inbox shows when it is down.
- **Server Inventory**: note on the svrweb02 record (Remark / Network IPs & services) that `<project>` runs there,
  with its port and address — so everyone knows what lives on the server.

## 8. Updating later

```bash
cd /DATA/<project>/deploy && ./update.sh          # pull → rebuild → restart (a few seconds)
```
Go back to an older version: `git -C .. log --oneline -5` → `git -C .. checkout <commit> && ./update.sh --no-pull`
(later `git -C .. checkout main` to follow GitHub again).

Tidy Docker now and then (only removes unused images / build cache — not volumes or data):
```bash
docker image prune -f && docker builder prune -f
```

## 9. Security checklist (tick all before telling people the address)

- [ ] `docker ps` shows the new ports only as `127.0.0.1:<port>->…` (never `0.0.0.0`)
- [ ] `deploy/.env` is `chmod 600` and not in GitHub (`git -C /DATA/<project> status` shows nothing to commit)
- [ ] The container does not run as root (`USER` in the Dockerfile)
- [ ] The app has its own login, **or** Cloudflare Access is in front of it
- [ ] No default passwords left (change `ADMIN_PASS`'s first-login password at once)
- [ ] The deploy key is read-only and used only by this repo
- [ ] Memory limit and log rotation are in the compose file
- [ ] Nightly backup ran at least once, and one backup was checked
- [ ] The **ports and names** table in section 0 is updated

---

## 10. Quick checklist (the whole thing)

1. Repo has `Dockerfile`, `.dockerignore`, `deploy/` (compose, `.env.example`, `update.sh`, `backup.sh`), `/api/version`.
2. Server: free `<port>`, disk OK → deploy key → `git clone` to `/DATA/<project>`.
3. `deploy/.env` (600) → `./update.sh --no-pull` → test through an SSH tunnel.
4. Cloudflare: own tunnel (A) or shared (B) → public hostname `<sub>.hayat.io.vn` → (Access if needed).
5. Cron backup + off-site copy + monthly check.
6. Web check in Hayat IT Hub; note it on svrweb02 in Server Inventory.
7. Security checklist ✓ → share the address.

## 11. Ask Claude Code to prepare the repo

Paste this into a Claude Code session opened on the new project's repo:

> Prepare this repo to run on our Ubuntu server **svrweb02** next to other projects, following
> `docs/NEW-PROJECT-ON-SVRWEB02.md` from `gvisky/asset-management` (same pattern as that project's `deploy/` folder).
> Project name `<project>`, local port `<port>`, app port `<app-port>`, public address `<sub>.hayat.io.vn`.
> Add: a production `Dockerfile` (non-root), `.dockerignore`, `GET /api/version` (commit + start time, no login),
> `deploy/docker-compose.yml` (name `<project>`, 127.0.0.1 port only, healthcheck, memory limit, log rotation,
> optional `cloudflared` profile), `deploy/docker-compose.shared-tunnel.yml`, `deploy/.env.example` (no real values),
> `deploy/update.sh`, `deploy/backup.sh` (+ `restore.sh --check` if it uses SQLite), and the `.gitignore` lines for
> `deploy/.env`, `deploy/data/`, `deploy/backups/`. Build the image and start it locally to prove it works, then
> open a pull request.
