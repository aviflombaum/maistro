# mAIstro Feature Audit — Overview

**Date:** 2026-12-21 (audited against `v1.5.0` / commit `3d9f1d3`)  
**Evidence sources:** Live local ledger (`~/.local/state/maistro/palette.db`, 179 screens / 825 blocks / 261 decisions / 46 dispatch jobs), `docs/roadmap.md`, `docs/research/v2-ideas/`, and full codebase audit across `ui/`, `src/`, `bin/`, and `macos/`.

---

## Executive Summary

mAIstro has grown rapidly into a rich local inbox, but real usage data from the last 179 sessions shows a clear pattern: **core triage (`ask`, `show`, `execute`, screen-level `priority`, `notes`, `artifacts`, `prs`) is used heavily every day, while several secondary workflows have accreted overlapping controls, confusing labels, and dead ends.**

Five structural issues explain almost all day-to-day friction:

1. **"Review" means two opposite things.** Human sign-off (`To Review` / `Approve & Done`) and AI cross-model critique (`ReviewDrawer`) share the `"Review"` label, and launching `ReviewDrawer` actually kicks an item *out* of `To Review` back into `In Progress` or `Queued`.
2. **Comments and "Ask a Question" are collided into one textarea.** Clicking **Comment** opens the Q&A thread composer where **Ask Question** (`⇧↵`) *deletes* your passive comment and sends an agent prompt, while persistent `Notes` and Q&A threads aren't passed to agents on execution.
3. **Block-level UI is overloaded while screen-level list UX is bare.** Actionable blocks expose 11+ controls (many used 0–4 times across 825 blocks), whereas `ScreenList` rows have zero quick/hover actions and `ScreenView` duplicates status and note controls.
4. **Deferred / Punt is split-brained.** Block-level **Punt** writes `.maistro/deferred/*.md` (whose UI `DeferredView` is now **orphaned** behind an unlinked `?tab=files` query param in `v1.5.0`) and auto-promotes screens to `Done`, whereas screen-level **Defer** only sets `status = "deferred"` with no backlog/priority management tools.
5. **12 hardcoded sidebar views + zero Settings UI.** Every view and experimental drawer (`Research`, `Review`, `Skill`) is permanently on, with no web or macOS `Cmd+,` Settings screen to hide unused views or turn off features.

---

## Usage Snapshot (179 Real Sessions)

| Signal | Count / Rate | Takeaway |
| --- | --- | --- |
| Total screens | 179 (`95 ask`, `84 show`) | Roughly 50/50 interactive asks vs. status/summary boards |
| Screen statuses | `done: 82`, `superseded: 48`, `dismissed: 16`, `filed: 11`, `shown: 9`, `answered: 5`, `review: 4`, `deferred: 3`, `pending: 1` | High turnover to `done` and `superseded`; very few screens stay in `review` or `deferred` |
| Screen-level `priority` | **61 / 179** (`p1: 42`, `p0: 12`, `p2: 5`, `p3: 2`) | Heavily used for triage |
| Block-level `item_priorities` | **1 / 825 blocks** | Almost never used individually |
| Screen-level `notes` | **83 / 179** (46%) | Core workflow |
| `item_threads` (Q&A) | **18 / 179** (41 messages) | Useful, targeted |
| `item_attachments` | **0 / 179** | Unused |
| `starred_items` | **4 / 179** | Barely used |
| `actionable_overrides` | **4 / 179** | Barely used |
| `dispatch_jobs` by kind | `execute: 38`, `question: 8`, **`research: 0`, `review: 0`** | Research & Cross-Model Review drawers are effectively unused |
| `itemStates` with `review` | **134 blocks across 33 screens** | Agents mark items `review`, but only 4 screens sit in `status: review` (friction/bypass) |

---

## Audit Docs Index

