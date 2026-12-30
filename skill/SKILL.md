---
name: maistro
version: 1.7.0
description: mAIstro — persistent, zero-token WebSocket agent orchestration inbox and SQLite decision ledger (CLI: `maistro`) for interactive decisions, architecture reviews, audits, plans, flow diagrams, inline Q&A, and code diffs. Use instead of writing long Markdown responses/artifacts or multi-part terminal questions whenever presenting structured findings or asking the user to make design/plan decisions.
---

# `mAIstro` (v1.7.0)

`mAIstro` (`maistro`) is a persistent local daemon (`http://127.0.0.1:4747`) with a workspace-scoped triage inbox (`/w/<workspace>/<screenId>`) and a durable SQLite decision ledger (`~/.local/state/maistro/palette.db`).

- **Never generate custom HTML/CSS/JS** — pipe compact JSON specs into `maistro ask` or `maistro show`.
- **Prefer `ask` for anything actionable:** Use `maistro ask` (backgrounded cleanly when supported by your harness) whenever the user might pick options, comment, or click **Execute / Execute Selected**. Use `show` for non-blocking boards. Open boards support choices and checklists through Execute Selected. Use `ask` when you need a submitted answer, including for each ticket in a batch.
- **Two-layer screen model (Context vs. Tasks):** Use `task` (or `choice` / `checklist` / `diff`) for executable work, bugs, or fixes, and `card` / `metrics` / `table` / `flow` / `code` / `compare` for read-only context/findings. Never emit bugs or concrete fixes as passive `card` blocks and then duplicate them in a checklist at the bottom. Any block accepts `actionable: true | false` to override its default section, and the user can attach pasted screenshots whose local file paths appear in responses/prompts (inspect them with `read_file`). **Do not embed large `diff` blocks by default** in status or review screens — summarize changes concisely in a `task`/`card` block, and only push `diff` blocks when the user explicitly asks or clicks **Request Diff**.
- **Always pass provenance:** Always pass `--model "<model>" --effort "<effort>"` (or set `"model"` / `"effort"` in the JSON spec) on `ask` and `show` so the user sees which model & effort created every inbox message. Git repo, branch, cwd, harness, and Ghostty / Rex / cmux terminal context are auto-captured.
- **Stages & completion reporting (REQUIRED):** Items and screens move through stages: **Inbox** (`pending` / `shown` / `answered`) → **Queued** (`queued`) → **In Progress** (`running`) → **To Review** (`review`) → **Waiting** (`waiting`, delegated/blocked) / **Filed** (`filed`, done for now / reference) / **Done** (`done`) (plus `failed`, `deferred`, `superseded`, `dismissed`, and orthogonal `archived`). **Whenever you finish executing a dispatched item or screen, ALWAYS report the completion stage back to mAIstro** so it does not stay stuck in `In Progress` (pass no `itemId`s to `maistro review <screenId>` or include every dispatched `itemId`, plus `maistro update <screenId> --status review` when transitioning the whole screen), and **ALWAYS attach deliverables additively via `--artifact <absPath>` / `maistro artifact add`** (never replacing earlier briefs/docs):
  - **PR links (first-class, additive — never replaces docs/briefs):** Whenever work opens a GitHub PR, attach it via `maistro pr add <screenId> <prUrl> [--title "<short title>"] [--status open|draft|merged|closed]` (or `--pr <prUrl>` on `review`/`done`/`update`). Sub-items inherit the screen-level PR automatically; pass `--block <itemId>` on `maistro pr add` when a specific task has its own PR (which supersedes the screen-level PR for that task).
  - **Linear issues & sub-issues (first-class, additive — never replaces docs/briefs):** Attach Linear issues by URL or key (e.g. `ENG-870`) via `maistro linear add <screenId> <urlOrKey> [--title "<label>"] [--status "<state>"] [--state-type backlog|unstarted|started|completed|canceled] [--parent <KEY>] [--block <itemId>]` (or `--linear <urlOrKey>` on `ask`/`show`/`start`/`review`/`done`/`update`/`file`/`waiting`/`defer`), or embed them directly in JSON specs via top-level `"linearIssues": [...]` and per-block `"linearIssue"` / `"linearIssues"`. Screen-level issues render in the header; pass `--block <itemId>` or inline `block.linearIssue` to attach sub-issues directly to individual task/block rows.
  - **Do NOT call `maistro review <screenId>` on a fresh decision screen with unanswered `choice` blocks:** Leave decision screens open (`pending`/`shown`) for the user to pick options and submit (or use `maistro ask`). `maistro review` is for completed work ready for human review and refuses unanswered choice screens with no started work unless `--force` is passed.
  - Starting work approved in terminal chat (so **In Progress** stays accurate even when not dispatched from the UI): `maistro start <screenId> [itemId...] [--note "<what you're working on>"]`
  - Ready for the user's review (default for code/plan/doc work): `maistro review <screenId> [itemId...] --note "<brief summary>" [--artifact <absPath>] [--pr <prUrl>] [--linear <urlOrKey>]`
  - Fully finished (no review needed): `maistro done <screenId> [itemId...] --note "<brief summary>" [--artifact <absPath>] [--pr <prUrl>] [--linear <urlOrKey>]`
  - Delegated / waiting on someone else: `maistro waiting <screenId> [--note "<who/what>"]`
  - Done for now / kept for reference: `maistro file <screenId> [--note "<summary>"]`
  - Deferred to backlog for later: `maistro defer <screenId> [--note "<summary>"]`
  - Blocked/failed: `maistro item-state <screenId> <itemId> failed --note "<reason>"`
  - Attach/unlink local file or URL anytime: `maistro artifact add <screenId> <absPath> [--title "<label>"] [--block <itemId>]`
  - Attach/unlink PR anytime (separate from artifacts): `maistro pr add <screenId> <prUrl> [--title "<label>"] [--block <itemId>] [--status open|draft|merged|closed]` / `maistro pr remove <screenId> <prIdOrUrl>`
  - Attach/unlink Linear issue or sub-issue anytime: `maistro linear add <screenId> <urlOrKey> [--title "<label>"] [--status "<state>"] [--state-type backlog|unstarted|started|completed|canceled] [--parent <KEY>] [--block <itemId>]` / `maistro linear remove <screenId> <idOrKeyOrUrl>`
