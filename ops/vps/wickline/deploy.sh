#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ $# -ne 1 ]] || [[ ! "$1" =~ ^ghcr\.io/[a-zA-Z0-9._/-]+:sha-[0-9a-f]{40}$ ]]; then
  echo "Usage: $0 ghcr.io/OWNER/wickline:sha-COMMIT" >&2
  exit 2
fi
test -s .env || { echo 'Create .env first' >&2; exit 1; }
image=$1
docker pull "$image"

if [[ -n "$(docker compose --env-file .env --env-file image.env ps -q wickline 2>/dev/null || true)" ]]; then
  ./backup.sh
fi

if [[ -f image.env ]]; then cp image.env previous-image.env; fi
printf 'WICKLINE_IMAGE=%s\n' "$image" > image.env
chmod 600 image.env

docker compose --env-file .env --env-file image.env up -d --no-deps wickline
container=$(docker compose --env-file .env --env-file image.env ps -q wickline)
for attempt in {1..30}; do
  state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container")
  if [[ "$state" == healthy ]]; then
    echo "Deployed $image"
    exit 0
  fi
  sleep 2
done

echo 'Wickline failed its health check; inspect logs before rollback.' >&2
exit 1
