# Server-side price alerts and Telegram delivery

## Intent

A user sets a crossing alert on a Canadian stock, US stock, or crypto pair from their phone or computer. After both browsers close, the Wickline deployment continues observing prices and sends the user's note to their Telegram chat when the crossing is observed.

## Current behavior

In upstream release 0.1.22, AlertManager in public/js/alerts.js stores rules in browser local storage and subscribes to quotes while the main tab is open. A first price establishes a baseline. A crossing fires once, records the trigger price and time, and disarms the rule until the user rearms it. The browser displays a notification and can play a chime.

## Proposed deployment and configuration

Run one evaluator and one delivery loop in the Wickline Node service under Docker Compose. Mount a persistent SQLite database in the deployment's named volume. The existing local Compose and shared-profile work is a deployment dependency and will need to be integrated when implementing this spec.

Use a 60-second polling interval and a single Telegram destination for this personal deployment. Read the bot token from a server-side secret and the chat ID from deployment configuration. Keep the token out of browser responses, Git, and logs. The user starts a chat with their bot before testing delivery. The service sends outbound HTTPS requests to Telegram's sendMessage endpoint.

## Alert lifecycle

- Use the existing chart controls for create, remove, rearm, and line styling. In server mode both clients read the same rules and trigger state. Import existing browser rules by ID on first use, preserving already-triggered rules. Standalone browser mode retains its current evaluator.
- Fetch one quote per distinct symbol with active rules in each polling cycle. Use the Yahoo ticker including its exchange suffix for equities and the selected exchange and pair for crypto. Preserve the chart's quote currency. Skip stale, missing, or invalid observations and back off when providers rate-limit requests. Avoid overlapping polling cycles.
- Persist the first valid observation after creation or rearming as the rule's baseline. For an upward crossing, the previous price must be below the target and the new price at or above it. Reverse the comparisons for a downward crossing. Either-direction rules accept both. Ignore duplicate and out-of-order observations.
- Record the trigger and enqueue its notification in one SQLite transaction, with a unique event for each firing. Mark the rule inactive. Both UIs display the server's result. Opening more tabs must not generate more firing events.
- Send the instrument, condition, target, observed price and currency, observation time with time zone, and the user's note. Retry temporary failures with backoff, respect Telegram's retry delay, and expose permanent delivery failures. A restart resumes pending deliveries. An ambiguous network timeout after Telegram accepts a message can result in a duplicate on retry.
- Monitoring requires an awake host, a running container, and reachable quote providers. Polling can miss a crossing that reverses within a minute. After a gap, compare the last valid observation with the next fresh one and report the new observation time. The actual crossing time during that gap is unknown.

## Acceptance checks

1. Create a rule from the phone, confirm it appears on the computer, close both tabs, and replay quotes that cross its threshold. Verify one firing and one queued message.
2. Exercise Canadian and US equities and an exchange-qualified crypto pair. Verify the source, threshold comparison, currency, and user note for each.
3. Check first observations, exact equality, both directions, stale quotes, and repeated prices. Rearm a triggered rule and verify it establishes a fresh baseline.
4. Restart the container after recording a trigger but before delivery. Verify the rule remains triggered and its queued message survives. Simulate rate limiting and a permanent Telegram error.
5. Reopen both clients, repeat browser import, and confirm existing rules retain their state without duplication. With the user's authorization, send a clearly labeled test message to their configured chat.

Implementation begins after review of this specification.
