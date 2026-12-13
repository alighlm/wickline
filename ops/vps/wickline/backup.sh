#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
set_dir=$(docker compose --env-file .env --env-file image.env exec -T wickline node scripts/recovery.mjs backup)
docker compose --env-file .env --env-file image.env exec -T wickline node scripts/recovery.mjs verify "$set_dir"
echo "Verified backup: $set_dir"
