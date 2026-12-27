# CatLog Mobile Changelog

## v0.1.9

### Fixed

- Chat and recovered-branch Markdown now retain per-assistant-message model metadata, without inferring a model from the conversation default. A separate default-on checkbox remembers the export preference. Raw JSON and the Firefox absolute-URL fix are unchanged.

## v0.1.8

### Fixed

- Resolve API paths against the current ChatGPT page origin before fetch, including Firefox Android userscript contexts that reject relative URLs. Reject cross-origin requests.

## v0.1.7

### Fixed

- Counts metadata.reasoning_title per grouped thinking turn instead of per raw mapping node.
- Deduplicates repeated reasoning-title metadata inside the same turn_exchange_id / working_turn_id, while keeping distinct titles from different turns separate.

## v0.1.6

### Changed

- Separates displayed `thoughts` summaries from `metadata.reasoning_title`: summary counts keep the previous body-only rule, while reasoning titles have their own count.
- Exports `思考摘要` and `思考标题` as separate Markdown sections.
- Adds `conversation_title` and `conversation_id` provenance to thinking Markdown for downstream card/archive workflows.

## v0.1.4

### Fixed

- Aligns the floating-panel version label and userscript metadata; increments the version so existing v0.1.3 test installations can receive the update.

## v0.1.3

### Fixed

- Avoids a Firefox userscript cross-realm Response access failure when reading ChatGPT conversations. Uses same-realm fetch with no userscript sandbox grants; the authenticated API and export formats remain unchanged.
- Corrects the floating-panel version label to match the userscript metadata.

## v0.1.2

### Added

- Detects recoverable conversation branches when the full mapping is available.
- Shows branch message counts, divergence positions and previews; supports standalone Markdown export of a selected branch.
- Reports when a paginated current-path response lacks a complete branch tree.

## v0.1.1

Improves the mobile floating-panel behavior so CatLog can stay available without permanently blocking ChatGPT controls or content.

### Added

- Vertical dragging for both the compact right-edge launcher and the expanded panel header.
- Persistent vertical position stored locally and restored on later page loads.
- A dedicated `−` control that collapses the expanded panel back to the right-edge launcher.
- A dedicated `×` control that hides both the panel and launcher for the current page only; CatLog appears again after the page is reloaded or entered again.
- Viewport clamping so saved positions remain reachable after orientation or viewport-size changes.

### Changed

- The launcher and expanded panel now share one vertical anchor, so expanding/collapsing keeps the tool near the same place on screen.
- Header controls are excluded from drag handling to avoid accidental movement while tapping buttons.

## v0.1.0

First public mobile userscript release.

### Added

- Firefox Android + Tampermonkey userscript workflow.
- Current-conversation API-first reading.
- Readable chat Markdown export.
- Current-branch displayed-thinking Markdown export.
- Raw conversation JSON export.
- Optional timestamps.
- Custom human / AI export labels stored locally.
- Blank label fields fall back to `User / Assistant` without requiring the user to delete default text.
- Compact right-edge launcher and narrower mobile panel.
- GitHub Raw update/download metadata.

### Notes

- Tested successfully on Firefox Android + Tampermonkey before release.
- Mobile is versioned independently from the desktop extension.
