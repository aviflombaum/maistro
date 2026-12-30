# Changelog

All notable changes to **mAIstro** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.7.2] - 2026-12-30

### Added

- **Opt-in anonymous usage & crash reporting (`Settings → Privacy & Diagnostics`):** Toggle anonymous usage pageviews and coarse feature events (self-hosted Umami) plus path-scrubbed daemon and browser crash reports (Sentry). Off by default, never transmits prompts, ticket content, file paths, or repo names, and honors `MAISTRO_NO_TELEMETRY=1` / `DO_NOT_TRACK=1`.
- **Developer ID signed & Apple-notarized local releases (`bun run release:local`):** Added optional `CODESIGN_IDENTITY` Hardened Runtime + inside-out Sparkle signing in `scripts/build-app.ts` and a one-command clean-worktree release script that builds, signs, notarizes, staples, smoke-tests, and Sparkle-signs DMGs locally.

## [1.7.1] - 2026-12-30

### Added

- **Inline media & PDF artifact preview (`/api/artifacts/raw`):** Preview images (PNG, JPEG, WebP, GIF, SVG with Preview/Source toggle, AVIF, BMP, ICO) with click-to-zoom, embedded PDFs, videos, and audio files right inside the Artifact Preview drawer instead of showing a binary placeholder.
- **Resizable, collapsible & full-screen columns:** Drag-to-resize both the ticket list and Artifact Preview drawer (persisted in `localStorage`, double-click handle to reset), collapse the ticket list into a slim rail, and click **Maximize / Restore** (`Maximize2` / `Minimize2`) on either the ticket pane or the artifact preview to expand it full-width beside the sidebar.

### Fixed

- **Codex / Rex stale `REX_BLOCK` dispatch & focus fallback:** Detect and re-target dead or wrong-`cwd` `REX_BLOCK` IDs leaked by Codex’s persistent `app-server` daemon during provenance capture, and automatically fall back to a unique live agent matching `harness` + `cwd` when dispatching or clicking **Rex** to focus a ticket’s terminal pane.

## [1.7.0] - 2026-12-30

### Added

- **First-class Linear issues & sub-issues:** Attach Linear tickets to whole screens (`spec.linearIssues`, `maistro linear add <screenId> <urlOrKey>`) and sub-issues to individual tasks/blocks (`block.linearIssue`, `block.linearIssues`, `--block <itemId>`, `--parent <KEY>`). Screen-level issues render as state-colored pills in the header strip (with a **Link Linear** popover), sub-issues render inline on their block rows, `ScreenList` shows Linear key badges, and FTS5 / `⌘K` search, Markdown exports, and dispatched agent prompts include linked Linear issues. See [docs/linear.md](docs/linear.md).
- **Linear Settings (`⌘,`):** Added a **Linear Issues** feature toggle (`features.linear`) to hide Linear linking controls when unused, plus an optional **Linear Workspace Slug** (`linearWorkspace`) that automatically turns bare keys like `ENG-870` into clickable `https://linear.app/<slug>/issue/ENG-870` links.
- **One-click Reopen in Ready for Review banner:** Screens in `review` now include a **Reopen** button next to **Approve & Complete** so prematurely reviewed tickets can be flipped back to Open immediately.

### Fixed

- **Editable choices & checklists on Review tickets:** Screens in `review` status now allow selecting or changing radio choices and checklists (keeping only `done`, `dismissed`, `superseded`, `filed`, `deferred`, and archived tickets read-only).
- **`maistro review` guard for unanswered decision screens:** Calling `maistro review <screenId>` without `itemId`s now refuses to transition a screen that has unanswered `choice` blocks and no started work unless `--force` is passed.
- **Accurate `screen_events` actor attribution:** CLI `PATCH` requests now send `X-Maistro-Actor: agent` so agent status transitions are logged as `agent` instead of `user`.

## [1.6.2] - 2026-12-29

### Fixed

- Answered and waiting tickets now allow selecting or changing radio choices and checklist items for **Execute** / **Execute Selected** (previously locked as read-only after initial submission).
- Pressing `⌘↵` (Save Comment) inside an item comment/Q&A box no longer bubbles up to the screen shortcut and accidentally submits the entire ticket.

## [1.6.1] - 2026-12-28

### Fixed

- Tickets created with `maistro show` now accept choices and checklist selections for Execute Selected. This works on existing tickets without migration. The inbox labels these tickets **Open**. The API still reports `shown`.

## [1.6.0] - 2026-12-21

### Added