- **Optional screen priority:** Set `--priority p0|p1|p2|p3` on `ask`/`show`/`update` (or `"priority": "p1"` in the JSON spec). Explicit screen priority takes precedence over item priorities in Inbox sorting.
- **Zero timeout, zero idle tokens & durable outbox (`maistro claim`):** `maistro ask` waits over a heartbeat WebSocket until the user submits or triggers execution, then prints `{ screenId, workspace, jobId?, action?, selectedItems?, starredItems?, decisions, checklists, comments, note }` to stdout and exits `0`. Every UI dispatch is durably recorded in SQLite (`dispatch_jobs`) and non-Claude TUI wake-ups send a single-line atomic `maistro claim <jobId>` wake command — whenever woken with `maistro claim <jobId>`, run `maistro claim <jobId>` immediately over the Unix socket to atomically mark items **In Progress** and read the full structured dispatch instructions cleanly on stdout. Harnesses with reactive background-task wakeup (Antigravity, Claude Code `Monitor`) may background `maistro ask`; harnesses without cross-turn background wakeup (**Codex CLI**) must await `maistro ask` inside the active turn (never end the turn leaving `maistro ask` backgrounded) and call `maistro start <screenId>` (or `maistro claim <jobId>`) as soon as execution begins.

## Opening screens

- When presenting a decision or report for the user to view now, pass `--open` to `maistro ask` or `maistro show`, even if a tab is connected. The daemon runs macOS `open` with the screen’s native deep link when mAIstro is installed and falls back to HTTP when absent or `MAISTRO_BROWSER=1`. Open it only once.
- For background progress and routine status changes, update the existing screen in place. If a new background screen is necessary, use `--silent` alone. Adding `--open` would still steal focus.
- To reopen an existing screen on request, use `open "maistro://open?url=<percent-encoded-screen-URL>"` on macOS with the app installed. Encode the full HTTP URL with `encodeURIComponent`. Use the HTTP URL directly in browser mode or without the app. Respect `MAISTRO_NO_OPEN=1`.

## Reference Files (Read On Demand)

