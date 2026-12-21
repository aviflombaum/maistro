# 05 — Deferred, Punt & Priority Backlog Audit

## What We Learned

### 1. Two Disconnected Systems Share the "Deferred / Backlog" Name
Right now, mAIstro has **two completely separate deferred systems** that don't talk to each other:

| Dimension | Path A: Block **Punt** (`POST /api/screens/:id/defer`) | Path B: Screen **Defer to Backlog** (`status = "deferred"`) |
| --- | --- | --- |
| **Where it writes** | Markdown file `<repo>/.maistro/deferred/YYYY-MM-DD-<slug>.md` (falls back to `~/.local/state/maistro/.maistro/deferred/`, contradicting `AGENTS.md`) + `itemStates[id] = "deferred"` | SQLite `screens.status = "deferred"` only (no `.md` file) |
| **Where it shows up** | `DeferredView.tsx` at `/deferred?tab=files` | `ScreenList` at `/deferred` |
| **Can you reach it in UI?** | **NO — ORPHANED in `v1.5.0`!** Nothing in `Sidebar`, `ScreenList`, `ScreenView`, or `CommandPalette` links to `/deferred?tab=files`. | Yes (Sidebar **Deferred** view) |
| **Priority & triage** | Read-only priority badge parsed from YAML frontmatter; cannot edit priority, filter by workspace/priority, or dispatch to an agent (only `Copy` to clipboard). | Screen-level priority editable in `ScreenView` or bulk bar; `ScreenList` has `Sort by Priority` but **no priority filter** and **no grouping by P0/P1/P2/P3**. |
| **Side effects / bugs** | Punting all actionable blocks on a screen **auto-promotes the screen to `status = "done"`** (`src/store.ts:1458`), hiding it in **Finished** instead of **Deferred**! | Reopening a punted block in `ScreenView` leaves the `.md` file behind; trashing a `.md` file in `DeferredView` leaves `itemStates = "deferred"` in SQLite. |

### 2. Additional Backlog Gaps
- **Dead tabs on `/deferred`:** `ScreenList.tsx:369` still renders `Active | Pending | All` tabs on `/deferred`, even though `ScreenList.tsx:194` ignores them (`isFinishedView={true}`), so clicking them does nothing.
- **No way to create a backlog item directly:** As `docs/roadmap.md` noted under 2.0 ("A backlog"), a ticket only exists once an agent posts a screen. You can't jot down a quick P1 idea in mAIstro's backlog and dispatch it later.
- **No revisit/snooze date:** Looking at real data in `palette.db`, on `s_mxpeaull_qm9l` (`Prod Webhooks Diagnosis`), you had to manually write `"Revisit Dec 23, 2026"` inside `notes` because there is no `revisitAt` / `snoozeUntil` field.
- **Stale `.md` discovery limit:** `store.listDeferredRoots()` (`src/store.ts:1705-1717`) only scans registered `workspaces` + the 200 most recent screens, so deferred `.md` files in older ad-hoc directories can silently vanish.

---

## Recommendations

### 1. Unify Everything into One **Backlog** View (SQLite as Source of Truth)
Stop splitting deferred work between SQLite screens and orphaned `.maistro/deferred/*.md` files:
- **Make SQLite the single source of truth** for both deferred screens (`status = "deferred"`) and deferred/punted items (either promoted into lightweight backlog records or displayed in a unified **Backlog** view).
- **Keep `.maistro/deferred/*.md` optional (export/sync only)** — or if you still want repo-local markdown files for git-adjacent context, keep them strictly synced on Reopen/Delete and surface them in a clearly visible tab (`Screens | Punted Items`) on `/backlog` immediately as a quick fix so nothing is orphaned.
- **Fix the auto-promotion bug (`src/store.ts:1458`):** If all tracked blocks on a screen are `"deferred"` (and none are `"done"`), promote the screen to `status = "deferred"`, **not** `"done"`.

### 2. Build Real Priority Backlog Management
Turn **Deferred → Backlog** into a genuinely usable prioritized queue:
- **Group by Priority by default:** Sections for **P0 (Urgent)**, **P1 (High)**, **P2 (Normal)**, **P3 (Low)**, and **Unprioritized** — with counts per group and collapsible headers.
- **Inline controls on every backlog row:**
  - Clickable **Priority pill** (`P0`–`P3`) to reprioritize without opening the item.
  - **Workspace filter** and **Priority filter** chips at the top (removing the broken `Active | Pending | All` tabs).
  - **Revisit / Snooze date** (optional `revisitAt` column on `screens`): e.g. `Tomorrow`, `Next Week`, `Pick Date` — when due, automatically resurfaces the item in **Inbox**.
  - **1-click "Promote to Inbox"** and **1-click "Dispatch to Agent"** (using the existing terminal adapters or clipboard fallback, instead of `DeferredView`'s copy-only button).
- **Quick-Add Backlog Item (`+ New Backlog Item`):** A minimal modal (Title, Workspace, Priority, Notes) that creates a `status: "deferred"` screen directly in SQLite so ideas and V2/V3 items can live in mAIstro without waiting for an agent to post them first.
