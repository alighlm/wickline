# Personal deployment roadmap

Updated 2026-12-09. Implementation here means code exists in the development checkout. It does not mean the change has been deployed or proved safe for irreplaceable personal data. Public deployment remains the last phase.

| Phase | Implemented in development | Gate still open |
|---|---|---|
| 0. Assessment | Deployment checkout, local changes, schemas, data flow, and baseline tests were inspected. | Record the final integrated revision and repeat the baseline on a complete host. |
| 1. Persistence | Versioned SQLite migration, validation, consistent backup and restore, portable export, owner-only Settings merge and confirmed replace, process restart import boundary, cross-process lock, crash recovery, and indefinite edit receipts. | Run the full suite and a clean Compose restore drill with real container startup. Browser-only data needs a separate migration format before changing origins. |
| 2. Synchronization | Profile revisions and unchanged reads, pending and failed queues, status, conflict tests, stale drawing protection, generation fences, cross-tab snapshot checks, and offline reload. | Run real Mac and phone browser tests, including simultaneous tabs and an expired session. Confirm cross-tab behavior on browsers without Web Locks. |
| 3. Alerts | Bounded provider polling, quote freshness checks, provider backoff, symbol deduplication, authenticated status, retry, delivered history, and structured worker events. | Exercise live provider failures and Telegram delivery on a running host. Streaming and a separate process remain optional based on operational evidence. |
| 4. Operations | Private configuration validation, non-root container, health and owner-only readiness, graceful shutdown, resource limits, structured operational events, CI tests, dependency audit and image scan, and a private deployment runbook. | Run CI, image scan, Linux Compose installation, restart, rollback, and restore drills. Pin and verify the base image digest before claiming reproducible images. No image has been published. |
| 5. Public access | Deferred by design. | After Phases 1–4 pass their gates, select host, domain, and identity service, then implement and test secure access and data cutover. |

## Verification evidence

The integrated development checkout passes focused tests for import and crash recovery, profile and preference synchronization, alerts, readiness, configuration, and logging. An isolated SQLite backup and restore drill passed and confirmed that restored owner sessions are removed. Compose configuration and JavaScript syntax checks pass.

The full test suite is not complete in this environment. The npm registry is unavailable, so the isolated checkout cannot install `bcryptjs` and other locked dependencies. Earlier HTTP tests could not bind localhost listeners and an updater test lacked Electron. The Docker daemon socket is inaccessible, so the image build, container startup, and Compose restore drill remain unverified. Treat these as open gates. Do not use this development build as the sole copy of important data.

## Remaining work in order

1. **Close Phase 1.** Run the complete suite and restore a verified backup into a fresh, isolated Compose project. Compare watchlists, all drawings, shared preferences, alert definitions and queue state. Confirm sessions are invalidated. Keep the original volume untouched. Decide and implement a separate browser-local archive for scripts, layouts, paper trading, and failed or pending edits before any origin migration.
2. **Close Phase 2.** Test Mac and phone browsers, two tabs, offline reload, login expiry, simultaneous edits, and replacement while another tab is stale. Web Locks serialize snapshot commits where supported. Verify the fallback on target browsers, then resolve any remaining data-loss case. Keep polling; add SSE notices only if measurement justifies them.
3. **Close Phase 3.** Run alerts against the actual providers and Telegram on a disposable account or rules. Verify provider rate limits, stale prices, restart recovery, failed delivery visibility, and at-least-once duplicate behavior. Retain the in-process worker unless evidence shows a reliability benefit from separation.
4. **Close Phase 4.** Run the GitHub workflow and a Linux host drill covering build, startup, health, backup, restore, update, and rollback. Review scanner findings and dependency audit results. Pin the base image digest, document the chosen release image policy, and preserve desktop and standalone behavior.
5. **Begin Phase 5 only afterward.** Choose a VPS, domain, and identity design. Cloudflare Tunnel and Access are a preference, not a final choice. Validate public origin and identity assertions, block direct-origin bypass, test authentication and CSRF protections, then migrate data with the old worker stopped. Do not publish or deploy before this phase is explicitly started.

## Architectural decisions

SQLite, Node.js, the existing frontend, Docker Compose, and the in-process alert worker remain the selected architecture for this single-owner app. Portable import covers server-owned profile data. Browser-only data has a separate lifecycle and is excluded from this format until its recovery behavior is designed. Edit receipts are retained indefinitely so a delayed retry cannot apply twice. The current before-and-after sync protocol remains until a measured correctness problem justifies explicit operations. Telegram delivery is at least once.

[Current architecture](architecture.md) · [Recovery runbook](recovery.md) · [Private operations](operations.md)
