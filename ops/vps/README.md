# VPS operations

## Layout

The VPS is independent of the home Ubuntu server. It runs Ubuntu 26.04 LTS with Docker Compose. The host firewall permits inbound SSH only. No application or Traefik port is published on the host.

```text
Cloudflare (per-hostname Access policy)
    -> named Tunnel
    -> cloudflared on gateway_ingress
    -> Traefik on gateway_ingress + wickline_edge
    -> Wickline on wickline_edge
    -> wickline-vps_wickline-data
```

`/home/ali/services/gateway` holds the shared Traefik and cloudflared project. `/home/ali/services/wickline` holds the application source and its independent Compose project in `ops/vps/wickline`. The Traefik file provider uses explicit hostname rules and does not mount the Docker socket. cloudflared joins only `gateway_ingress`; Wickline joins only `wickline_edge`. Both images have no published ports. The tunnel must have only explicit hostname routes and a 404 fallback.

Cloudflare Access is **per hostname**. `wickline.aligh.dev` has an Access application restricted to `gholamiali@gmail.com`. Wickline's own login is disabled only in this VPS Compose project. All pages, APIs, and streams therefore depend on the Access policy and the private tunnel route; do not expose the Wickline container through a host port or another tunnel route. A fully public site gets its own tunnel hostname and Traefik route without an Access application. A future SaaS app can likewise omit Access and enforce its own authentication. Never add a domain-wide Access policy or wildcard tunnel route.

## Host setup and checks

The `ali` account has SSH key login and Docker access. SSH password and root login are disabled. UFW permits only inbound TCP 22 on IPv4 and IPv6. A 2 GB swap file supports the 1 GB RAM host. Docker Engine and Compose come from Docker's signed Ubuntu 26.04 repository. `/etc/docker/daemon.json` selects bounded `local` logging and live restore. Unattended security upgrades were already enabled.

```sh
ssh ali@157.180.118.195
sudo ufw status verbose
docker compose version
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
df -h /
free -h
```

Keep `.env` (mode 600), `image.env`, `previous-image.env`, `secrets/`, and `backups/` out of Git. The old owner password hash can be removed from the VPS `.env` after deployment; `WICKLINE_EXTERNAL_AUTH=cloudflare-access` is set in Compose and does not verify Access tokens inside Wickline. `secrets/telegram-token` is a blank protected file until notifications are configured. `gateway/secrets/cloudflare-tunnel-token` belongs to the VPS only and is readable by cloudflared's UID/GID 65532; never paste it into a command line or Git.

## Deploy, back up, and roll back

From `/home/ali/services/wickline/ops/vps/wickline`:

```sh
./backup.sh
./deploy.sh ghcr.io/alighlm/wickline:sha-<40-character-commit>
./rollback.sh
docker compose --env-file .env --env-file image.env ps
```

For now, run `make deploy-vps` from a clean checkout of `main` on your computer. It rsyncs tracked files, verifies a backup, builds `wickline:sha-<commit>` on the VPS, restarts only Wickline, and waits for health. `deploy.sh` remains available for a future GHCR image and follows the same backup and health sequence. `rollback.sh` restores the previous image reference; it does not roll back schema changes. The named volume survives container recreation and reboots. Do not use `docker compose down -v`.

A daily systemd timer runs `backup.sh` at 03:00 UTC. The backup tool snapshots the profile, preferences, and sessions databases together, verifies hashes and SQLite integrity, and retains seven sets. Backups on the same VPS do not cover VPS loss; periodically copy completed sets to encrypted storage elsewhere. Browser-only layouts, saved scripts, paper trading, and pending browser edits are outside the SQLite backup.

To rehearse restoration, keep the live app running and restore a verified set into a fresh temporary directory with a one-off container. Replace `<set>` with a directory name printed by `backup.sh`:

```sh
mkdir -m 700 restore-test
docker compose --env-file .env --env-file image.env run --rm --no-deps \
  -v "$PWD/restore-test:/restore" wickline \
  node scripts/recovery.mjs restore "/backups/<set>" /restore/restored
```

For a real restore, stop Wickline first, keep the original volume, restore into a new private host directory, and mount that directory at `/data` with a Compose override. Start Wickline, authenticate through Cloudflare Access, and verify watchlists, drawings, settings, and alerts. The recovery CLI revokes old Wickline sessions, if any. See `docs/recovery.md` for schema and import caveats.

## GitHub pipeline

`.github/workflows/container.yml` tests and publishes `ghcr.io/alighlm/wickline:sha-<commit>` on pushes to `main`. It deploys after the build only when the repository variable `ENABLE_VPS_DEPLOY` is `true`; leave that variable unset while using `make deploy-vps`. Use a protected GitHub `production` environment and add its secret `VPS_DEPLOY_SSH_KEY` before enabling it. The dedicated key is restricted on the VPS:

1. Generate a separate Ed25519 key pair on your own computer for GitHub deployment. Keep the private key private; paste its entire contents into the GitHub environment secret. Never commit it.
2. Append the public key to `/home/ali/.ssh/authorized_keys` with `command="/usr/local/bin/wickline-deploy-ssh",restrict` before the key. This permits only `deploy sha-<commit>`; no shell or forwarding.
3. Install `ops/vps/wickline/deploy-ssh.sh` as `/usr/local/bin/wickline-deploy-ssh`, root-owned mode 755. The workflow pins the VPS SSH host key in `ops/vps/known_hosts`.
4. Ensure the VPS can pull the GHCR package. If it is private, log in on the VPS with a narrowly scoped read-packages token stored in Docker's private credential file. A public package needs no pull token.
5. Set `ENABLE_VPS_DEPLOY=true` only after manual pull, backup, rollback, and health checks pass. Add required reviewers to the `production` environment if desired.

The restricted key can trigger a deployment but cannot select a branch or arbitrary command. The source revision must be committed before the GitHub image and SHA deployment exist. Current uncommitted source work remains intact locally and is not in GHCR yet.

## Adding an application

Create a new Compose project and named volume, plus a dedicated external `app_edge` network. Attach only Traefik to that app network in the gateway Compose file, and add one explicit Host router in `gateway/dynamic/`. Add a matching explicit tunnel hostname route to `http://traefik:80`. Choose its independent access mode: Cloudflare Access for restricted apps, no Access for public sites, or the app's own login for SaaS. Test unknown Host headers return 404 and that no app/database port is published. Deploying one app must not restart the others.
