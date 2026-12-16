# AGENTS.md — `maistro` (`mAIstro`)

Guide for coding agents and contributors working on the `maistro` repository itself.

## What This Repo Is

`maistro` (`mAIstro`) is a local-first native macOS + `cmux` agent orchestration inbox and SQLite decision ledger (`http://127.0.0.1:4747`). Agents push structured JSON specs via the CLI, the user triages and dispatches work in `mAIstro.app` (or the browser), and agents report completion stages back to the daemon.

## Repository Map

| Path | Responsibility |
| --- | --- |
| `bin/maistro.ts` | Bun CLI entrypoint (`ask`, `show`, `validate`, `review`, `done`, `waiting`, `file`, `artifact`, `pr`, `item-state`, `reply`, `workspaces`, `history`, `get`, `wait`, `update`, `move`, `dismiss`, `prune-stale`, `search`, `archive`, `export`, `open`, `setup`, `doctor`, `install`, `uninstall`, `status`, `stop`, `version`). |
| `src/daemon.ts` | HTTP + WebSocket server (`127.0.0.1:4747`), static UI serving (`dist/ui`), CLI waiter registry, `cmux` Live Agents poller & dispatcher (`formatExecutePrompt`), inline Q&A thread streaming, deferred/skill endpoints. |
| `src/store.ts` | `PaletteStore` over `bun:sqlite` (WAL mode), additive migrations, decision indexing, search, and automatic screen stage promotion (`running` → `review` → `done`). |
| `src/types.ts` | Shared TypeScript types (`PaletteSpec`, `PaletteBlock`, `ScreenStatus`, `ItemExecState`, `ScreenRecord`, `ScreenUpdatePatch`, `StateBroadcast`). |
| `src/validate.ts` | Strict schema validator for palette JSON specs (`maistro validate`). |
| `src/open-ui.ts` | Opens or focuses `mAIstro.app` (falling back to the default browser when absent or `MAISTRO_BROWSER=1`). |
| `macos/MaistroApp.swift` | Native macOS AppKit + `WKWebView` shell (`mAIstro.app`) with menu bar status item, Dock badge, frameless titlebar, and `maistro://` deep links. |
| `ui/` | React 19 + Tailwind v4 + shadcn/ui 3-pane frontend (`app.tsx`, `components/Sidebar.tsx`, `components/ScreenList.tsx`, `components/ScreenView.tsx`, drawers, `@pierre/diffs`, `mermaid`). Built to `dist/ui/`. |
| `scripts/build-ui.ts` | Bundles `ui/` into `dist/ui/` and notifies the running daemon via `POST /api/reload`. |
| `scripts/build-app.ts` | Compiles `macos/MaistroApp.swift` + iconset into `dist/mAIstro.app` (`--install` copies to `~/Applications/mAIstro.app`). |
| `scripts/watch-ui.ts` | Watch-mode frontend rebuilds. |
| `skill/` | Core agent skill definition (`SKILL.md` + `references/{components,patterns,history-and-resume}.md`). |
| `starter-skills/` | Optional MIT-licensed companion skills (`delegate-claude`, `delegate-codex`) installed during Omakase setup. |
| `tests/daemon.test.ts` | End-to-end integration tests running an isolated ephemeral-port daemon and in-memory/temp SQLite DBs. |

## Related System Paths & Integrations

| Integration | Path | How It Connects |
| --- | --- | --- |
| **CLI binary** | `~/.bun/bin/maistro` | Links to `bin/maistro.ts` (via `bun link` / `maistro setup`). |
| **User config** | `~/.config/maistro/config.json` | Stores `userName`, `extraSkillDirs`, and `port` (default `4747`). |
| **Skill symlinks** | `~/.agents/skills/maistro` | Links to `skill/` (plus optional starter skills from `starter-skills/`). |
| **macOS LaunchAgent** | `~/Library/LaunchAgents/dev.maistro.daemon.plist` | Runs `src/daemon.ts` persistently (`dev.maistro.daemon`), managed via `maistro setup` / `maistro install`. |
| **Native macOS app** | `~/Applications/mAIstro.app` | Built via `bun run build:app --install` (or `bun run install:app`). |
| **SQLite DB & daemon log** | `~/.local/state/maistro/palette.db`<br>`~/.local/state/maistro/daemon.log` | Default canonical state directory. Never change the schema without additive migrations. |
| **Deferred items** | `<repo>/.maistro/deferred/`<br>`~/.local/state/maistro/deferred/` | Markdown files written when the user clicks **Punt** on an item. |
| **`cmux` CLI** | `/Applications/cmux.app/Contents/Resources/bin/cmux` | Polled by `src/daemon.ts` for Live Agents and used to dispatch execution prompts and focus surfaces. |

## Stage & Lifecycle Model

- **Screen statuses (`ScreenStatus`):** `"pending" | "answered" | "shown" | "review" | "waiting" | "filed" | "done" | "superseded" | "dismissed"` (plus orthogonal `archivedAt`).
- **Item execution states (`ItemExecState`):** `"queued" | "running" | "review" | "done" | "failed" | "deferred"`.
- **Auto-promotion rules (`src/store.ts` `updateScreen`):**
  - When `itemStates` changes and `status` is not explicitly set:
    - All tracked (actionable, or all if none actionable) blocks `done` or `deferred` → screen promotes to `"done"`.
    - All tracked blocks in `review | done | deferred` with at least one `"review"` → screen promotes to `"review"`.
    - Reopening an item out of `done`/`review` drops the screen back to `"shown"` / `"answered"`.
- **Agent completion loop:** `formatExecutePrompt()` in `src/daemon.ts` appends `maistro review <screenId> ...` and `maistro done <screenId> ...` commands to every dispatched prompt so agents always transition items out of `In Progress`.

## Development & Verification Workflow

- **Always use `bun` / `bunx`** (never `npm` / `npx`) and **`trash`** (never `rm`).
- After editing `ui/`: run `bun run build:ui` (rebuilds `dist/ui/` and triggers live reload if the daemon is running).
- After editing `macos/`: run `bun run build:app` (or `bun run install:app` to update `~/Applications/mAIstro.app`).
- After editing `src/` or `bin/`: run `bun run typecheck` and `bun test`.
- To restart the persistent daemon after backend changes: run `maistro stop` (LaunchAgent `KeepAlive` restarts it cleanly in ~2s) or run `maistro doctor` to verify health.
