# Back up and restore a personal Wickline deployment

Run Compose commands from the directory containing the Compose file used by your launcher. In the home workspace, this is the parent of `deployment/`. A standalone repository checkout uses the Compose file beside its Dockerfile. These commands require an image built from the revision that includes the recovery CLI.

## Create an online backup

The Compose service mounts `./backups` on the host at `/backups` in the container. Set `WICKLINE_BACKUP_PATH` in the Compose environment to choose a different host directory, preferably on a separate disk. Set `WICKLINE_BACKUP_KEEP` to a positive count (default 7). Pre-create the chosen directory with private permissions and grant the container's `node` user write access. On Linux the image normally uses UID 1000. Check with `docker compose run --rm --no-deps wickline id` if needed. Apply the new mount and variables when updating the service.

With the personal service running, execute:

```sh
set_dir=$(docker compose exec -T wickline node scripts/recovery.mjs backup)
docker compose exec -T wickline node scripts/recovery.mjs verify "$set_dir"
```

A successful backup prints its container directory. Each set holds a manifest and three SQLite snapshots. Wickline verifies file hashes, SQLite integrity, supported schema versions (0 and 1), and expected table definitions before publishing the set and pruning older sets. A concurrent backup can report a lock error. Retry after the first finishes. A sudden process termination can leave a hidden `.partial-*` directory. Completed sets use the `wickline-*` prefix. Remove abandoned staging directories only after confirming no backup is active.

The command reads committed state, including WAL records. It pins overlapping SQLite read transactions and compares each connection's data version across snapshot acquisition. If writes prevent a consistent set, backup fails and can be retried. The session database is copied first, which also limits the read-lock duration on legacy rollback-journal installations. Disk usage can temporarily include one complete additional set and growing source WAL files. [SQLite Online Backup API](https://www.sqlite.org/backup.html)

## Schema compatibility

The recovery tool reads each member’s own schema version. A restore preserves that version and revokes owner sessions. On first startup, the application upgrades recognized version-zero stores to version one. This includes the early profile containing only watchlists, drawings and edit receipts. A newer version or an unrecognized layout stops startup with a diagnostic. Keep the original files and use a compatible application version to inspect them. Changing the version number by hand bypasses compatibility checks and can misidentify the data.

Version one creates missing tables and stamps recognized layouts without rewriting existing user records. Use the verified backup command before an upgrade. A future migration that removes or rewrites existing data requires a verified pre-migration snapshot before it runs. Older recovery CLIs only understand version zero. Use the updated CLI for backups created after migration.

## Recover into a fresh directory

1. Select a verified backup. The example below uses the full container path printed by the backup command. A new shell needs `set_dir` set again. Choose a fresh host directory on the recovery machine, create it with private permissions, and make it writable by the image's `node` user. The example uses `./recovery`.
2. Stop the original app and gateway before switching deployments. Keep the old data volume and backup. For a rehearsal, use an isolated Compose project, disposable data, and no Telegram credentials. Never run a second worker against the same real alerts.
3. Restore using the CLI. The command checks the staged copies, removes all owner sessions, and publishes the restored directory only after verification. The final path must be new. A failed run can leave a hidden staging directory after an abrupt process termination, while the original database and backup remain available.

```sh
docker compose stop gateway wickline
docker compose run --rm --no-deps -v "$PWD/recovery:/recovery" wickline \
  node scripts/recovery.mjs restore "$set_dir" /recovery/restored
```

4. Create `compose.recovery.yaml` beside your Compose file to select the restored data directory. Compose merges volume entries by container mount target, so this replaces the service mount at `/data`. The original named volume remains available for rollback.

```yaml
services:
  wickline:
    volumes:
      - ./recovery/restored:/data
```

5. Start the recovered deployment with the override. Keep using the same file combination on subsequent launches. The ordinary home launcher uses the original Compose file and would select the old volume again.

```sh
docker compose -f compose.yaml -f compose.recovery.yaml config --quiet
docker compose -f compose.yaml -f compose.recovery.yaml up -d
```

