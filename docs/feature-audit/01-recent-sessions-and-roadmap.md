# 01 — Recent Sessions & V2/V3 Roadmap Pull-Forward

## What We Learned

### 1. Can We Inspect Recent Sessions in mAIstro?
Yes — the live ledger at `~/.local/state/maistro/palette.db` already contains rich session history (179 screens, 825 blocks, 261 decisions, 46 dispatch jobs, and 46 notifications spanning `2026-12-10` through `2026-12-21`).

Key behavioral patterns from the live database:
- **Heavy multi-workspace daily driver:** Top active workspaces are `enrollment-desk` (67 screens), `maistro` (42), `servers` (22), `circle-community` (14), `cloudagents` (9), `founders-new` (7), plus 9 smaller workspaces.
- **Harness mix:** `antigravity` (116 screens), `codex` (36), `claude` (7).
- **Screen types:** Almost evenly split between `ask` (95) and `show` (84), averaging **4.61 blocks per screen**. Most common blocks: `card` (218), `task` (183), `choice` (168), `table` (100), `metrics` (48), `checklist` (42), `flow` (39), `compare` (24), `diff` (2), `code` (1).
- **High churn into `superseded`:** 48 of 179 screens (27%) end up `superseded` as iterative plans replace earlier ones.
- **High use of lightweight triage primitives:**
  - `tags`: 138 screens
  - `notes`: 83 screens
  - `artifacts`: 61 screens
  - Screen-level `priority`: 61 screens (`p1: 42`, `p0: 12`, `p2: 5`, `p3: 2`)
  - `prs`: 27 screens
- **Near-zero use of heavyweight per-block features:**
  - `item_attachments`: **0**
  - `dispatch_jobs` for `research` or `review` drawers: **0** (all 46 jobs are `execute: 38` or `question: 8`)
  - `item_priorities`: **1** block out of 825
  - `starred_items`: **4** screens
  - `actionable_overrides`: **4** screens
- **Review & Backlog friction visible in the data:**
  - **134 blocks** across 33 screens sit in `itemStates = "review"`, yet only **4 screens** are in `status = "review"` (2 of them archived). In practice, screens are marked `done`/`filed` manually or archived rather than flowing cleanly through `To Review`.
  - Only **3 screens** are in `status = "deferred"` — and two of them are literally mAIstro's own V2/V3 roadmap screens (`mAIstro: next, before 2.0` and `mAIstro 2.0 and v3: ambitions`)! Meanwhile, only 1 markdown file exists in `~/.local/state/maistro/deferred/`.

### 2. Cross-Checking `docs/roadmap.md` & `docs/research/v2-ideas/`
The existing roadmap (`docs/roadmap.md`, written at `v1.4.0`) splits future work into **Next (before 2.0)**, **Ambitions (2.0)**, and **Later (v3)**. Comparing that list against actual usage over the last week reveals which V2/V3 items are already hurting today versus which can safely wait:

| Roadmap Item | Current Bucket | Needed Now? | Evidence from Recent Sessions |
| --- | --- | --- | --- |
| **A backlog** (place for unstarted/deferred work with priorities) | 2.0 Ambitions ("none yet") | **YES — Pull to 1.6** | Screen `priority` is used on 61 screens, but `Deferred` is split between SQLite and orphaned `.md` files with no priority grouping, revisit dates, or way to create/triage backlog items. |
| **Settings & View Customization** | *Not on roadmap yet* | **YES — Add to 1.6** | 12 hardcoded sidebar views + unused `Review`/`Research` drawers create daily visual noise. |
| **Merge means done** (`gh` PR sync) | Next (1.x #2) | **YES — Pull to 1.6/1.7** | 27 screens carry PR links; screens with merged PRs are still manually marked `done`/`filed` or left in `review`. |
| **Event log (`screen_events`)** | Next (1.x #1) | **YES — Ship silently now** | Zero UI cost, cannot be backfilled later; needed for any real session retrospective or insights. |
| **FTS5 full-ticket search** | Next (1.x #3) | **YES — 1.7** | At 179 screens (growing ~15–25/day), client-side Cmd-K (top 15 recent) and decision-only `maistro search` already miss recent work. |
| **Reopen / Focus / Resume** | Next (1.x #4) | **Medium (1.8)** | Useful once search finds older screens; Antigravity resume support still needs verification. |
| **Start a ticket in a terminal ("New agent" sheet)** | Next (1.x #5) | **Medium (1.8)** | Pairs well with Backlog ("Promote & Launch in Rex/Ghostty/cmux"). |
| **Background runs / Cloud dispatch / BYO Cloud / Declared dev servers** | 2.0 / v3 | **Wait** | Core local inbox UX (settings, backlog, comments, views) is a much higher-leverage bottleneck right now. |

---

## Recommendations

1. **Add a lightweight "Session History / Recent Activity" query or CLI view (`maistro history --stats`)** only if needed later — for now, prioritize shipping the **`screen_events` table** silently so future retrospectives and weekly digests have real transition timestamps instead of overwritten `status` columns.
2. **Pull "A Backlog" out of 2.0 Ambitions into 1.6** alongside Settings & View cleanup (detailed in [05-deferred-punt-and-backlog.md](05-deferred-punt-and-backlog.md)).
3. **Ship `Merge means done` (`gh` PR sync) and `FTS5 Search` right after the UX cleanup**, as they remove the two biggest recurring manual chores visible in the 179-screen ledger.
4. **Keep V3 (BYO cloud, remote runners, dev server discovery) parked** until the local inbox is streamlined and configurable.
