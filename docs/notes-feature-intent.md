# Notes feature: intent and agent plan

## Intent

Implement a small, occasional-use Notes feature for Wickline charts. A note belongs to a **symbol and timestamp**; it has plain-text content and no price or timeframe association. Notes should be easy to add from the chart, find later, and revisit without taking permanent chart or navigation space.

The feature should feel native to Wickline: reuse its existing Lightweight Charts primitive/rendering approach, menus, storage/synchronization mechanisms, theme tokens, and responsive UI. Keep the implementation narrow and avoid dependencies or unrelated interface changes.

## User-visible behavior

### Chart markers

- Draw subtle `N` markers just above the time axis using the existing Lightweight Charts primitives API and chart rendering lifecycle.
- Position by timestamp only. Changing timeframe must not change a note's identity or timestamp.
- Group markers that overlap at the current scale; make every note in a group reachable through a compact selection UI.
- Selecting an individual marker opens that note directly.
- Provide a setting to hide/show note markers without deleting or hiding notes from the notes list.
- Persist the marker visibility preference so the user's choice survives reloads and follows the app's existing preference persistence/sync conventions where supported.
- Markers should remain visually compact while offering a sufficiently large hit target, particularly on touch devices.

### Create and manage

- Support creating, editing, and deleting plain-text notes.
- Sort the notes list newest first (timestamp descending; use a stable tie-break for notes sharing a timestamp).
- Add **Add note** to the chart context menu on desktop.
- On mobile, expose **Add note** and **View notes** only through the existing chart overflow menu. Do not add a main navigation tab or dedicated toolbar button.
- New notes default to the current chart timestamp. Historical timestamp selection is optional and should reuse an existing chart interaction pattern with the smallest practical implementation. It must not hijack ordinary scroll, pinch/zoom, or crosshair gestures; do not build a complex selection workflow.
- After saving a note, close the editor/sheet and return to the chart immediately.
- Keep the editor extremely simple: one multiline plain-text field and **Save** and **Cancel** actions. Reuse existing dialog/form components and validation patterns.

### Notes list and mobile sheet

- Make all notes available from an existing sidebar or overflow menu entry. Keep the notes panel closed by default. By default, show notes for the current symbol; provide an optional **All symbols** filter.
- Selecting a note navigates the associated chart to its timestamp; if the note belongs to a symbol other than the active chart, switch to that symbol where existing navigation patterns permit, then navigate. Handle timestamps outside currently loaded history using the existing history-loading/navigation mechanism so the note can still be reached.
- On mobile, prioritize chart space: show the list/editor in a dismissible bottom sheet that overlays the chart and does not resize/reflow it. Reuse existing overlay or sheet patterns.
- Support dismissal by tapping outside or a close button, and use a simple swipe-down interaction only if it fits existing patterns. Avoid custom gesture machinery; keep touch handling scoped to the sheet so chart gestures continue to work when it is closed.
- Tapping a chart marker opens the corresponding note directly, including when the list was closed.

## Existing architecture to inspect and reuse

- `app/public/js/chart-view.js` owns chart creation, lifecycle, and hooks. `ChartView` already attaches primitives to chart series and receives chart events. Integrate marker attachment/update/cleanup here without duplicating chart rendering infrastructure.
- `app/public/js/primitives.js` contains existing Lightweight Charts primitives (`BandFill`, `Countdown`, `TradeLines`). Follow its primitive conventions for coordinate conversion, redraw invalidation, and lifecycle.
- `app/public/js/drawings.js` demonstrates existing canvas overlay drawing and interaction patterns, but prefer the Lightweight Charts primitives API for note markers as requested.
- `app/public/js/app.js` owns app-level chart hooks, header overflow menu, shared chart selection, and global UI. Route note actions through existing hooks/menu patterns rather than coupling the primitive to the app shell.
- `app/public/js/util.js` exposes `store.get`/`store.set` using Wickline's local storage namespace. Use the existing persisted state mechanism, then inspect the app's preference sync path before choosing the key.
- `app/public/js/preference-sync.js` and `app/public/js/shared-preferences.js` show that current cross-device sync is deliberately cell-based for a small set of preference keys. Determine whether notes belong in an existing synchronized store/API or require a minimal extension; do not assume local `store.set` alone synchronizes data.
- `app/public/index.html` and `app/public/css/style.css` are the existing markup/style entry points. Preserve desktop/mobile responsive conventions and use established theme variables.

These are investigation anchors, not a mandate to modify every listed file. Agents should inspect current branches and adjacent patterns before editing. Prioritize mobile usability, minimal implementation complexity, and reuse of existing components. Do not overengineer marker grouping, historical selection, or bottom-sheet gestures. The default chart experience must remain visually and functionally unchanged except for subtle note markers when notes exist; Notes are a secondary feature, not a primary workflow.