6. Sign in from a fresh browser profile. Check watchlist order, a known drawing, an appearance setting, and alert state. Existing cookies must require a new login. A restore rolls data back to the time of the snapshot. Existing browser tabs may hold newer edits and cached settings. Preserve unsynchronized browser data separately before reconnecting those devices. The original sync clients have no general restore-conflict protocol.
7. To roll back the cutover, stop the recovered service and gateway using the same two Compose files, then run `docker compose -f compose.yaml up -d` to select the original volume. Keep the recovery directory to preserve any post-cutover edits. Pending messages in a restored or rolled-back set can include events Telegram already received after the snapshot. Review this possibility before enabling delivery.

## Backup scope

| Included in each set | Kept separately |
|---|---|
| Watchlists, drawings, alert rules and observations, pending and failed Telegram messages, operation receipts | Browser-only layouts, scripts, paper trading, pending browser edits and other local settings |
| Appearance, drawing templates and defaults, revisions and preference receipts | Downloaded market-history cache, optional for offline use |
| Session digests and credential fingerprint, with sessions invalidated on restore | Password hash configuration, Telegram secret, provider credentials and private Caddy certificate authority material |

Keep deployment secrets in your own protected recovery storage. Recover the existing Caddy data volume or establish device trust in the new gateway certificate. Snapshots contain private trading data and session metadata. Protect the host directory and use encrypted storage for future off-site copies. Checksums detect damaged files; the backup destination must also be trusted. This command runs on demand.

## Merge a portable export

The operator command applies a validated merge while the Wickline web service is stopped. Copy the JSON export into a private path readable by the container, then run this command with a temporary mount for that file.

```sh
docker compose stop gateway wickline
docker compose run --rm --no-deps -v "$PWD/profile.json:/import/profile.json:ro" wickline   node scripts/import-profile.mjs /import/profile.json merge
docker compose up -d
```

The command keeps existing IDs and values when a conflict occurs, appends new watchlist entries, creates new drawings and alerts, and prints conflict IDs. Active imported alerts establish a new price baseline. It preserves previously queued Telegram messages. A pending import marker is recovered before the next application startup. Inspect the exported file and back up the current deployment before starting the merge. The operator command supports merge only.

## Import from Settings

Sign in to the owner deployment, open Settings, select an exported JSON file and choose **Merge** or **Replace**. Preview validates the whole file and shows entity counts and conflicts before anything changes. Merge keeps existing records with matching IDs and preference keys. Replace requires typing `REPLACE` and removes the current watchlists, drawings, alert definitions and shared preferences before applying the file. Both modes preserve queued Telegram messages and historical delivery records. Imported active alerts wait for a fresh price observation before they can trigger.

Applying an import queues a private request, restarts the web process, and applies it before the HTTP server or alert worker opens the databases. The restart boundary prevents web and worker writes during the cross-database import. The coordinator takes verified SQLite snapshots of the profile and preferences databases, records a recovery marker, and applies both changes in a single attached-database transaction. If the process stops before acknowledging the commit, startup restores both snapshots and retries the queued request. A successful transaction records an operation receipt so a later restart does not apply it twice. Settings displays the result after restart. If the result is unavailable, reload and inspect the current profile before trying again.

The preview expires after ten minutes or a restart. Changes made after the preview are detected before the import. A stale request fails without applying it. Other browsers can still hold unsynchronized changes, so sync or save those edits before replacing data. Replace rotates the profile and preference instances and requires subsequent browser edits to present the new instance. Old edits cannot recreate replaced data. The current browser clears its cached profile when it sees the new instance; failed edits remain in browser storage for inspection.

The portable export contains watchlists, all stored per-symbol drawings, shared appearance and drawing template preferences, and alert definitions and trigger state. It excludes the Telegram queue and delivery history, authentication sessions, credentials and provider tokens. Browser-only data is outside this format: saved scripts (`wickline.scripts`), language (`wickline.lang`), local chart layout and paper trading settings, symbol display size, pending or failed synchronization edits, and other unsynchronized local settings. Export and import cannot transfer those items to a new domain. Preserve them separately in the old browser before moving to another origin.
