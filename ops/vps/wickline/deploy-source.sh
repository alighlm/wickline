#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ $# -ne 1 || ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: deploy-source.sh <40-character commit>' >&2
  exit 2
fi
test -s .env && test -s image.env

./backup.sh
cp image.env previous-image.env
printf 'WICKLINE_IMAGE=wickline:sha-%s\n' "$1" > image.env
chmod 600 image.env

if ! docker compose --env-file .env --env-file image.env build wickline; then
  cp previous-image.env image.env
  echo 'Image build failed; previous image selection restored' >&2
  exit 1
fi
docker compose --env-file .env --env-file image.env up -d --no-deps wickline
container=$(docker compose --env-file .env --env-file image.env ps -q wickline)
for attempt in {1..30}; do
  state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container")
  if [[ "$state" == healthy ]]; then
    echo "Deployed commit $1"
    exit 0
  fi
  sleep 2
done
echo 'Wickline did not become healthy; inspect logs and run rollback.sh' >&2
exit 1
