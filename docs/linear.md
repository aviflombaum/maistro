# First-Class Linear Issues & Sub-Issues

`mAIstro` supports first-class **Linear issues** on whole screens and **sub-issues** on individual tasks or blocks — with zero Linear API keys or background sync loops required. Your coding agent uses whatever Linear CLI or MCP you already have configured and passes issue keys, URLs, titles, and states into mAIstro.

## How It Works

- **Screen-level issues (`!blockId`)** represent the parent Linear ticket for a mAIstro screen (e.g. `ENG-870`). They render as state-colored pills in the screen header strip alongside PRs and appear as compact key chips in `ScreenList`.
- **Subtask / block-level sub-issues (`blockId`)** attach directly to individual blocks (`task`, `choice`, `card`, etc.) without repeating the parent ticket on every row. When `parentIdentifier` is set, the pill displays a `↳` sub-issue indicator and parent tooltip.
- **Search, Export & Dispatch:** All linked Linear identifiers, titles, and URLs are indexed in SQLite FTS5 (`⌘K` search), included in `maistro export` Markdown, and passed into dispatched agent prompts (`formatExecutePrompt`) whenever you click **Execute** or **Execute Selected**.

## Linking Issues

### 1. From JSON Specs (`maistro ask` / `maistro show`)

Embed screen-level issues in `linearIssues` and block-level sub-issues directly on each block via `linearIssue` or `linearIssues`:

```json
{
  "title": "Grading & Portfolio Rollout",
  "linearIssues": [
    {
      "identifier": "ENG-870",
      "url": "https://linear.app/acme/issue/ENG-870/grading-rollout",
      "title": "Grading rollout",
      "state": "In Progress",
      "stateType": "started"
    }
  ],
  "blocks": [
    {
      "kind": "task",
      "id": "paste",
      "title": "Full paste and two formats",
      "linearIssue": {
        "identifier": "ENG-871",
        "parentIdentifier": "ENG-870",
        "state": "Todo",
        "stateType": "unstarted"
      }
    }
  ]
}
```

### 2. From the CLI

```bash
# Attach a screen-level issue (URL or bare key)
maistro linear add s_abc123 https://linear.app/acme/issue/ENG-870/grading-rollout \
  --title "Grading rollout" --status "In Progress" --state-type started

# Attach a sub-issue to a specific block
maistro linear add s_abc123 ENG-871 --block paste --parent ENG-870 --status "Todo" --state-type unstarted

# Remove by id, identifier, or URL
maistro linear remove s_abc123 ENG-871
```

You can also pass `--linear <urlOrKey>` (repeatable) directly on `ask`, `show`, `start`, `review`, `done`, `update`, `file`, `waiting`, and `defer` (with `--block <itemId>` when targeting a block).

### 3. From the UI

Click **Link Linear** in any screen header (or **Actions → Link Linear issue…**) to paste a Linear URL or bare key like `ENG-870` with an optional title.

## Settings (`⌘,`)

Configure Linear behavior in **Settings** (`⌘,`) or `~/.config/maistro/config.json`:

```json
{
  "linearWorkspace": "acme",
  "features": {
    "linear": true
  }
}
```

- **`features.linear`** (default `true`): Toggle **Linear Issues** in Settings. Turning it off hides the **Link Linear** button and menu item for users who don’t use Linear.
- **`linearWorkspace`** (optional): Set your Linear workspace slug (e.g. `acme`, or paste `https://linear.app/acme`). Any bare issue key linked without an explicit URL (like `ENG-870`) automatically resolves to `https://linear.app/acme/issue/ENG-870` in the UI and in dispatched agent prompts.
