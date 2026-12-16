# `maistro` Component Reference

## Top-Level Spec Schema

```json
{
  "title": "Screen Heading",
  "subtitle": "Optional concise guidance line",
  "banner": "Optional highlighted callout banner",
  "workspace": "optional-override-slug",
  "tag": "optional-label",
  "model": "optional-model-name",
  "effort": "optional-effort-level",
  "harness": "optional-harness-name",
  "submitLabel": "Confirm & Proceed ⚡",
  "blocks": []
}
```

- **Provenance fields (`model`, `effort`, `harness`):** Optional top-level spec fields (or pass `--model`, `--effort`, `--harness`, `--session` CLI flags, which take precedence). Merged with auto-detected `cwd`, git repo/branch, and Ghostty / Rex / cmux terminal context so every inbox row shows where it came from.

### Shared Block Fields

Every block in `blocks[]` supports:

| Field | Type | Notes |
| --- | --- | --- |
| `kind` | string (required) | One of the 10 block kinds below |
| `id` | string (required) | Unique non-empty identifier (used as key in `decisions`, `checklists`, `comments`) |
| `title` | string | Block header |
| `badge` | string | Compact status pill |
| `tone` | `"info" \| "green" \| "amber" \| "red"` | Visual accent for badge/header |
| `summary` | string | Concise 1-line summary |
| `description` | string | Secondary explanatory text |
| `actionable` | boolean | Overrides default section: `task`, `choice`, `checklist`, `diff` default to `true` (**Tasks & Decisions**); `card`, `metrics`, `table`, `flow`, `code`, `compare` default to `false` (**Context & Findings**) |

---

## The 10 Block Kinds

### 1. `card` — Progressive-Disclosure Summary
```json
{
  "kind": "card",
  "id": "auth-check",
  "title": "GitHub Org Gate",
  "badge": "Verified",
  "tone": "green",
  "summary": "Enforces active org membership before issuing session cookie.",
  "file": "src/auth/github.ts:42-88",
  "details": "Expanded Markdown/text shown only when the user clicks to expand."
}
```

### 2. `task` — Actionable Work Item, Bug, or Fix
Defaults to `actionable: true` (**Tasks & Decisions**). Supports optional `title`, `badge`, `tone`, `summary`, `file`, `details`, and `priority` (`"p0" | "p1" | "p2" | "p3"`).
```json
{
  "kind": "task",
  "id": "fix-race",
  "title": "Guard concurrent token refresh",
  "priority": "p1",
  "badge": "Bug",
  "tone": "red",
  "summary": "Deduplicate in-flight refresh promises so parallel 401s don't revoke the new token.",
  "file": "src/auth/refresh.ts:31-58",
  "details": "Expanded Markdown/text shown only when the user clicks to expand."
}
```

### 3. `choice` — Single- or Multi-Select Decision
Returns selected `value` (string) or `string[]` (when `"multi": true`) under `decisions[id]`.
```json
{
  "kind": "choice",
  "id": "cache-layer",
  "title": "Cache Backend",
  "description": "Select one approach for session caching.",
  "multi": false,
  "options": [
    { "value": "kv", "label": "Cloudflare KV", "hint": "Global edge reads", "recommended": true },
    { "value": "do", "label": "Durable Objects", "hint": "Strong consistency", "selected": false }
  ]
}
```

### 4. `checklist` — Executable Plan Steps
Checked items represent tasks the user wants **executed** (not crossed off as done). Returns array of checked item `id`s under `checklists[id]`.
```json
{
  "kind": "checklist",
  "id": "rollout-steps",
  "title": "Rollout Plan",
  "items": [
    { "id": "mig", "label": "Run additive migration", "hint": "IF NOT EXISTS", "checked": true },
    { "id": "backfill", "label": "Backfill existing rows", "checked": true },
    { "id": "cleanup", "label": "Drop legacy column (follow-up PR)", "checked": false }
  ]
}
```

### 5. `flow` — Architecture Nodes and/or Mermaid Diagram
```json
{
  "kind": "flow",
  "id": "pipeline",
  "title": "Request Lifecycle",
  "nodes": [
    { "tag": "Edge", "tone": "green", "label": "Worker", "sub": "Auth + Routing" },
    { "tag": "Data", "tone": "info", "label": "SQLite", "sub": "WAL Ledger" }
  ],
  "mermaid": "flowchart LR\n  CLI -->|POST /api/screens| Daemon\n  Daemon -->|WS| Browser"
}
```