| File | When to Read |
| --- | --- |
| [references/components.md](references/components.md) | Building a screen spec: schema & examples for all 10 block kinds (`card`, `task`, `choice`, `checklist`, `flow`, `diff`, `code`, `table`, `metrics`, `compare`), inline & line-level comments, and `validate`. |
| [references/patterns.md](references/patterns.md) | Copy-paste JSON recipes for Architecture Decision Gates, Code/Diff Reviews, Audit & Metrics Reports, and Implementation Plan Approvals. |
| [references/history-and-resume.md](references/history-and-resume.md) | Screen lifecycle states, persistent notes, triage commands (`update`, `move`, `dismiss`), crash recovery (`--undelivered`, `wait`, `get --mark-delivered`), exporting to `docs/decisions.md`, and read-only SQLite inspection. |

## Core CLI Commands

```bash
# Push interactive decision screen & wait for Submit
maistro ask [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>] [--pr <url>] [--linear <urlOrKey>] [--model <name>] [--effort <level>] [--harness <name>] [--session <id>] [--open] [--silent]

# Push non-blocking visual board & exit 0 immediately
maistro show [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>] [--pr <url>] [--linear <urlOrKey>] [--model <name>] [--effort <level>] [--harness <name>] [--session <id>] [--open] [--silent]

# Validate a JSON spec locally before pushing (exits 0 if valid, 1 with issues JSON)
maistro validate [file|-]

# Claim & acknowledge a durable dispatch job (woken via 1-line `maistro claim <jobId>`)
maistro claim <jobId> [--json]
maistro claim --next [--screen <screenId>] [--workspace <slug>] [--json]

# Report stage start & completion (ALWAYS call start when coding from chat, and review/done when finished!)
maistro start <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
maistro review <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...] [--force]
maistro done <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
maistro waiting <screenId...> [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
maistro file <screenId...> [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
maistro defer <screenId...> [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
maistro artifact add <screenId> <path> [--title "<label>"] [--block <itemId>]
maistro artifact remove <screenId> <artifactIdOrPath>
maistro pr add <screenId> <prUrl> [--title "<label>"] [--block <itemId>] [--status open|draft|merged|closed]
maistro pr remove <screenId> <prIdOrUrl>
maistro linear add <screenId> <urlOrKey> [--title "<label>"] [--status "<state>"] [--state-type backlog|unstarted|started|completed|canceled] [--parent <KEY>] [--block <itemId>]
maistro linear remove <screenId> <idOrKeyOrUrl>
maistro item-state <screenId> <itemId> <running|queued|review|done|failed|deferred|clear> [--note "<summary>"]
maistro reply <screenId> <itemId> [--message-id <id>] [--author <name>] "<answer>"

# Browse ledger, triage, prune stale waiters & recover answers
maistro history [--workspace <slug>] [--tag <tag>] [--status pending|answered|shown|review|waiting|filed|deferred|done|superseded|dismissed] [--undelivered] [--limit N] [--json]
maistro get <screenId> [--mark-delivered] [--json]
maistro wait <screenId>
maistro update <screenId> [--title T] [--workspace W] [--status ...] [--priority p0|p1|p2|p3|clear] [--artifact <path>...] [--remove-artifact <id|path>...] [--pr <url>...] [--remove-pr <id|url>...] [--linear <urlOrKey>...] [--remove-linear <id|key|url>...] [--add-tag T] [--remove-tag T] [--note N] [--superseded-by ID] [--archive|--unarchive]
maistro move <screenId...> --workspace <slug>
maistro dismiss <screenId...>
maistro prune-stale [--workspace <slug>] [--min-age-ms <N>] [--json]
maistro search <query> [--workspace <slug>] [--limit N] [--json]
maistro export [--workspace <slug>]
```

## Minimal `ask` Example

```bash
maistro ask --open --model "claude-sonnet-4-6" --effort "high" <<'EOF'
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

## Communication Rule with the User

When presenting a screen, keep your reply to **1–4 short lines** and include a Markdown link to the exact HTTP screen URL as a browser fallback. Use the `url` from `show` JSON or the URL printed to stderr by `ask` before it waits. Preserve the returned port, workspace and screen ID. Avoid repeating the screen content in chat.
