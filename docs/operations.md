# Private deployment operations

This runbook covers the existing local or LAN Docker Compose deployment. It does not authorize or describe a public deployment. Run commands from the checkout containing `compose.yaml` and keep `.env`, `secrets/`, and database volumes outside source control.

## Before an update

1. Confirm the currently running revision and retain its source checkout or image. Record `git rev-parse HEAD` and `docker compose images` in your operator notes. If the checkout has local modifications, retain a copy of those changes too.
2. Run `docker compose ps` and inspect `docker compose logs --tail=100 wickline gateway`. Resolve existing failures before attributing new failures to an update.
3. Create and verify a consistent backup with the commands in [the recovery runbook](recovery.md). Keep the backup and the existing `wickline-data` volume until the updated version and its data have been checked.
4. Check the intended configuration with `docker compose config --quiet`. The `.env` file must contain the owner password hash. Telegram credentials remain in the mounted secret file.

The example Compose file caps the app at 1.5 GiB and two CPUs and the gateway at 256 MiB and one CPU. Set `WICKLINE_MEMORY_LIMIT` and `WICKLINE_CPUS` in `.env` if the host needs different app limits. Check for out-of-memory restarts after changing them.

## Update and verify

Run the automated tests in the target checkout, then build and start the private deployment.

```sh
npm ci
npm test
docker compose build wickline
docker compose up -d
docker compose ps
docker compose logs --tail=100 wickline gateway
```

For a versioned local image, set `WICKLINE_IMAGE_TAG` in `.env` to the source revision before building. Retain the previous tag and image for rollback. The CI build uses the commit SHA as its image tag and scans that built image. It does not publish the image. The base image tag is still floating, so repeat builds are not guaranteed byte-for-byte identical until its digest is pinned and verified.

The `wickline` container must be healthy. Only the gateway should publish a host port. Open the app from the Mac and phone, sign in, and verify the watchlist, several drawings, preferences, active alerts, and Telegram delivery status. Create a disposable drawing on one device and confirm it appears on the other. Check the worker status in Settings after at least one poll interval. A health check confirms the HTTP process is responding, not that market providers or Telegram are healthy.

`/api/health` is the HTTP liveness endpoint used by Docker. `/api/ready` is available only to a signed-in owner and checks the profile database, preferences database and worker. Market provider or Telegram outages appear in the authenticated alert worker status; they do not take the HTTP service out of readiness.

## Roll back

Stop the new deployment before starting an older application build. Set `WICKLINE_IMAGE_TAG` back to the retained local image tag and run `docker compose up -d --no-build` only if its database schema is supported by that revision. A newer migration can make an older build incompatible. When compatibility is uncertain, restore the verified pre-update backup into a new data directory using [the recovery procedure](recovery.md), then start the retained build with that directory. Restoring invalidates owner sessions. Keep the failed update's data for investigation and remember that a restored notification queue may contain messages already delivered after the snapshot.

Do not run two alert workers against the same personal database or Telegram queue. Check both containers and browser data before retiring the previous installation.

## Current operational limits

The container has an HTTP health check, owner-only readiness, structured operational events and a graceful stop period. The backup command is operator initiated. The current workflow tests, builds and scans a Docker image but does not publish or deploy one. The Docker daemon and Linux host drills remain required before calling this deployment production ready.