| # | Area | Document | Core Recommendation |
| --- | --- | --- | --- |
| 1 | **Recent Sessions & V2/V3 Roadmap** | [01-recent-sessions-and-roadmap.md](01-recent-sessions-and-roadmap.md) | Pull forward **Merge means done**, **FTS5 Search**, and **Backlog** from V2; fix `screen_events` logging now; defer cloud/remote runners. |
| 2 | **Review Workflow** | [02-review-workflow.md](02-review-workflow.md) | Make `To Review` optional (off or simplified via Settings), promote a direct top-level **"Approve"** button when enabled, and rename/decouple `ReviewDrawer` ("AI Critique") from `itemStates`. |
| 3 | **Comments & Ask a Question** | [03-comments-and-qa.md](03-comments-and-qa.md) | Separate passive **Per-Item Comments** (saved notes sent with execution) from **Ask Agent** (Q&A thread), and include resolved Q&A context in `formatExecutePrompt`. |
| 4 | **Task vs. Screen Parity** | [04-task-vs-screen-parity.md](04-task-vs-screen-parity.md) | Cut low-use block clutter (move `Research`/`Review`/`Skill`/`Move to Info` into a `⋯` menu or behind Settings), unify `Punt`/`Defer`, remove duplicate status/note controls, and add hover quick-actions to `ScreenList`. |
| 5 | **Deferred, Punt & Backlog** | [05-deferred-punt-and-backlog.md](05-deferred-punt-and-backlog.md) | Unify DB-deferred screens and `.maistro/deferred/*.md` into one **Backlog** view with priority grouping (`P0`–`P3`), inline priority editing, revisit dates, and 1-click **Promote / Dispatch**. |
| 6 | **Views & Navigation** | [06-views-and-navigation.md](06-views-and-navigation.md) | Trim default sidebar from 12 views to a crisp core (`Inbox`, `In Progress`, `Backlog`, `Finished`, `Decisions`, `Archived`), fix the dead `Active/Pending/All` tabs, and sync `CommandPalette` + macOS menu bar. |
| 7 | **Settings & Feature Flags** | [07-settings-and-feature-flags.md](07-settings-and-feature-flags.md) | Add daemon-backed `GET/PATCH /api/config` + `/settings` web UI + macOS `Settings… (Cmd+,)` with feature toggles (`review`, `research`, `skills`, `starred`, etc.) and configurable sidebar views. |

---

## Recommended Implementation Sequence

### Phase 1 — High-Impact Fixes & Control Plane Cleanup (1.6)
1. **Settings & Feature Flags (`07`)**: Add `GET/PATCH /api/config`, fix `userName` forwarding in `ui/lib/ws.ts`, ship `/settings` + macOS `Cmd+,`, and put `Review`, `Research`, `Skills`, and extra sidebar views behind clean toggles.
2. **Views & Dead-Control Cleanup (`06`, `04`)**: Fix dead `Active | Pending | All` tabs on finished/parked views, trim default sidebar views, and move rare block actions (`Research`, `Review`, `Skill`, `Move to Info`) into a `⋯` overflow menu.
3. **Unify Backlog / Deferred (`05`)**: Surface the orphaned `.maistro/deferred/*.md` items alongside `status: "deferred"` screens in a single priority-grouped **Backlog** view with inline priority edits and a `Dispatch` action.

### Phase 2 — Core Interaction Fixes (1.7)
4. **Comments vs. Ask a Question (`03`)**: Split passive per-item comments from active Q&A threads so commenting on a task never gets confused with invoking an agent; pass Q&A answers into `formatExecutePrompt`.
5. **Review Workflow Redesign (`02`)**: Replace the buried `"Approve & Done"` menu item with a clear primary action when review mode is enabled, fix partial-review demotion bugs, and decouple AI Cross-Model Critique from `itemStates`.

### Phase 3 — V2 Pull-Forwards Needed Now (`01`)
6. **Merge Means Done (`gh` PR sync) + `screen_events` log**: Eliminates manual ticket closing on PRs (27 screens already carry PRs) and starts capturing stage history.
7. **FTS5 Full-Ticket Search + Reopen/Resume**: Replaces broken substring decision search across 179+ screens.
