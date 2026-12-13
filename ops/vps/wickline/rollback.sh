#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
test -s previous-image.env || { echo 'No previous image recorded' >&2; exit 1; }
cp image.env image.env.failed
cp previous-image.env image.env
chmod 600 image.env
docker compose --env-file .env --env-file image.env up -d --no-deps wickline
docker compose --env-file .env --env-file image.env ps wickline