## Data and behavior requirements

Use a compact, validated note record such as:

```js
{ id, symbol, time, text, createdAt, updatedAt }
```

- `symbol`: canonical Wickline symbol identifier at creation time.
- `time`: chart-native timestamp representation normalized consistently across intraday and daily/weekly data. Keep timezone semantics explicit and never store a bar index or pixel coordinate.
- `text`: plain text only; escape on render and do not interpret as HTML/Markdown.
- `id`: stable unique identifier suitable for edits and synchronization.
- `createdAt`/`updatedAt`: optional metadata for stable sorting and conflict resolution; do not use them instead of the chart timestamp for marker placement.
- For a new note, initialize `time` from the current chart timestamp. Historical selection is an optional override, not a required step.

Use the application's existing persistence and cross-device synchronization path if it supports user data. If it does not, implement only the smallest compatible extension needed for notes, preserving existing preference compatibility and avoiding whole-document overwrites where concurrent per-note edits could be lost. Do not introduce a new dependency or backend unless the existing app architecture requires a corresponding narrow change.

## Agent implementation plan

1. **Map existing behavior:** inspect the current chart context-menu pathways, current-time source, chart time scale navigation/history-loading APIs, primitive hit-testing support, existing sidebar/overflow and overlay components, mobile breakpoints, and persistence/sync endpoints. Confirm canonical symbol and timestamp formats.
2. **Define a small notes store:** add validated CRUD operations, current-symbol default filtering plus optional all-symbol filtering, newest-first sorting, and synchronization through the existing app path. Keep notes independent of workspace timeframe and chart price data. Persist marker visibility using the existing preference conventions.
3. **Implement the chart primitive:** render subtle markers in a narrow band above the time axis, group nearby markers only as simply as needed to prevent overlap, expose hit testing/click handling, and cleanly update/detach when notes, symbol, visibility, chart size, or chart lifecycle changes.
4. **Wire creation and navigation:** add desktop context-menu creation; add mobile Add note/View notes to chart overflow; default creation to the current chart timestamp and make historical selection optional through a simple existing interaction pattern; navigate to stored timestamps, loading older history when needed.
5. **Build minimal notes UI:** add a closed-by-default access point and a mobile overlay bottom sheet using existing components. Default the list to the current symbol with an All symbols option. Provide plain-text list/editor CRUD, with only a multiline field plus Save and Cancel in the editor. Support outside tap and close button, with a lightweight swipe-down dismissal only if an existing pattern makes it straightforward. Saving must close the editor and restore chart interaction immediately.
6. **Style and localize consistently:** reuse current CSS variables, controls, and translation conventions. Keep markers subtle, hit areas accessible, and all text safely escaped.
7. **Validate the scoped behavior:** exercise create/edit/delete, current-symbol default and All symbols filter, newest-first ordering, marker grouping and persisted visibility toggle, marker-to-note opening, note-to-time navigation including timestamps outside loaded history, mobile touch/zoom/crosshair preservation, sheet dismissal, and persistence/sync across reload/device where available. Check desktop and mobile layouts and inspect the final diff for unrelated changes.

## Acceptance checklist

- [ ] Notes are keyed by symbol and timestamp, never by price or timeframe.
- [ ] Notes persist and use existing cross-device synchronization.
- [ ] Markers are small `N`s above the time axis, group on overlap, and open the selected note.
- [ ] Marker visibility can be toggled independently of note data.
- [ ] Desktop chart context menu includes Add note; all notes have a closed-by-default access point.
- [ ] Mobile uses existing overflow for Add note and View notes, with no permanent Notes tab or dedicated toolbar button.
- [ ] New notes default to the current timestamp; optional historical selection does not block chart scroll, zoom, or crosshair interaction.
- [ ] Notes list defaults to the current symbol and offers an All symbols filter.
- [ ] Editor is limited to a multiline text field with Save and Cancel.
- [ ] Mobile list/editor overlays rather than resizes the chart and can be dismissed by outside tap and close button, with only a simple swipe-down gesture if readily reusable.
- [ ] Selecting notes outside loaded history loads/navigates to the relevant timestamp.
- [ ] Saving returns immediately to the chart; selecting a note navigates to its timestamp.
- [ ] Plain-text CRUD, newest-first ordering, existing design language, no new dependencies, and no unrelated UI changes.
- [ ] Marker visibility preference persists; the chart otherwise retains its default appearance and behavior, with subtle markers only when notes exist.
- [ ] Implementation prioritizes mobile usability, component reuse, and minimal complexity; no elaborate grouping, historical-selection, or sheet-gesture abstractions.
