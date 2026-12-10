#!/usr/bin/env bash
set -euo pipefail

requested=${SSH_ORIGINAL_COMMAND:-}
if [[ ! "$requested" =~ ^deploy\ sha-([0-9a-f]{40})$ ]]; then
  echo 'Expected: deploy sha-<40-character commit>' >&2
  exit 2
fi

exec /home/ali/services/wickline/ops/vps/wickline/deploy.sh \
  "ghcr.io/alighlm/wickline:${requested#deploy }"