- **Settings & Feature Flags (Web + macOS app):** Configure mAIstro from `/settings`, the sidebar gear icon, `⌘K`, or `⌘,` (including `Settings…` in the macOS app menu and status bar menu). Persists to `~/.config/maistro/config.json` via `GET`/`PATCH /api/config` and syncs live over WebSocket so the browser and `mAIstro.app` never drift. Toggle optional workflows (**To Review Stage**, **AI Critique Drawer**, **Deep Research Drawer**, **Create Skill Drawer**, **Standalone Q&A**, **Sweep Done**, **Live Agents**), show/hide sidebar views, auto-hide empty secondary views, set default list sort, and toggle macOS **Launch at Login** directly in-app.
- **Standalone New Ticket / To-Do modal (`⌘N`):** Create tickets directly in mAIstro without waiting for an agent — click `+` next to Quick Jump, press `⌘N`, or pick **New Ticket / To-Do** in `⌘K`. Set title, workspace, priority (`P0`–`P3`), destination (**Inbox** or **Backlog**), notes, and optional executable sub-tasks.
- **Unified Priority-Grouped Backlog (`/deferred`):** Combines deferred screens (`status: "deferred"`) grouped by priority (`P0`–`P3` + Unprioritized) with inline priority editing, workspace/priority filters, 1-click **Promote** / **Done**, `+ New Backlog Item`, and a **Punted Files** tab surfacing `.maistro/deferred/*.md` items.
- **Full-ticket FTS5 search (`GET /api/search` & `⌘K`):** SQLite FTS5 (`porter unicode61`) indexes titles, block bodies, notes, tags, PRs, artifacts, workspaces, and branches (with automatic backfill on startup) so `⌘K` searches across all tickets including archived ones.
- **Merge-means-done GitHub PR sync (`src/github.ts`):** Quiet background `gh api graphql` poller updates open/draft linked PR chips and automatically marks screens `done` once all linked PRs have merged.
- **Stage event log (`screen_events` table):** Records status, priority, and archive transitions additively in SQLite for future session insights.
- **List hover quick-actions & priority filter:** Hover any row in `ScreenList` for 1-click **Mark Done**, **Defer to Backlog**, or **Archive**, and filter lists by priority (`P0`–`P3`).

### Changed

- **Separated passive per-item Comments from Ask Agent (Q&A):** Task item comment boxes now clearly distinguish passive **Save Comment** (`⌘↵`, auto-saved and indexed in Decisions without invoking an LLM) from **Ask Agent** (`⇧↵`), and prior Q&A thread context now flows into `formatExecutePrompt` on execution.
- **Decluttered task cards:** High-frequency actions (**Mark Done**, **Comment**, **Punt**) stay on each row while secondary actions (**Priority**, **Move to Info / Make Task**, and feature-flagged **Deep Research**, **AI Critique**, **Create Skill**) live in a compact `⋯` overflow menu.
- **Clearer Review workflow & renamed AI Critique:** When **To Review Stage** is enabled, screens awaiting review display a dedicated top **Ready for Review** bar with **Approve & Complete** instead of burying approval inside `Actions`. Renamed `ReviewDrawer` to **Cross-Model AI Critique**, added `delegate-agy` as Gemini's default skill, and prevented AI Critique launches from kicking items out of `To Review`.
- **Streamlined default sidebar:** Renamed **Deferred** to **Backlog** and hid secondary views (`Starred`, `Queued`, `Waiting`, `Filed`, `Stale`) by default (all configurable in Settings).

### Fixed

- Fixed `PaletteWsClient` dropping `userName` from WebSocket `StateBroadcast` frames (previously always showing `"You"` in the UI).
- Fixed dead `Active | Pending | All` tabs rendering on `Finished`, `Waiting`, and `Filed` views where tab filtering was inactive.
- Fixed auto-promotion marking a screen `done` instead of `deferred` when all tracked items were punted, prevented silent demotion of manually-set `review` screens, and pinned `status = 'review'` screens in `listInboxScreens()`.

## [1.5.0] - 2026-12-18

### Added

- **Defer screens to backlog (`deferred` status & `maistro defer`):** Park whole screens in a dedicated backlog instead of filing or archiving them. Defer or reopen screens from the screen action menu (**Defer to Backlog** / **Reopen from Backlog**), bulk-defer selected screens from the list toolbar, or run `maistro defer <screenId...> [--note "<summary>"]` from the CLI. `maistro history --status deferred` and Markdown exports (`[DEFERRED]`) support the new status.
- **Deferred backlog view in the sidebar:** The **Deferred** view (`/deferred`) now displays backlogged screens with a sidebar count badge and full 2-pane triage and detail inspection; punted item Markdown files remain available at `/deferred?tab=files`.

## [1.4.0] - 2026-12-16

### Changed

- **macOS 26 is now the minimum.** The app, the Homebrew cask and `maistro doctor` require macOS 26 (Tahoe) or newer. Earlier releases claimed macOS 13 but were only ever built and tested on newer systems. Macs on macOS 15 or older stay on 1.3.2; Sparkle will not offer them this update.
- Source installs need Bun 1.4 or newer, the version every build and test runs on.
- mAIstro is built and tested on macOS only. The Linux test run is gone; Linux was never a supported platform.

