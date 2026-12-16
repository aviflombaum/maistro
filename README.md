# mAIstro

**Native macOS + `cmux` orchestration inbox & SQLite decision ledger for coding agents.**

Instead of dumping long Markdown reports or multi-part terminal questions into chat, coding agents pipe compact JSON specs into `maistro`. A persistent local Bun daemon renders them in a 3-pane triage UI (inside the native `mAIstro.app` macOS shell or your browser), tracks work across explicit stages (`Inbox → Queued → In Progress → To Review → Done`), persists every screen and decision in SQLite, and streams structured answers back to waiting agents over WebSocket with zero idle tokens.

## Prerequisites

- **macOS 13+** (Ventura or later)
- **[cmux](https://cmux.dev)** (for Live Agents tracking, jump-to-surface, and prompt dispatch)
- **[Bun](https://bun.sh)**

## Quick Install

### One-line install (recommended)

```bash
curl -fsSL https://maistro.avi.nyc/install.sh | bash
```

### From source

```bash
git clone https://github.com/aviflombaum/maistro.git
cd maistro
bun install
bun link
maistro setup
```

Optional (clickable macOS Notification Center banners):

```bash
brew install terminal-notifier
```

## Setup & Diagnostics

### `maistro setup` — Omakase vs. Configure

Run `maistro setup` after installing to wire up your environment:

- **Omakase (default):** Opinionated, batteries-included setup. Uses sensible defaults in `~/.config/maistro/config.json`, builds the UI and `mAIstro.app`, installs the persistent `dev.maistro.daemon` LaunchAgent, links the `maistro` skill into `~/.agents/skills/`, and installs the optional MIT-licensed starter companion skills (`delegate-claude` and `delegate-codex`).
- **Configure (`maistro setup --configure`):** Guided interactive setup to customize your `userName`, daemon `port`, `extraSkillDirs`, native app installation, and which companion skills to link.

### `maistro doctor`

Verify your local installation at any time:

```bash
maistro doctor
```

Checks Bun, `cmux`, UI and `mAIstro.app` builds, LaunchAgent (`dev.maistro.daemon`) status, daemon health endpoint, port reachability, `~/.config/maistro/config.json`, SQLite ledger access, and linked skills.

## Configuration, Data & Native App

| Component | Path | Purpose |
| --- | --- | --- |
| **Config file** | `~/.config/maistro/config.json` | JSON settings: `userName` (display name in threads/UI), `extraSkillDirs` (additional skill directories scanned by drawers), and `port` (defaults to `4747`, overrideable via `MAISTRO_PORT`). |
| **SQLite ledger** | `~/.local/state/maistro/palette.db` | Durable WAL-mode database storing workspaces, screens, item states, Q&A threads, artifacts, PRs, provenance, and searchable decision history (logs at `~/.local/state/maistro/daemon.log`). |
| **Deferred items** | `<repo>/.maistro/deferred/` | Markdown files written when you click **Punt** on an item (falls back to `~/.local/state/maistro/deferred/` outside a git repo). |
| **Native macOS app** | `~/Applications/mAIstro.app` | Lightweight AppKit + `WKWebView` wrapper (`macos/MaistroApp.swift`) with a frameless unified titlebar, live dark/light appearance sync, Dock badge counter, `maistro://` deep links, and a menu bar status item. Set `MAISTRO_BROWSER=1` to open in your default browser instead. |

## Stage Pipeline & Block Primitives

Work flows through explicit stages at both the item (`itemStates[id].state`) and screen (`status`) level:

`Inbox` (`pending` / `shown` / `answered`) → `Queued` (`queued`) → `In Progress` (`running`) → `To Review` (`review`) → `Waiting` (`waiting`) / `Filed` (`filed`) / `Done` (`done`)

Every block in `spec.blocks` renders with an inline **`💬 Comment`** toggle (`diff` and `code` blocks also support line-level `comments["<blockId>:L42"]`):

| Kind | Purpose | Key Fields |
| --- | --- | --- |
| `card` | Progressive-disclosure summary | `summary`, `file`, `details` |
| `task` | Actionable work item, bug, or fix | `priority`, `summary`, `file`, `details` |
| `choice` | Single- or multi-select decision | `multi`, `options: [{ value, label, hint, recommended, selected }]` |
| `checklist` | Toggleable plan steps | `items: [{ id, label, hint, checked }]` |
| `flow` | Architecture topology & Mermaid graph | `nodes: [{ tag, tone, label, sub }]`, `mermaid` |
| `diff` | Unified diff viewer (`@pierre/diffs`) | `path`, `lang`, `diff` |
| `code` | Syntax-highlighted code block | `path`, `lang`, `code`, `startLine` |
| `table` | Compact comparison matrix | `columns`, `rows` |
| `metrics` | KPI / audit stat strip | `items: [{ label, value, delta, tone, hint }]` |
| `compare` | Side-by-side tradeoff columns | `columns: [{ title, badge, tone, summary, points }]` |

## Core CLI Commands

```bash
# Push & validate screens
maistro ask [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>] [--model <name>] [--effort <level>] [--harness <name>] [--session <id>] [--open] [--silent]
maistro show [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>] [--model <name>] [--effort <level>] [--harness <name>] [--session <id>] [--open] [--silent]
maistro validate [file|-]

# Report stage completion, attachments, PRs & inline Q&A replies
maistro review <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...]
maistro done <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...]
maistro waiting <screenId...> [--note "<summary>"]
maistro file <screenId...> [--note "<summary>"]
maistro artifact add <screenId> <path> [--title "<label>"] [--block <itemId>]
maistro pr add <screenId> <prUrl> [--title "<label>"] [--block <itemId>] [--status open|draft|merged|closed]
maistro item-state <screenId> <itemId> <running|queued|review|done|failed|deferred|clear> [--note "<summary>"]
maistro reply <screenId> <itemId> [--message-id <id>] [--author <name>] "<text>"

# Query ledger, triage, recover answers & export
maistro workspaces [--json]
maistro history [--workspace <slug>] [--tag <tag>] [--status pending|answered|shown|review|waiting|filed|done|superseded|dismissed] [--undelivered] [--archived] [--limit N] [--json]
maistro get <screenId> [--mark-delivered] [--json]
maistro wait <screenId>
maistro update <screenId> [--title T] [--workspace W] [--status ...] [--priority p0|p1|p2|p3|clear] [--add-tag T] [--remove-tag T] [--note N] [--superseded-by ID] [--archive|--unarchive]
maistro move <screenId...> --workspace <slug>
maistro dismiss <screenId...>
maistro prune-stale [--workspace <slug>] [--min-age-ms <N>] [--json]
maistro search <query> [--workspace <slug>] [--limit N] [--json]
maistro archive <screenId> | unarchive <screenId>
maistro export [--workspace <slug>]

# Setup, diagnostics & daemon lifecycle
maistro setup [--configure]
maistro doctor
maistro open [workspace]
maistro install | uninstall | status | stop | version
```

### Minimal `maistro ask` Example

```bash
maistro ask --model "claude-sonnet-4-6" --effort "high" <<'EOF'
{
  "title": "Storage Strategy",
  "subtitle": "Pick an option or click 💬 Comment on any block.",
  "submitLabel": "Lock Decision ⚡",
  "blocks": [
    {
      "kind": "choice",
      "id": "store",
      "title": "Persistence Layer",
      "options": [
        { "value": "sqlite", "label": "SQLite (WAL)", "hint": "Zero external deps", "recommended": true },
        { "value": "postgres", "label": "Postgres", "hint": "Shared multi-writer" }
      ]
    }
  ]
}
EOF
```

## Development & Contributing

```bash
bun run build:ui    # Build React + Tailwind v4 + shadcn/ui frontend to dist/ui/
bun run build:app   # Build native macOS shell to dist/mAIstro.app
bun run dev:ui      # Watch & rebuild UI on changes (auto-notifies daemon)
bun run typecheck   # tsc --noEmit
bun test            # Isolated daemon, SQLite store & WebSocket integration suite
```

See [AGENTS.md](AGENTS.md) for codebase architecture, [CONTRIBUTING.md](CONTRIBUTING.md) for contributor guidelines, and [LICENSE](LICENSE) (MIT).
