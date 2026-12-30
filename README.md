<div align="center">

# ✨ mAIstro

**The native macOS orchestration inbox & SQLite decision ledger for coding agents — built for Ghostty, Rex, and `cmux`.**

[![CI](https://img.shields.io/github/actions/workflow/status/aviflombaum/maistro/ci.yml?style=flat-square&label=CI)](https://github.com/aviflombaum/maistro/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-4ECDC4?style=flat-square)](LICENSE)
[![macOS 26+](https://img.shields.io/badge/macOS-26%2B-C74B7A?style=flat-square)](#-prerequisites)
[![Runtime: Bun](https://img.shields.io/badge/Runtime-Bun-E8A849?style=flat-square)](https://bun.sh)
[![Built for Ghostty, Rex & cmux](https://img.shields.io/badge/Terminals-Ghostty%20%2B%20Rex%20%2B%20cmux-6366F1?style=flat-square)](https://ghostty.org)

[Website](https://maistro.avi.nyc) · [Quick Install](#-60-second-omakase-install) · [Features](#-highlights) · [Terminals](#-terminal-support) · [CLI Reference](#-cli-reference) · [Contributing](CONTRIBUTING.md)

</div>

---

Stop reading walls of terminal Markdown or answering 5-part CLI prompts. Coding agents pipe compact JSON specs into `maistro ask` (waiting at **zero idle tokens** over a local WebSocket), you triage choices, checklists, and line-level diffs in a **native macOS app**, and approved work dispatches straight back into your live **Ghostty**, **Rex**, or **`cmux`** session.

![mAIstro 3-pane orchestration inbox with choices and checklists](docs/assets/maistro-hero.png)

---

## ⚡ 60-Second Omakase Install

See the [changelog](CHANGELOG.md) for changes since the last release.

```bash
curl -fsSL https://raw.githubusercontent.com/aviflombaum/maistro/main/scripts/install.sh | bash
```

This command installs from source. In a pipe, choose **1** for Omakase or **2** to print the exact command for interactive configuration. Without a controlling terminal the script skips opening the app and leaves global instructions alone.

Download the **arm64** DMG for Apple silicon from [Releases](https://github.com/aviflombaum/maistro/releases/latest). These apps use ad hoc signing without Apple notarization. Verify the DMG against SHA256SUMS. If macOS blocks a trusted download on first launch, follow [Apple’s Open Anyway instructions](https://support.apple.com/en-us/102445).

Drag mAIstro to Applications, eject the image and open the copied app. It includes the CLI and service. Put `~/.local/bin` first on PATH for direct installs. Use **Check for Updates…** in the app. [Homebrew](docs/homebrew.md) and [release verification](docs/distribution.md) describe the candidate rollout.

Prefer to clone and inspect first?

```bash
git clone https://github.com/aviflombaum/maistro.git
cd maistro
bun install --frozen-lockfile && bun link
maistro setup
```

`maistro setup` offers two modes:
- **🍣 Omakase (Recommended):** Installs the persistent `dev.maistro.daemon` LaunchAgent (`127.0.0.1:4747`), builds & installs `~/Applications/mAIstro.app`, links the `maistro` agent skill across detected harnesses (`~/.agents/skills`, Claude Code, Codex), installs optional starter delegates for detected Claude, Codex and Antigravity CLIs, and opens a live Welcome screen.
- **⚙️ Configure:** Pick each component individually and customize your display name or extra skill directories.

Starter and maintainer skills share one copy per skill under `~/.agents/skills` with links from detected harnesses. Setup refreshes unchanged managed copies and preserves personal edits. The packaged app skips starters on first launch. Run `maistro setup --omakase --no-open` to opt in. Claude delegation defaults to Opus. Codex and Antigravity use the current account’s flagship model unless you request another.

Preview the default installation with `maistro setup --omakase --dry-run`. Without a terminal, setup uses Omakase. Pass `--no-open` to skip Welcome and `--no-starter-skills` to omit optional delegates. Set `MAISTRO_BROWSER=1` to skip the native build. Partial setup reports recovery steps and exits with a nonzero status.

Run `maistro doctor` to inspect your environment. Use `maistro doctor --strict --json` in scripts to fail on an unreachable or memory-only daemon, or an installed LaunchAgent that does not own the running service. A persistent ad hoc daemon without a plist is supported.

To change ports, edit `port` in the config below and rerun `maistro setup`. Setup saves the effective port, including a `MAISTRO_PORT` override. Relaunch the app after port changes. All ports use the same persistent ledger by default. Use separate `MAISTRO_STATE_DIR` values for independent daemons, or `MAISTRO_DB_FILE=none` for an in-memory test daemon.

---

## 🎯 Highlights

- **🖥️ Native macOS App Shell (`mAIstro.app`):** Frameless AppKit + `WKWebView` wrapper compiled with `swiftc` (zero Chromium/Electron bloat), native dark/light theme sync, live Dock unread badge, `maistro://` deep links, `Settings…` (`⌘,`), and a macOS **Menu Bar status item** (`wand.and.stars` + live pending count).
- **⚙️ Configurable Settings & Feature Flags (`⌘,`):** Turn optional workflows (`To Review Stage`, `Linear Issues`, `AI Critique`, `Deep Research`, `Create Skill`, `Standalone Q&A`, `Sweep Done`, `Live Agents`) and sidebar views on or off — persisted in `~/.config/maistro/config.json` and synced live between browser and `mAIstro.app`.
- **📋 Standalone Tickets (`⌘N`) & Priority Backlog:** Create tickets/to-dos with optional sub-tasks directly in mAIstro (no agent required) and manage deferred screens + punted `.maistro/deferred/*.md` items in a unified `P0`–`P3` Backlog view.
- **🧩 10 Interactive Block Primitives:** `choice`, `checklist`, `task`, `diff` (`@pierre/diffs` with click-to-comment on any line), `code`, `compare`, `flow` (Mermaid), `table`, `metrics`, and `card`.
- **🔄 End-to-End Stage Pipeline, PR Auto-Close & Linear Issues:** `Inbox` → `In Progress` → optional `To Review` → `Done`, with attached artifacts, first-class [Linear issues & sub-issues](docs/linear.md) on screens and subtasks, GitHub PR links, and background `gh` sync that marks screens `done` when their PRs merge.
- **⚡ Built for Ghostty, Rex & `cmux`:** Unified `TerminalAdapter` layer polling active Ghostty, Rex, and `cmux` sessions side-by-side (including native OSC 7501 `program_status` in Rex), 1-click jump to window/tab/pane, and direct atomic prompt dispatch (`maistro claim`) back to the originating agent.
- **🗄️ Local-First SQLite Decision Ledger & FTS5 Search:** Every choice, checklist, item comment, diff line comment, and note is indexed in `~/.local/state/maistro/palette.db` (WAL mode) with full-ticket FTS5 search in `⌘K`. The ledger stays on your Mac. See below for what agents receive.

---

## 📸 Product Tour

### 🔍 Inline `@pierre/diffs` Review with Line-Level Comments

Click any line in a `diff` or `code` block to attach targeted feedback (`comments["<blockId>:L<line>"]`) that returns directly to your waiting agent:

![mAIstro inline diff viewer](docs/assets/maistro-diff.png)

### ✅ `To Review` Stage with Artifacts, GitHub PR Links & 1-Click Approval

When an agent finishes work, it reports back via `maistro review <screenId> --artifact ... --pr ...`. Inspect metrics, open linked PRs in one click, and hit **Approve Done** to index the outcome in SQLite:

![mAIstro To Review stage with linked artifact and GitHub PR](docs/assets/maistro-review.png)

---

## 🖥️ Terminal Support

`mAIstro` ships first-class adapters for **Ghostty**, **Rex**, and **`cmux`**, all running side-by-side through a unified `TerminalAdapter` layer (`src/terminals/`):

| Terminal | How It Connects | What Works |
| --- | --- | --- |
| **[Ghostty](https://ghostty.org)** | macOS AppleScript (`1.3+`, enabled by default) + TTY process scan | Auto-captured provenance, Live Agents sidebar, 1-click tab/pane focus, and direct prompt dispatch |
| **[Rex](https://www.superlogical.com/rex)** | `rex` CLI over Unix socket + native OSC 7501 `program_status` | Auto-captured `REX_BLOCK` provenance, native Live Agents lifecycle status, 1-click session/block focus, and direct prompt dispatch |
| **[`cmux`](https://cmux.dev)** | `cmux` CLI + TTY process scan | Auto-captured workspace/surface provenance, Live Agents sidebar, 1-click surface focus, and direct prompt dispatch |

**Using another terminal?** Especially if your shell is built on Ghostty (`libghostty`) or exposes a CLI, IPC socket, or AppleScript API, the [`TerminalAdapter` guide](docs/terminal-adapters.md) walks through adding a self-contained adapter via PR. Maintainer support stays focused on Ghostty, Rex, and `cmux`, while community-maintained adapters are welcome.

---

## 🏗️ Architecture

```text
Coding Agent (Claude Code · Codex · Antigravity · any CLI)
  │  maistro ask / show / review / done
  ▼
Local Bun Daemon (127.0.0.1:4747 · LaunchAgent dev.maistro.daemon)
  ├──► SQLite Decision Ledger (~/.local/state/maistro/palette.db)
  ├──► Ghostty, Rex & cmux Live Agents Poller & Prompt Dispatcher
  └──► WebSocket Broadcast ──► mAIstro.app (Swift + WKWebView)
```

---

## 🧪 Try Your First Interactive Screen

```bash
maistro ask --model "claude-opus-4-6" --effort "high" <<'EOF'
{
  "title": "Storage Strategy",
  "subtitle": "Pick an option or click Comment on any block.",
  "submitLabel": "Approve & Execute",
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

`maistro ask` blocks over a heartbeat WebSocket (consuming **zero LLM tokens**) until you submit, then prints structured JSON (`decisions`, `checklists`, `comments`, `selectedItems`, `note`) to stdout and exits `0`.

---

## 🛠️ CLI Reference

| Command | Description |
| --- | --- |
| `maistro setup [--omakase] [--dry-run] [--no-open] [--no-starter-skills] [--prompt-routing \| --no-prompt-routing]` | Interactive Omakase / Configure setup wizard |
| `maistro doctor [--json] [--strict]` | Health check for macOS, Ghostty / Rex / `cmux`, daemon, `mAIstro.app`, and skills |
| `maistro ask [file\|-]` | Push interactive decision screen & wait for submit over WebSocket |
| `maistro show [file\|-]` | Post an Open board and exit immediately. Choices and checklists work with Execute Selected. |
| `maistro jobs [--screen <id>] [--json]` | Inspect durable dispatch jobs |
| `maistro claim <jobId>` | Claim the requested job and print its instructions |
| `maistro start <id> [items...]` | Mark work approved in chat as running |
| `maistro completions [zsh \| bash \| fish]` | Print shell completions |
| `maistro review <id> [items...]` | Move screen/items to **To Review** (`--note`, `--artifact`, `--pr`, `--linear`) |
| `maistro done <id> [items...]` | Mark screen/items **Done** (`--note`, `--artifact`, `--pr`, `--linear`) |
| `maistro linear add\|remove <id> <urlOrKey>` | Attach or unlink first-class [Linear issues & sub-issues](docs/linear.md) (`--block`, `--parent`, `--status`, `--state-type`) |
| `maistro pr add\|remove <id> <prUrl>` | Attach or unlink GitHub/GitLab PR links (`--block`, `--status`) |
| `maistro open [workspace]` | Ensure daemon is running & focus `mAIstro.app` (or browser) |
| `maistro history \| search \| export` | Browse, search, or export the SQLite decision ledger to Markdown |
| `maistro install \| uninstall \| upgrade` | Manage the service. Source upgrade rebuilds the checkout without pulling. Packaged upgrade directs you to the updater |
| `maistro status \| stop \| logs \| version` | Inspect daemon status, stop daemon, tail daemon logs, or print version |

---

## ⚙️ Configuration

### Ledger durability

Persistent ledgers use SQLite WAL with a flush on each commit. On macOS the writer also requests a full disk flush. Check `maistro status --json` on the running daemon. Its `sqlite` object reports the library version and source ID, plus `journalMode: "wal"`, `synchronous: 2` (FULL) and, on macOS, `fullfsync: 1`. These settings apply per connection, so opening the file in another SQLite client can show different values.

### Inbox privacy

The daemon listens on loopback. It checks the host and browser origin for HTTP and WebSocket requests. Local programs without browser headers remain trusted. Keep the port private.

Inline questions go to the waiting or live agent first. If neither is available, mAIstro asks before starting a new Claude or Codex session for each question. The CLI receives your name, workspace, branch, item details, prior thread, question and attachment paths. It can read project files and attachments, and its provider may process that content off-device. Cancel to keep the draft, or set `"standaloneQA": false` in the config below to disable this fallback.

Minimal local config lives at `~/.config/maistro/config.json` (created automatically by `maistro setup`):

```json
{
  "userName": "Alex",
  "extraSkillDirs": ["~/code/my-skills"],
  "port": 4747,
  "linearWorkspace": "acme"
}
```

| Environment Variable | Default | Purpose |
| --- | --- | --- |
| `MAISTRO_PORT` | `4747` | Override daemon HTTP/WebSocket port |
| `MAISTRO_STATE_DIR` | `~/.local/state/maistro` | Override SQLite ledger & logs directory |
| `MAISTRO_BROWSER` | unset | Set to `1` to open URLs in your default browser instead of `mAIstro.app` |

---

## 📋 Prerequisites

- **Apple silicon Mac running macOS 26+** (Tahoe or newer; Xcode Command Line Tools for building `mAIstro.app`)
- **[Ghostty](https://ghostty.org)** (1.3+ on macOS with AppleScript enabled, default), **[Rex](https://www.superlogical.com/rex)** (with Rex Server running), and/or **[`cmux`](https://cmux.dev)** (for Live Agents sidebar, pane focus, and prompt dispatch)
- **[Bun](https://bun.sh)** (`>= 1.4`)

---

## 🧭 Roadmap

What is planned next and what is being considered for 2.0 is in [docs/roadmap.md](docs/roadmap.md), with the research behind it in [docs/research/v2-ideas](docs/research/v2-ideas/README.md).

## 🤝 Contributing & License

`mAIstro` is an opinionated, local-first tool built for daily speed. Bugfixes, macOS/`WKWebView` polish, docs PRs, and community-maintained [terminal adapters](docs/terminal-adapters.md) are welcome directly — for larger features, please open an issue first (see [CONTRIBUTING.md](CONTRIBUTING.md)).

Released under the [MIT License](LICENSE). Built by [Avi Flombaum](https://avi.nyc).