### 6. `diff` — Unified Diff Viewer (`@pierre/diffs`)
Supports click-to-comment on individual lines (`comments["<blockId>:L42"]`).
```json
{
  "kind": "diff",
  "id": "diff-store",
  "title": "Persist workspace slug",
  "path": "src/store.ts",
  "lang": "ts",
  "diff": "@@ -12,3 +12,4 @@\n export function save(s: Screen) {\n+  s.workspace = slugify(s.workspace);\n   db.insert(s);\n }"
}
```

### 7. `code` — Syntax-Highlighted Code Block
Supports optional `startLine` and line-level comments (`comments["<blockId>:L42"]`).
```json
{
  "kind": "code",
  "id": "sql-schema",
  "title": "Ledger Index",
  "path": "src/store.ts",
  "lang": "sql",
  "startLine": 18,
  "code": "CREATE INDEX IF NOT EXISTS idx_screens_ws ON screens(workspace, created_at DESC);"
}
```

### 8. `table` — Compact Comparison Matrix
```json
{
  "kind": "table",
  "id": "routes",
  "title": "API Surface",
  "columns": ["Endpoint", "Method", "Purpose"],
  "rows": [
    ["/api/screens", "POST", "Create screen & broadcast"],
    ["/api/decisions", "GET", "Search decision ledger"]
  ]
}
```

### 9. `metrics` — KPI / Audit Stat Strip
```json
{
  "kind": "metrics",
  "id": "audit-kpis",
  "title": "Test & Build Health",
  "items": [
    { "label": "Tests", "value": "42/42", "delta": "+6", "tone": "green", "hint": "0 skipped" },
    { "label": "Bundle", "value": "84 KB", "delta": "-12%", "tone": "info" },
    { "label": "Warnings", "value": "2", "tone": "amber", "hint": "Unused exports" }
  ]
}
```

### 10. `compare` — Side-by-Side Tradeoff Columns
```json
{
  "kind": "compare",
  "id": "arch-tradeoffs",
  "title": "Daemon Persistence Options",
  "columns": [
    {
      "title": "SQLite WAL",
      "badge": "Recommended",
      "tone": "green",
      "summary": "Single file, ACID, indexed queries",
      "points": ["Zero external processes", "Instant FTS/LIKE search", "Read-only CLI inspection"]
    },
    {
      "title": "JSON File",
      "badge": "Legacy",
      "tone": "amber",
      "summary": "In-memory array flushed to disk",
      "points": ["Capped at 40 screens", "No indexed search", "Rewrite-whole-file on every write"]
    }
  ]
}
```

---

## Response Shape & Comments

When the user clicks Submit (or triggers Execute / Execute Selected) on an `ask` screen, stdout receives JSON:

```json
{
  "screenId": "s_...",
  "workspace": "maistro",
  "action": "execute_selected",
  "selectedItems": ["auth-check", "diff-store"],
  "starredItems": ["auth-check"],
  "decisions": { "cache-layer": "kv" },
  "checklists": { "rollout-steps": ["mig", "backfill"] },
  "comments": {
    "auth-check": "Also log failed org checks to Sentry.",
    "diff-store:L13": "Normalize before validating length."
  },
  "note": "Looks good — ship after addressing the line comment."
}
```

- **`action`:** Optional trigger kind: `"submit"`, `"execute"`, or `"execute_selected"`.
- **`selectedItems` / `starredItems`:** Optional arrays of block/item IDs that the user selected for execution or starred in the UI.
- **Block-level comments:** keyed by `comments["<blockId>"]` (available on every block via `💬 Comment`).
- **Line-level comments:** keyed by `comments["<blockId>:L<lineNumber>"]` (e.g. `comments["diff-store:L42"]`) when the user clicks a line in `diff` or `code` blocks.

## Validating Specs Before Pushing

Run `maistro validate` to catch missing required fields, duplicate block IDs, or invalid tones/kinds before calling `ask`/`show`:

```bash
maistro validate spec.json
# or via stdin:
cat spec.json | maistro validate -
```

Returns `{ "ok": true, "blockCount": 3, "issues": [] }` (exit `0`) or `{ "ok": false, "blockCount": 3, "issues": [...] }` (exit `1`).
