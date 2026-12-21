# 02 — Review Workflow Audit

## What We Learned

### 1. Why the Review Step Feels Confusing ("Approve & Done" vs. "Review")
The codebase currently conflates **two completely different workflows** under the word **"Review"**:

1. **Human Sign-off Stage (`To Review` / `Approve & Done`)**
   - Agents are instructed by `formatExecutePrompt` (`src/daemon.ts:939-943`) to call `maistro review <screenId> [itemId...]` by default when finishing code or plan changes.
   - `ScreenView.tsx` surfaces approval in **three inconsistent places**:
     - Header `"Actions"` dropdown (`ScreenView.tsx:1301-1344`): turns solid primary when `screen.status === "review"` and changes `"Mark Done"` to **`"Approve & Done"`** — *hidden inside a generic `"Actions"` menu*.
     - Block Line 1 clickable status pill (`ScreenView.tsx:2334-2395`): says **`"To Review · <time>"`** with tooltip `"Click to approve & mark Done"`.
     - Block Line 2 button (`ScreenView.tsx:2510-2535`): switches from `"Mark Done"` to **`"Approve Done"`**.
   - `ScreenList.tsx:725-734` bulk toolbar has a **`"Review"`** (`<Eye>`) button that sets `status: "review"`.

2. **AI Cross-Model Critique (`ReviewDrawer`)**
   - Every open block (including read-only `card`/`metrics` info blocks!) renders a **`"Review"`** (`<Scale>`) button on Line 2 (`ScreenView.tsx:2681-2697`).
   - Clicking it opens `ReviewDrawer.tsx` ("Cross-Model Review": pick `Codex` / `Claude` / `Gemini`, pick a lens, pick skills, click `"Request <Model> Review ⚡"`).

### 2. Concrete Bugs & Dead Ends Found in the Code
- **`ReviewDrawer` breaks the `To Review` workflow:** Submitting `ReviewDrawer` posts `action: "review"` to `POST /api/screens/:id/execute` (`src/daemon.ts:2482-2700`). That **does not** spawn the chosen reviewer directly — it sends a prompt back to the original coding agent's terminal and **overwrites `itemStates[blockId]` from `"review"` to `"running"`** (`src/daemon.ts:2553-2578`). That immediately demotes `screen.status` out of `"review"` (`src/store.ts:1468`), making the screen disappear from **To Review** and jump into **In Progress** (or **Queued** + clipboard copy if the original agent already exited).
- **Partial-review state split:** `isToReviewScreen` (`ui/app.tsx:81-86`) matches if *any* item is in `"review"`, while `store.ts:1452-1465` only promotes `screen.status = "review"` when *all* tracked items are `review | done | deferred`. As a result, a screen with 1 item in `review` and 1 item still open appears in **both** `To Review` and `In Progress`, and the header dropdown still says `"Mark Done"` instead of `"Approve & Done"`.
- **Manual `status: "review"` gets silently wiped:** If you manually move a screen to `To Review` and later mark any sub-item `done`, `src/store.ts:1468` sees `!hasReview` and silently demotes the screen back to `"answered"` / `"shown"`.
- **`maistro review <id>` without item IDs leaves blocks with no approve buttons:** `bin/maistro.ts:1807-1834` only transitions *existing* `running | queued` `itemStates` to `"review"`. If an agent worked from chat without calling `maistro start`, the screen is in `To Review` while individual blocks show neither a `To Review` pill nor an `"Approve Done"` button.
- **`ReviewDrawer` gaps:** Gemini has no `defaultSkill` (`ReviewDrawer.tsx:28`, `delegate-agy` is omitted from `reviewBoost`), and changing the reviewer model doesn't update the lens.
- **Old `review` screens can fall off the UI:** `listInboxScreens()` (`src/store.ts:1689-1701`) pins `status = 'pending'` beyond the 200-screen cap, but does **not** pin `status = 'review'`.
- **Real usage confirms low value today:** Across 179 screens, `dispatch_jobs` has **0** `ReviewDrawer` runs, and while agents pushed 134 blocks into `itemStates = "review"`, only 4 screens actually remain in `status = "review"`.

---

## Recommendations

### 1. Make the `To Review` Stage Optional (Feature Toggle in Settings)
- Add a **`reviewStage` setting** (and a separate **`aiReviewDrawer` setting**).
- **When `reviewStage` is OFF** (matching how you currently work):
  - Hide the `To Review` sidebar view and bulk `Review` button.
  - Have `formatExecutePrompt` (`src/daemon.ts:939-943`) instruct agents to call `maistro done <screenId>` directly instead of `maistro review`.
  - Treat any incoming `review` status/itemState from external scripts as normal active/ready items with a simple **Mark Done** button.

### 2. If/When `To Review` Is ON, Make Interaction Unmistakable
- **Surface a dedicated primary banner/button at the top of `ScreenView`** when `isToReviewScreen(screen)` is true — never bury `"Approve & Done"` inside a generic `"Actions"` dropdown:
  - Clear bar: **`Ready for Review`** with two explicit buttons: **`Approve & Complete`** (marks screen + review items `done`) and **`Request Changes`** (focuses comment/note input to send back to agent).
- **Standardize labels:** Use `"Approve"` (not `"Approve & Done"` in one place and `"Approve Done"` in another).
- **Fix state-machine bugs:**
  - Do not silently demote a manually-set `status: "review"` screen when editing an unrelated item.
  - Pin `status = 'review'` in `listInboxScreens()` just like `pending`.
  - Don't show a screen in both `In Progress` and `To Review` simultaneously (pick one primary stage or show clear sub-state).

### 3. Rename & Decouple `ReviewDrawer` (and Put Behind Settings)
- Rename the per-block AI drawer from `"Review"` to **`"AI Critique"`** (or **`"Second Opinion"`**) so it never collides with human sign-off.
- Hide it behind `features.aiReview` (off by default, or tucked into a block `⋯` menu when enabled).
- When invoked, do **not** overwrite `itemStates[id]` out of `"review"` — treat a critique request like a sidecar Q&A/comment thread or separate sub-job, and add `delegate-agy` as Gemini's default skill.