## [1.3.2] - 2026-12-16

### Added

- **Check for Updates in the inbox:** Click the version badge in the sidebar to open a version and updates popover. In the packaged Mac app it offers **Check for Updates…**, which runs the same Sparkle check as the menu item. In a browser tab or a source build it lists the matching command instead: `maistro upgrade` for a source install or `brew upgrade --cask maistro` for a Homebrew cask. The inbox itself makes no network request.

### Changed

- The sidebar shows the full version, such as `v1.3.2`, instead of hiding the patch number.

## [1.3.1] - 2026-12-16

### Added

- **First-class Rex terminal support & converged `TerminalAdapter` layer:** Detect Rex (`REX_BLOCK` / `TERM_PROGRAM=rex`) via `rex whoami --autostart=false`, discover live agents natively via `block.process` and OSC 7501 `program_status` (working/waiting/running) with zero `ps`/TTY scraping, jump directly to Rex panes (`session.focus_block` + macOS client `session.select`), and dispatch atomic `maistro claim` prompts via `block.event` paste + `rex send-key enter`. Converged `cmux`, `ghostty`, and `rex` behind a lightweight `TerminalAdapter` registry in `src/terminals/`. [#14](https://github.com/aviflombaum/maistro/pull/14)
- Terminal adapter guide covering Ghostty, Rex and `cmux` in [docs/terminal-adapters.md](https://github.com/aviflombaum/maistro/blob/main/docs/terminal-adapters.md). [#15](https://github.com/aviflombaum/maistro/pull/15)

### Changed

- `maistro setup`, `maistro doctor`, and `scripts/install.sh` now recognize **Ghostty**, **Rex**, and **`cmux`** (or any combination side-by-side) for Live Agents & dispatch instead of requiring `cmux` alone. [#14](https://github.com/aviflombaum/maistro/pull/14)

## [1.3.0] - 2026-12-16

### Added

- **First-class Ghostty terminal support:** Detect Ghostty (`TERM_PROGRAM=ghostty` / `GHOSTTY_SURFACE_ID`) via ancestor-TTY matching against Ghostty's native macOS AppleScript/JXA dictionary (`Ghostty.sdef`), discover live CLI agents (`agy`, `claude`, `codex`, `opencode`, `pi`) in Ghostty tabs alongside `cmux`, jump directly to Ghostty panes from the Live Agents sidebar and screen header, and dispatch execute/Q&A/artifact wake commands (`maistro claim <jobId>`) via native `input text` + `send key "enter"` with shell-only pane protection. [#12](https://github.com/aviflombaum/maistro/pull/12)

### Changed

- Share optional Claude, Codex and Antigravity delegates across harnesses. Setup refreshes managed copies while preserving personal edits. Claude delegation defaults to Opus and all three skills ask agents to report the actual model. [#11](https://github.com/aviflombaum/maistro/pull/11)
- `maistro setup`, `maistro doctor`, and `scripts/install.sh` now recognize either **Ghostty** or **`cmux`** (or both side-by-side) for Live Agents & dispatch instead of requiring `cmux` alone. [#12](https://github.com/aviflombaum/maistro/pull/12)

### Removed

- Dropped Intel (`x64`) macOS DMG, Sparkle appcast, and Homebrew cask builds — packaged releases now target Apple silicon (`arm64`) Macs exclusively. [#13](https://github.com/aviflombaum/maistro/pull/13)

## [1.2.1] - 2026-12-16

### Direct Mac downloads

- Choose the arm64 DMG for Apple silicon or x64 for Intel. Drag mAIstro to Applications, eject the disk image and open the copied app. The CLI and service are included. Put `~/.local/bin` first on PATH.
- These builds are ad hoc signed without Apple notarization. If macOS blocks first launch, verify the download against SHA256SUMS and follow [Apple’s Open Anyway instructions](https://support.apple.com/en-us/102445) only if you trust the download.
- Use **Check for Updates…** in the packaged app. Sparkle verifies update signatures independently. Existing source installations can continue using `maistro upgrade` after updating the checkout. Finish pending jobs before switching installations.

## [1.2.0] - 2026-12-16

### Added

- Track work started in chat with `maistro start`, inspect queued work with `maistro jobs` and claim a saved job with `maistro claim`. SQLite keeps dispatches across daemon restarts. [#3](https://github.com/aviflombaum/maistro/pull/3) [#5](https://github.com/aviflombaum/maistro/pull/5)
- Preview setup with `--dry-run`, diagnose service ownership with `doctor --strict` and inspect logs with `maistro logs`. The Mac menu includes login and window controls. [#3](https://github.com/aviflombaum/maistro/pull/3)
- Standalone Mac builds include the CLI, background service, skills and UI. Copy the app into a writable Applications folder, add `~/.local/bin` to PATH for direct installs and open the copied app. On first launch, approve the switch from an existing service. Packaged builds with Sparkle can check for updates and defer installation while jobs are pending. [#7](https://github.com/aviflombaum/maistro/pull/7)

### Changed

- Piped source installs now read setup choices in Bash. Choose Configure to get the exact command to finish setup in your terminal. Editing global agent instructions requires an affirmative answer. [#7](https://github.com/aviflombaum/maistro/pull/7)

### Fixed

- The daemon now flushes each persistent ledger commit before reporting success, reducing the risk of losing recent screens, answers and dispatches during a sudden power loss. `maistro status --json` reports the active SQLite version and durability settings.
- The detail pane follows the active inbox selection. [#6](https://github.com/aviflombaum/maistro/pull/6)
- Dispatch waits for acknowledgement and protects existing terminal drafts during fallback. [#4](https://github.com/aviflombaum/maistro/pull/4)
- Screen links created through the Unix socket use the configured HTTP port. Rebuilding a running source app relaunches it. [#7](https://github.com/aviflombaum/maistro/pull/7) [3898b3a](https://github.com/aviflombaum/maistro/commit/3898b3a)

### Upgrading

- Existing source installs can stay on the source path. Update the checkout before running `maistro upgrade`. For a packaged migration, finish pending work first. If the older daemon cannot report job counts, unload it after confirming it is idle. Keep the old checkout until you verify your inbox and CLI. [Recovery guide](https://github.com/aviflombaum/maistro/blob/main/docs/distribution.md#recovery)
- cmux is still required for live agent discovery and dispatch. Check [Releases](https://github.com/aviflombaum/maistro/releases) for available signed downloads.

## [1.1.0] - 2026-12-16

### Added
- **Standalone Q&A Confirmation & Opt-Out (`#2`):** Prompt for explicit confirmation (naming Claude or Codex and disclosing shared context) before falling back to a standalone CLI session when the originating agent is unavailable, with `"standaloneQA": false` config support to disable the fallback entirely.

### Security
- **Loopback Origin & Host Enforcement (`#2`):** Validate `Host`, browser `Origin`, and `Sec-Fetch-Site` on HTTP and WebSocket requests and set `Content-Security-Policy: frame-ancestors 'none'` on the UI to prevent unrelated websites from accessing or framing the local inbox.

### Fixed
- **Codex `cmux` Dispatch (`#1`):** Dispatch prompts and inline questions to Codex sessions via `cmux paste --submit` (restricting `cmux agent message` hook wake to Claude Code) so idle Codex sessions execute dispatched tasks immediately instead of queuing them undelivered.

## [1.0.0] - 2026-12-16

### Added
- **3-Pane Triage UI:** Workspace-scoped React 19 + Tailwind v4 + shadcn/ui inbox (`/w/<workspace>/<screenId>`) with 10 structured block primitives (`card`, `task`, `choice`, `checklist`, `flow`, `diff`, `code`, `table`, `metrics`, `compare`), `@pierre/diffs` line-level commenting, Mermaid diagram rendering, inline item Q&A threads, Research / Review / Skill drawers, faceted filtering, priority sorting, and keyboard navigation.
- **Native macOS App & Menu Bar (`mAIstro.app`):** Lightweight AppKit + `WKWebView` shell (`macos/MaistroApp.swift`) with a frameless unified titlebar, live dark/light theme sync, Dock badge counter, `maistro://` deep links, clickable Notification Center routing, and a menu bar `NSStatusItem` with quick-jump views.
- **`cmux` Integration:** Live Agents sidebar polling active `cmux` sessions, 1-click jump to workspace/pane/surface, and prompt dispatch with auto-injected `maistro review` / `maistro done` completion instructions.
- **SQLite Decision Ledger & Stage Pipeline:** Durable WAL-mode SQLite store at `~/.local/state/maistro/palette.db` tracking screens and items through `Inbox → Queued → In Progress → To Review → Waiting / Filed / Done`, with automatic stage promotion, additive artifact and PR attachments, Markdown export, full-text search, and crash-safe `wait` / `get` recovery.
- **Omakase `maistro setup` & `maistro doctor`:** One-command interactive/omakase installer (`Omakase` defaults vs `Configure` customization) managing `~/.config/maistro/config.json`, LaunchAgent (`dev.maistro.daemon`), native app installation, skill symlinks, and environment diagnostics.
- **Bundled Skill & Starter Companion Skills:** Ready-to-use `skill/` definition plus MIT-licensed starter companion skills (`starter-skills/delegate-claude` and `starter-skills/delegate-codex`).
