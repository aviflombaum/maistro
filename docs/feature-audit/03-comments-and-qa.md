# 03 — Comments vs. Ask a Question Audit

## What We Learned

### 1. How Commenting & Q&A Work Today
There are currently **four** text-input surfaces for feedback, and two of them are jammed into the same control:

| Surface | Scope | Storage | Triggers Agent? |
| --- | --- | --- | --- |
| **Per-block `"Comment"` button → `<ItemThread>`** | Single block (`itemId`) | Typing auto-saves to `response_json.comments[blockId]` (600ms debounce + `onBlur`). Clicking **"Ask Question"** (`⇧↵`) **clears** `response_json.comments[blockId]` and appends a `ThreadMessage` to `item_threads_json[blockId]`. | **Yes, if you click "Ask Question" / press `⇧↵`**, calling `POST /api/screens/:id/ask-item` (waiter → live terminal → standalone `claude -p` / `codex exec`). |
| **Code/Diff line comments** | Single line (`blockId:L#`) | `response_json.comments["blockId:L#"]` | No — only sent on `Submit` / `Execute`. Disabled when `readOnly`. |
| **Persistent `"Notes"`** (`ScreenView.tsx:2917`) | Whole screen | `screens.notes` + indexed in `decisions` (`screen_note`) | No — never sent to agent. |
| **Sticky Dock `"Note"`** (`ScreenView.tsx:3102`) | Whole screen | `response_json.note` | Yes — sent with `Send to Agent` / `Execute`. |

### 2. Why This Feels Like "Comment Is Actually Ask a Question"
- Clicking the **`Comment`** button on a task opens `ItemThread.tsx`, whose primary action button is literally **`"Ask Question"`** (`⇧↵`) and whose placeholder reads `"Ask a question or leave a comment…"`.
- There is **no explicit "Save Comment" action** and **no visual distinction** between a saved passive comment (which will ride along when you click Execute / Send to Agent, or simply stay attached as a note on that task) and an active Q&A thread that immediately dispatches an LLM.
- Worse: if you type a comment on a task and then decide to ask a question, clicking **Ask Question** wipes `comments[blockId]` (`ScreenView.tsx:909-927`). Conversely, if you want to leave multiple timestamped comments or review notes on a single task without waking an agent, you can't — `comments[blockId]` is just one overwritten string!

### 3. Backend & Context Gaps Found
- **`itemThreads` are dropped on execution:** `formatExecutePrompt` (`src/daemon.ts:839-943`) includes `response.comments` and `response.note`, but **omits `screen.itemThreads`** (so answers you just got via inline Q&A aren't carried into the execution prompt) and **omits `screen.notes`**.
- **Passive `itemComments` aren't indexed in `decisions`:** `applyUpdateScreen` (`src/store.ts:1500-1519`) updates `response_json.comments` directly without updating the `decisions` table, so passive comments left on `show` or already-answered screens aren't searchable in `DecisionsView` or `maistro search`.
- **Dead patch field:** `ScreenUpdatePatch.itemThreads` (`src/types.ts:335`) is declared in types but ignored in `src/store.ts:applyUpdateScreen`.
- **Export gap:** `store.exportMarkdown()` (`src/store.ts:1814-1944`) exports `comments` and `notes`, but omits `itemThreads`.
- **Usage data:** Screen-level `notes` is used on **83 / 179 screens (46%)**, while `item_threads` is used on **18 / 179 screens (10%, 41 messages)** — showing strong demand for lightweight commenting/annotation without always triggering an agent.

---

## Recommendations

### 1. Clearly Separate **Item Comments** from **Ask Agent (Q&A)**
Give each task item a clean, unmistakable two-mode interaction instead of one overloaded composer:
- **Comment (passive, local-first, zero LLM cost):**
  - Clicking **Comment** (`C`) opens a lightweight comment box with a clear **"Save Comment"** (`⌘↵`) action (or auto-saved comment list) that attaches a persistent, timestamped note directly to that task item (`itemComments` or a unified `itemThreads` entry with `kind: "comment"`).
  - Supports leaving multiple comments on a task, editing/deleting them, and pasting screenshots — **never** triggers an agent or confirmation dialog.
  - Comments automatically flow into `formatExecutePrompt` when that task (or the screen) is executed, and are indexed in `decisions` / FTS5 search.
- **Ask Agent (active Q&A):**
  - Make **Ask Agent** an explicit secondary button (e.g., **`Ask Agent ↗`** next to **Save Comment**, or a separate **`Ask`** action on the task) so you never accidentally fire a standalone `claude -p` / `codex exec` call when you only meant to jot feedback.
  - Keep the live streaming `ThreadMessageBubble` UI for Q&A exchanges, and allow toggling `features.standaloneQA` in Settings.

### 2. Close the Context Loop
- Include recent `itemThreads` Q&A conclusions (or a concise summary of them) in `formatExecutePrompt` (`src/daemon.ts:839-943`) so when you ask a clarifying question on a task and then click **Execute**, the agent sees the Q&A answer too.
- Index `patch.itemComments` in `decisions` (and future FTS5 search) and include `itemThreads` in `exportMarkdown()`.
- Consider unifying the two screen-level note inputs (persistent `Notes` vs. Sticky Dock `note`) — see [04-task-vs-screen-parity.md](04-task-vs-screen-parity.md).
