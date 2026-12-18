# AGENTS.md — `maistro` (`mAIstro`)

Guide for coding agents and contributors working on the `maistro` repository itself.

## What This Repo Is

`maistro` (`mAIstro`) is a local-first native macOS agent orchestration inbox and SQLite decision ledger (`http://127.0.0.1:4747`) with first-class **Ghostty**, **Rex**, and **`cmux`** terminal integration. Agents push structured JSON specs via the CLI, the user triages and dispatches work in `mAIstro.app` (or the browser), and agents report completion stages back to the daemon.

## Repository Map

| Path | Responsibility |
| --- | --- |
| `bin/maistro.ts` | Bun CLI entrypoint (`ask`, `show`, `validate`, `jobs`, `claim`, `start`, `review`, `done`, `waiting`, `file`, `defer`, `artifact`, `pr`, `item-state`, `reply`, `workspaces`, `history`, `get`, `wait`, `update`, `move`, `dismiss`, `prune-stale`, `search`, `archive`, `export`, `open`, `completions`, `setup`, `doctor`, `install`, `uninstall`, `upgrade`, `status`, `stop`, `logs`, `version`). |
| `src/daemon.ts` | HTTP + WebSocket server (`127.0.0.1:4747`), static UI serving (`dist/ui`), CLI waiter registry, Live Agents poller & dispatcher (`formatExecutePrompt` via `src/terminals/`), inline Q&A thread streaming, deferred/skill endpoints. |
| `src/terminals/` | Unified `TerminalAdapter` registry (`index.ts`), shared TTY process scanner (`tty.ts`), and first-class adapters for Ghostty (`ghostty.ts`), Rex (`rex.ts`), and `cmux` (`cmux.ts`). See `docs/terminal-adapters.md`. |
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
| `starter-skills/` | Optional MIT-licensed companion skills (`delegate-claude`, `delegate-codex`, `delegate-agy`) installed during Omakase setup. |
| `maintainer-skills/` | Maintainer-only skills (`maistro-changelog`, `maistro-release`) for changelog reconciliation and macOS release verification. |
| `tests/` | Integration and unit tests (`daemon.test.ts`, `ghostty.test.ts`, `rex.test.ts`, `setup.test.ts`, `release.test.ts`, etc.) running against isolated ephemeral daemons and temp SQLite DBs. |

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
| **Ghostty** | macOS AppleScript (`osascript`) + TTY scan | Polled by `src/terminals/ghostty.ts` (only when Ghostty is already running) for Live Agents, pane focus, and prompt dispatch. |
| **Rex CLI** | `REX_BIN_DIR/rex` or `~/Library/Application Support/com.superlogical.rex/.../rex` | Polled by `src/terminals/rex.ts` over Unix socket (`REX_SERVER`) for native OSC 7501 `program_status` Live Agents, session/block focus, and prompt dispatch. |
| **`cmux` CLI** | `/Applications/cmux.app/Contents/Resources/bin/cmux` | Polled by `src/terminals/cmux.ts` for Live Agents, surface focus, and prompt dispatch. |

## Stage & Lifecycle Model

- **Screen statuses (`ScreenStatus`):** `"pending" | "answered" | "shown" | "review" | "waiting" | "filed" | "deferred" | "done" | "superseded" | "dismissed"` (plus orthogonal `archivedAt`).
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
