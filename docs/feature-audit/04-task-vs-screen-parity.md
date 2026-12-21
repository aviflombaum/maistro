# 04 — Per-Task (Block) vs. Per-Item (Screen) Parity Audit

## What We Learned

### 1. The Parity Matrix
Today, **per-task (block) rows** inside `ScreenView.tsx` expose **11+ inline controls**, while **screen-level** controls are split across a crowded header (with duplicate status and note controls) and a `ScreenList` that has **zero** per-row quick actions:

| Capability | Per-Task (Block) in `ScreenView` | Per-Item (Screen) in `ScreenView` / `ScreenList` | Live DB Usage (179 screens / 825 blocks) | Assessment |
| --- | --- | --- | --- | --- |
| **Execute / Dispatch** | `Execute` button + checklist `Run` + Dock `Execute Selected` | Dock `Send to Agent` / `Execute All with Note` | 38 execute jobs | **Keep both** (core loop) |
| **Status / Lifecycle** | Pill-cycle (`running`→`review`→`done`→clear), `Mark Done`, `Reopen` | Header `Actions` dropdown **AND** 10-option `Status Select` + Bulk bar | 93 screens with `itemStates`; 179 screens | **Deduplicate** (too many ways to change status) |
| **Defer / Punt** | `Punt` → writes `.maistro/deferred/*.md` + sets `itemStates = deferred` (auto-promotes screen to `done`!) | `Defer to Backlog` → sets `status = deferred` (no `.md` file) | 3 deferred screens, 7 screens with deferred items, 1 `.md` file | **Unify** (currently split-brained) |
| **Priority (`P0`–`P3`)** | Per-block Priority `Select` | Screen Priority `Select` + Bulk menu | **Screen: 61** · **Block: 1** | **Keep on Screen; hide/demote on Block** |
| **Comment / Q&A** | `Comment` → `ItemThread` (passive + Ask Question) + `:L#` line comments | Persistent `Notes` **AND** Sticky Dock `note` (no screen Q&A) | **Notes: 83** · **Threads: 18** | **Split Comment vs Ask on Block; merge dual screen notes** |
| **Star** | `Star` icon (`S`) | Derived `/starred` sidebar view (cannot star a screen itself) | **4 screens** | **Demote / make optional** (or allow screen-level pinning) |
| **Actionable toggle** | `Move to Info` / `Make Task` | N/A | **4 screens** | **Move to `⋯` overflow menu** |
| **Research Drawer** | `Research` button on every block | None (cannot research whole screen) | **0 jobs** | **Hide behind Settings + `⋯` menu** |
| **Review Drawer** | `Review` button on every block | None (cannot review whole screen) | **0 jobs** | **Rename, hide behind Settings + `⋯` menu** |
| **Create Skill Drawer** | `Skill` button on every block | None (cannot create skill from screen) | Rarely used | **Hide behind Settings + `⋯` menu** |
| **Request Diff / Arch Diagram** | Backend supports `itemId`, UI never passes it | Header `Actions` menu (gated on `review`/`done`) | Low | **Keep screen-level only** (clean up unused `itemId` path) |
| **Artifacts & PRs** | Read-only PR badge (no copy/unlink, no attach UI) | Header strip with add, preview, open, reveal, copy, unlink | **Artifacts: 61** · **PRs: 27** | **Keep screen-level primary** (block badges as lightweight links) |
| **Attachments (Image paste)** | `itemAttachments[blockId]` | `itemAttachments["_note"]` (shared by both note boxes) | **0 screens** | **Keep lightweight inside Comment/Notes** |
| **Tags / Workspace / Rename / Archive** | None | Header + `ScreenList` bulk bar | **Tags: 138** | **Keep screen-level only** |
| **List Row Quick Actions** | N/A | **None** in `ScreenList.tsx` (only checkbox + link) | Every session | **Add hover quick-actions** (Done, Defer, Priority, Archive) |

### 2. Specific Redundancies & Clutter
1. **11+ controls per block row (`ScreenView.tsx:2269-2739`):** Checkbox, Star, PR badge, clickable `itemExec` pill, `Details`, `Execute`, `Mark Done`, `Comment`, `Priority`, `Punt`, `Move to Info`, `Research`, `Review`, `Skill` — most of which are used <2% of the time.
2. **Duplicate completion buttons on blocks:** Clicking the `itemExec` pill on Line 1 AND the `Mark Done` / `Approve Done` button on Line 2 do overlapping transitions.
3. **Duplicate status controls in `ScreenView` header:** Both the `Actions` dropdown (`Mark Done`, `Mark Waiting`, `File`, `Defer`, `Archive`) and the 10-value `Status Select` sit right next to each other.
4. **Dual screen note fields:** Persistent `Notes` (`screen.notes`, used 83 times) vs. Sticky Dock `note` (`response.note`), both sharing `_note` image attachments.
5. **Zero quick actions in `ScreenList`:** To mark a screen Done, Defer it, or change Priority from the list, you have to either click into the screen or check its box to summon the bulk toolbar.

---

## Recommendations

### 1. Declutter Per-Task (Block) Rows to 4 Primary Actions + `⋯` Menu
Keep only the high-frequency controls visible on each actionable block row:
- **Visible on row:** Checkbox (for batch execute), **`Execute`** (or `Done` toggle), **`Comment`** (passive comment), and **`Punt`** (defer to backlog).
- **Move to a compact `⋯` overflow menu on the block:** `Ask Agent (Q&A)`, `Set Priority`, `Star`, `Move to Info / Make Task`, and (only if enabled in Settings) `Research`, `AI Critique`, `Create Skill`.
- **Drop redundant Line 1 pill-clicking** (make the status badge purely informational; let the explicit button/menu drive state changes).

### 2. Strengthen Per-Item (Screen) Controls & Remove Duplicates
- **Add hover quick-actions to `ScreenList` rows** (and optional right-click context menu): `Done`, `Defer`, `Priority`, `Archive` — matching how Linear / Superhuman let you triage a list without opening every item.
- **Collapse `ScreenView` header status clutter:** Keep one clear primary action button (e.g., `Mark Done` or `Approve`) + a single `Status` dropdown (with `Waiting`, `Deferred`, `Filed`, `Done`, etc.) + a clean `⋯` menu (`Link Artifact`, `Archive`, `Copy Deep Link`, and optional `AI Critique`/`Research` at screen level when enabled).
- **Clarify or unify the two screen note boxes:**
  - Keep **Sticky Dock input** strictly labeled `"Message to agent…"` (ephemeral execution instruction sent with `Send / Execute`).
  - Keep **Notes** strictly as `"Scratchpad / Context"` (persistent, searchable).
- **Unify `Punt` and `Defer`** so deferring a task and deferring a screen land in the same Backlog model (see [05-deferred-punt-and-backlog.md](05-deferred-punt-and-backlog.md)).
