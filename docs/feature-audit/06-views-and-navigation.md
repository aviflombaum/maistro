# 06 — Views, Drawers & Navigation Audit

## What We Learned

### 1. Full Inventory of Views & Drawers Today
mAIstro currently renders **12 hardcoded static views** in the Sidebar `Views` section (always visible even when count is `0`), plus `Live Agents`, `Workspaces`, `Tags`, **4 right-hand drawers**, and **2 modals**:

| Sidebar View | Route | Live DB Count (non-archived) | Overlap / Friction |
| --- | --- | --- | --- |
| **Inbox** | `/inbox` | Active screens (`pending`, `shown`, `answered`, `review`) | Includes `review` and `answered` screens, overlapping with `To Review` and `Finished`. |
| **Starred** | `/starred` | 4 total (mostly archived/done) | Cross-cutting filter disguised as a top-level view; `Active` tab hides starred items on done/parked screens. |
| **In Progress** | `/in-progress` | Live working / `running` | Overlaps with `To Review` when a screen has mixed `running` + `review` items. |
| **Queued** | `/queued` | 0–2 | Only needed when terminal dispatch fails and falls back to queue; almost always `0`. |
| **To Review** | `/review` | 2 non-archived | Overlaps with `Inbox` and `In Progress`; confusing when review workflow isn't used. |
| **Waiting** | `/waiting` | 0 | Parked status #1; renders dead `Active \| Pending \| All` tabs. |
| **Filed** | `/filed` | 10 non-archived | Parked status #2 ("Done for now — kept for reference"); overlaps heavily with `Finished` and `Archived`; renders dead tabs. |
| **Deferred** | `/deferred` | 3 non-archived | Parked status #3; hides `DeferredView` (`.md` files) behind an unreachable `?tab=files` URL; renders dead tabs. |
| **Finished** | `/finished` | ~58 non-archived | Overlaps with `Filed` and `Archived`; renders dead tabs. |
| **Decisions** | `/decisions` | 261 rows | Distinct full-width log; useful, though search is weak until FTS5 lands. |
| **Stale / Superseded** | `/stale` | 34 non-archived (`superseded` + `dismissed`) | Mostly housekeeping (already has `Clear N stale` button in Inbox). |
| **Archived** | `/archived` | 66 | Orthogonal archive bucket; useful as a cold-storage view. |

**Drawers & Modals:**
- `ResearchDrawer` (`390px`) — 0 recorded dispatch jobs; duplicates ~80% of `ReviewDrawer`.
- `ReviewDrawer` (`390px`) — 0 recorded dispatch jobs; collides with `To Review`.
- `CreateSkillDrawer` (`380px`) — niche, always shown on every block.
- `ArtifactPreviewDrawer` (`520px`) — genuinely useful (61 screens have artifacts).
- `SweepDoneModal` — helpful housekeeping tool in Sidebar.
- `CommandPalette` (`⌘K`) — only indexes **4 of 12** views (`Inbox`, `Decisions`, `Stale`, `Archived`) and only the 15 most recent non-pending screens.
- macOS Menu Bar (`MaistroApp.swift:327-334`) — hardcodes **4** jumps (`Inbox`, `In Progress`, `To Review`, `Decisions`).

### 2. Concrete UI Bugs Found
- **Dead `Active | Pending | All` tabs on 4 views (`ScreenList.tsx:194` vs `:369`):** `Waiting`, `Filed`, `Deferred`, and `Finished` all pass `isFinishedView={true}` (which disables tab filtering at line 194), yet line 369 renders the tab bar anyway.
- **Orphaned `DeferredView` (`ui/app.tsx:139-145, 710-711`):** Unreachable without manually typing `/deferred?tab=files`.
- **Stage proliferation:** 10 `ScreenStatus` values (`pending`, `answered`, `shown`, `review`, `waiting`, `filed`, `deferred`, `done`, `superseded`, `dismissed`) plus `archivedAt` creates 3 separate "parked" buckets (`Waiting`, `Filed`, `Deferred`) and 3 separate "ended" buckets (`Finished`, `Stale/Superseded`, `Archived`).

---

## Recommendations

### 1. Trim Default Sidebar Views from 12 to 6 Core Views (Rest Configurable in Settings)
Ship a clean default sidebar that matches how work actually flows, while letting users toggle any extra view on/off in **Settings → Views**:

- **Default visible (Core 6):**
  1. **Inbox** (actionable `pending` / `shown` / `answered`)
  2. **In Progress** (includes `Queued` as a subtle pill/section when non-empty, instead of a permanently empty sidebar row!)
  3. **Backlog** (unified `Deferred` + Punted items, grouped by priority)
  4. **Finished** (`done` / `filed`)
  5. **Decisions** (decision & notes log)
  6. **Archived** (cold storage)
- **Optional / Toggleable in Settings (off by default or auto-hide when count = 0):**
  - `To Review` (tied to `features.reviewStage`)
  - `Waiting`
  - `Filed` (or fold into `Finished` / `Archived`)
  - `Queued` (auto-show only when `queuedCount > 0`, or merge into `In Progress`)
  - `Starred` (or convert into a filter chip inside `ScreenList`)
  - `Stale / Superseded` (mostly redundant with `Clear stale` + `Archived`)

### 2. Fix Immediate Navigation & List Bugs
- **Hide `Active | Pending | All` tabs** whenever `isFinishedView || isArchivedView || isStaleView` is true (`ScreenList.tsx:369`), and replace them on **Backlog** with priority/workspace filter chips.
- **Sync `CommandPalette` (`⌘K`) and macOS Status Menu** with the same enabled-views config as the Sidebar so you never see disabled views in the menu bar or miss enabled views in `⌘K`.
- **Add a `Priority` facet** to `ScreenList`'s filter popover (`Project`, `Priority`, `Tag`, `Session`).
- **Auto-hide empty secondary views option:** Add a single setting `"Hide empty secondary views"` so views like `Queued` or `Waiting` only appear in the sidebar when they actually have items (`count > 0`).
