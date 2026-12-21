#!/usr/bin/env bash
# Restore the database from a nightly snapshot (made by backup.sh), or only check a snapshot.
#
#   ./restore.sh --check                         check the newest snapshot (nothing is changed) — do this once a month
#   ./restore.sh --check backups/assets-….db.gz  check that one
#   ./restore.sh backups/assets-2026-12-20_0215.db.gz   RESTORE it: the app stops, the current database is kept in
#                                                backups/before-restore/, the snapshot becomes the database, the app starts.
set -euo pipefail
cd "$(dirname "$0")"
CHECK=0; [ "${1:-}" = "--check" ] && { CHECK=1; shift; }
F="${1:-$(ls -1t backups/assets-*.db.gz 2>/dev/null | head -1)}"
[ -n "$F" ] && [ -f "$F" ] || { echo "No snapshot given / found. Newest:"; ls -1t backups/assets-*.db.gz 2>/dev/null | head -5; exit 1; }
DATA="$(grep -E '^DATA_DIR=' .env 2>/dev/null | cut -d= -f2- || true)"; DATA="${DATA:-./data}"

echo "▶ Snapshot: $F ($(du -h "$F" | cut -f1), $(date -r "$F" '+%F %T'))"
gzip -t "$F" || { echo "✗ The file is damaged (gzip)"; exit 1; }
TMP="backups/_restore_check.db"
gunzip -c "$F" > "$TMP"
docker compose exec -T app node scripts/db-check.js "/app/$TMP" || { rm -f "$TMP"; echo "✗ The snapshot is not a healthy database — NOT restored"; exit 1; }
if [ "$CHECK" = 1 ]; then rm -f "$TMP"; echo "✓ Snapshot is healthy (nothing was changed)."; exit 0; fi

echo
echo "This REPLACES the live database with the snapshot above. Changes made after it will be lost"
echo "(the current database is kept in backups/before-restore/ so you can go back)."
read -r -p "Type RESTORE to continue: " OK
[ "$OK" = "RESTORE" ] || { rm -f "$TMP"; echo "Cancelled."; exit 1; }

STAMP="$(date +%F_%H%M%S)"
echo "▶ Stopping the app …"; docker compose stop app
mkdir -p backups/before-restore
for x in assets.db assets.db-wal assets.db-shm; do [ -f "$DATA/$x" ] && cp -p "$DATA/$x" "backups/before-restore/${x/assets/assets-$STAMP}"; done
echo "  current database kept: backups/before-restore/assets-$STAMP.db"
rm -f "$DATA/assets.db-wal" "$DATA/assets.db-shm"
mv "$TMP" "$DATA/assets.db"
echo "▶ Starting the app …"; docker compose start app
PORT="$(grep -E '^LOCAL_PORT=' .env | cut -d= -f2)"; PORT="${PORT:-3010}"
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/version" >/dev/null 2>&1; then echo "✓ Restored and running: $(curl -fsS "http://127.0.0.1:${PORT}/api/version")"; exit 0; fi
  sleep 2
done
echo "✗ The app did not answer — to go back: docker compose stop app; cp backups/before-restore/assets-$STAMP.db $DATA/assets.db; docker compose start app"
exit 1
