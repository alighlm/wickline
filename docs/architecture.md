# Personal deployment architecture

The Mac hosts a single-owner Node application. Mac and mobile browsers connect to Caddy over local HTTPS. Docker Compose publishes port 443 and keeps the application port on its private network. Wickline checks the owner session before serving private pages, APIs and live price streams. The home workspace's top-level Compose file builds the deployment checkout. The repository Compose file builds its own directory. [Owner login and device setup](personal-profile.md)

| Storage | Authority and lifecycle |
|---|---|
| Profile SQLite database | Server authority for ordered watchlist entries, per-symbol drawings, alert rules and observations, edit receipts, and the Telegram queue. A crossing and its queue entry commit together. |
| Preferences SQLite database | Server authority for chart appearance, drawing defaults and templates. Individual preference cells, deletion markers, accepted edit IDs, an instance ID and a revision support synchronization. |
| Sessions SQLite database | Owner session digests and the configured credential fingerprint. Each browser session is individually revocable. |
| Browser storage | Per-origin pending edits, local copies of synchronized data, and browser-only settings including layouts, scripts and paper trading. |
| History files | Downloaded bars in compressed monthly files, with disk indexes and eviction. |

The profile client submits before-and-after edits and fetches a snapshot when the server revision changes. Preferences use revision-aware reads. A stale edit cannot recreate a drawing deleted on the server. Pending edits survive browser reloads, and a replaced profile rotates its instance so old pending edits are rejected for review.

The in-process worker polls active symbols about once per minute and sends queued Telegram messages on a separate loop. Delivered rows remain for 30 days. Recovery after an ambiguous delivery can produce a duplicate. [Alert processing](server-price-alerts-telegram.md)

## Decision to retain separate SQLite stores

Three local databases already match the profile, presentation and authentication boundaries of this single-owner installation. Preserving them also preserves existing desktop and standalone behavior. Consolidation would require moving existing records and changing those entry points. The operational cost of separate stores is that a backup must capture a common point across files. The recovery CLI does this through pinned read transactions and the SQLite online backup API. Browser state and the market-history cache have separate lifecycles. [Backup and restore](recovery.md)

## Database versions and shutdown

Each personal SQLite database records its schema version in `PRAGMA user_version`. Version one initializes an empty store, adopts the known unversioned layout, or adds the two alert tables to an early profile. Startup checks table definitions inside a write transaction. Schema creation and the version change commit together. Each database upgrades independently, so restarting after an interrupted multi-store startup can resume from a mix of versions.

On-disk application connections use WAL, FULL synchronous durability, foreign-key enforcement and a three-second busy timeout. An unresolved writer lock produces a startup error. The operator recovery tool validates snapshot schemas read-only. [Recovery and version compatibility](recovery.md)

On SIGTERM or SIGINT, the standalone Node process stops accepting connections and scheduling alert cycles. An in-flight delivery records its outcome before the worker exits. The HTTP server closes live streams, gives active connections five seconds to finish, and waits for dispatched handlers before releasing their stores. Compose gives the service one minute for graceful shutdown. A forced termination during Telegram delivery still has at-least-once semantics.

## Portable export

Settings offers a version-two JSON export and validated merge or replace import of server-owned personal data. Version-one exports with a single watchlist still import into the default named list. The export contains named watchlists, drawing collections, visible preference cells, alert rules and any trigger details retained in those rules. The browser checks its pending edit keys before downloading. Applying an import queues a private request, then restarts the process so the profile and preferences stores can change before any web or worker writes resume. A recovery marker and SQLite snapshots protect the two-database update. Replace rotates both synchronization instances.

The portable format excludes the notification queue, authentication records, credentials, provider settings and browser-only layouts, scripts and paper trading. Those browser-only items have a different lifecycle and are not synchronized by the server, so including them in a server profile import would give a false impression that they were restored on every device. Preserve them separately in each old browser before changing origins. A future browser-local archive can address that migration after its data types and restore behavior are defined. The full database backup remains the recovery format for pending notifications and accepted edit receipts.

Accepted profile and preference edit IDs are retained indefinitely. This prevents a delayed retry from applying twice, including after an offline browser returns months later. The storage cost grows with accepted edits. Pruning requires a client age policy and a generation fence so an old operation cannot become new again.

## Current synchronization and alerts

The shared profile now has an instance ID and revision. Unchanged reads return no snapshot. Edit receipts prevent duplicate operation IDs, while a stale drawing update cannot recreate an item deleted on the server. Browser pending edits survive reloads and permanent rejections are kept for review. A replace rotates profile and preference instances so pre-replace pending edits are rejected.

The alert worker polls provider groups with bounded concurrency. Its authenticated Settings panel displays poll and queue status and lets the owner retry failed Telegram deliveries. Delivered queue rows are retained for 30 days and pruned by the worker. A send that succeeds before acknowledgement can still be retried after a crash.

### Alert worker observations

The worker deduplicates active rules by full provider-qualified symbol. It polls each provider's symbols sequentially and runs at most three provider groups at once by default. A rate limit pauses that provider for at least 60 seconds or the provider's longer retry delay. HTTP server failures and network errors back off from five seconds up to five minutes. A successful quote clears that provider's failure and cooldown. A failed provider does not stop other provider groups.

The worker reports the last attempted poll separately from the last fully successful poll. An idle worker has zero active alerts. A provider failure includes its last status and time. The most recent valid quote and successful Telegram delivery have separate timestamps. Queue status distinguishes pending, permanently failed, and delivered messages. Delivered history is kept in the existing queue table and pruned after 30 days, while failed messages remain available for owner review and retry. These fields reflect the current process and reset on restart, except queue counts and history which come from SQLite. Polling can miss a crossing that reverses between observations. The existing browser-facing Yahoo stream is not used for server alert evaluation because it does not cover the other market providers or provide a persisted subscription lifecycle. A separate worker process would require ownership and claiming rules for the same SQLite queue and has not been justified for this one-owner installation.
