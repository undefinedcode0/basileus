#!/usr/bin/env bash
# encrypts the newest daily backup and uploads it. settings: offsite-backup.env.example
set -euo pipefail
: "${AGE_RECIPIENT:?}" "${REMOTE:?}"
dir=${BACKUP_DIR:-./backups}
keep=${KEEP:-4}

latest=$(find "$dir" -maxdepth 1 -name 'data-????-??-??.sqlite' -mtime -2 | sort | tail -n1)
[[ -n $latest ]] || { echo "no backup from the last 2 days in $dir" >&2; exit 1; }

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
gzip -c "$latest" | age -r "$AGE_RECIPIENT" > "$tmp"
name=$(basename "$latest").gz.age
rclone copyto "$tmp" "$REMOTE/$name"

# only runs after a good upload, so a broken week never eats older copies
rclone lsf "$REMOTE" --include 'data-*.sqlite.gz.age' | sort | head -n "-$keep" | while read -r old; do
  rclone deletefile "$REMOTE/$old"
done

echo "uploaded $name"
[[ -z ${PING_URL:-} ]] || curl -fsS -m 10 -o /dev/null "$PING_URL"
