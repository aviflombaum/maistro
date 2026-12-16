# `maistro` Common Agent Patterns

Ready-to-use JSON recipes for the 4 most common workflows. Pipe directly into `maistro ask` (interactive gate) or `maistro show` (non-blocking display).

---

## 1. Architecture Decision Gate (`ask`)

Use when 1–3 design calls need the user's sign-off before coding. Pair a `compare` or `flow` block with `choice` blocks.

```json
{
  "title": "Architecture Calls — Worker Queue",
  "subtitle": "Pick options or leave inline comments before implementation.",
  "tag": "architecture",
  "submitLabel": "Lock Architecture ⚡",
  "blocks": [
    {
      "kind": "flow",
      "id": "topology",
      "title": "Proposed Pipeline",
      "nodes": [
        { "tag": "Ingest", "tone": "info", "label": "Webhook API", "sub": "Verify & enqueue" },
        { "tag": "Queue", "tone": "green", "label": "SQLite Jobs", "sub": "Retry + backoff" },
        { "tag": "Worker", "tone": "amber", "label": "Processor", "sub": "Idempotent handler" }
      ]
    },
    {
      "kind": "compare",
      "id": "queue-compare",
      "title": "Queue Tradeoffs",
      "columns": [
        {
          "title": "SQLite Job Table",
          "badge": "Recommended",
          "tone": "green",
          "points": ["Transactional with domain writes", "Zero extra infra"]
        },
        {
          "title": "External Redis",
          "badge": "Heavier",
          "tone": "amber",
          "points": ["High throughput", "Separate process & backup story"]
        }
      ]
    },
    {
      "kind": "choice",
      "id": "queue-backend",
      "title": "Job Queue Backend",
      "options": [
        { "value": "sqlite", "label": "SQLite Job Table", "hint": "Simple, transactional", "recommended": true },
        { "value": "redis", "label": "Redis Queue", "hint": "Dedicated broker" }
      ]
    }
  ]
}
```

---

## 2. Code / Diff Review (`ask`)

Use to review targeted changes with line-level commenting (`comments["<diffId>:L<line>"]`) and an approve/revise decision.

```json
{
  "title": "Diff Review — Auth Guard Fix",
  "subtitle": "Click any diff line to leave a line comment, then approve or request edits.",
  "tag": "review",
  "submitLabel": "Submit Review",
  "blocks": [
    {
      "kind": "card",
      "id": "summary",
      "title": "Root Cause & Fix",
      "badge": "Security",
      "tone": "amber",
      "summary": "Cron route skipped signature verification when header was empty.",
      "file": "src/auth/verifyCron.ts:14-29",
      "details": "Replaced truthy header check with constant-time compare against CRON_SECRET."
    },
    {
      "kind": "diff",
      "id": "diff-verify",
      "title": "src/auth/verifyCron.ts",
      "path": "src/auth/verifyCron.ts",
      "lang": "ts",
      "diff": "@@ -14,5 +14,6 @@\n export function verifyCron(req: Request): boolean {\n-  const sig = req.headers.get(\"x-cron-secret\");\n-  if (!sig) return true;\n-  return sig === process.env.CRON_SECRET;\n+  const sig = req.headers.get(\"x-cron-secret\") ?? \"\";\n+  const expected = process.env.CRON_SECRET ?? \"\";\n+  return Boolean(expected) && timingSafeEqual(sig, expected);\n }"
    },
    {
      "kind": "choice",
      "id": "verdict",
      "title": "Review Verdict",
      "options": [
        { "value": "approve", "label": "Approve & Commit", "recommended": true },
        { "value": "revise", "label": "Revise per comments" }
      ]
    }
  ]
}
```

---

## 3. Audit & Metrics Report (`show`)

Use for non-blocking status boards, health audits, or test/perf summaries.

```json
{
  "title": "Codebase Health Audit",
  "subtitle": "Automated check across 14 routes and 3 background jobs.",
  "tag": "audit",
  "blocks": [
    {
      "kind": "metrics",
      "id": "kpis",
      "title": "Summary",
      "items": [
        { "label": "Routes Checked", "value": "14", "tone": "info" },
        { "label": "Passing", "value": "12", "tone": "green" },
        { "label": "Warnings", "value": "2", "tone": "amber" },
        { "label": "Critical", "value": "0", "tone": "green" }
      ]
    },
    {
      "kind": "table",
      "id": "findings",
      "title": "Actionable Findings",
      "columns": ["Area", "Severity", "Finding", "Location"],
      "rows": [
        ["Webhooks", "Amber", "Missing retry-after header on 429", "src/webhooks/stripe.ts:48"],
        ["Metrics", "Amber", "Unbounded query without LIMIT", "src/reports/daily.ts:91"]
      ]
    }
  ]
}
```

---

## 4. Implementation Plan Approval (`ask`)

Use before starting multi-file work so the user can toggle scope items on/off via `checklist`.

```json
{
  "title": "Implementation Plan — Workspace Ledger",
  "subtitle": "Uncheck any step you want deferred, or comment on specifics.",
  "tag": "plan",
  "submitLabel": "Approve & Build ⚡",
  "blocks": [
    {
      "kind": "checklist",
      "id": "steps",
      "title": "Planned Steps",
      "items": [
        { "id": "schema", "label": "Add SQLite WAL store with workspaces & decisions tables", "checked": true },
        { "id": "api", "label": "Expose /api/workspaces, /api/screens, /api/decisions, /api/export", "checked": true },
        { "id": "cli", "label": "Add validate, history, get, wait, search, export subcommands", "checked": true },
        { "id": "fts", "label": "Add trigram fuzzy ranking (optional follow-up)", "checked": false }
      ]
    },
    {
      "kind": "choice",
      "id": "execution",
      "title": "Execution Mode",
      "options": [
        { "value": "now", "label": "Build checked steps now", "recommended": true },
        { "value": "refine", "label": "Revise plan first" }
      ]
    }
  ]
}
```
