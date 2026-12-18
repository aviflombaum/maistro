# `maistro` History, Triage & Crash Recovery

Every screen and answer is persisted in a local SQLite database (`~/.local/state/maistro/palette.db`) indexed by workspace, status, tags, persistent notes, delivery timestamp, and searchable decision entries.

---

## 1. Screen Lifecycle States & Persistent Notes

Each screen has one primary `status` plus an orthogonal `archived` flag:

| Status | Meaning |
| --- | --- |
| `pending` | Interactive `ask` screen awaiting the user's Submit (`pending*` in `history` = active CLI waiter connected; plain `pending` = disconnected) |
| `answered` | Interactive `ask` screen submitted (tracks `answeredAt` and `deliveredAt`) |
| `shown` | Non-blocking `show` visual board (audit, architecture flow, diff review) |
| `review` | Agent finished work and moved screen/item(s) to **To Review** for the user to inspect & approve |
| `waiting` | Delegated or waiting on someone else |
| `filed` | Done for now / kept for reference |
| `deferred` | Backlogged for later via `maistro defer` or the UI |
| `done` | Completed & approved (auto-promoted when all tracked items are `done`/`deferred`, or marked explicitly via `maistro done`) |
| `superseded` | Replaced by a newer screen (optionally linked via `supersededBy`) |
| `dismissed` | Stale, duplicate, or no-longer-needed ask closed without answering |

Item-level execution stages (`itemStates[itemId].state`): `queued` → `running` → `review` → `done` (plus `failed`, `deferred`).
Use `maistro review <screenId> [itemId...] --note "<summary>"` or `maistro done <screenId> [itemId...] --note "<summary>"` when finishing dispatched work.

- **`archived` (orthogonal):** Any screen can be archived/unarchived without losing its `status`. Archived screens are hidden from default views and `history` unless `--archived` is passed.
- **Persistent notes (`notes`):** Free-form Markdown/text notes attached to a screen (separate from the one-time submit `response.note`). Editable in the UI inspector or via `maistro update --note "..."`, and indexed in `maistro search`.

---

## 2. Querying Past Screens & Decisions

```bash
# List all workspaces with pending & undelivered counts
maistro workspaces

# Recent screens for a project or tag
maistro history --workspace my-app --limit 15
maistro history --tag auth --limit 10

# Filter by status or include archived
maistro history --status pending
maistro history --status dismissed --limit 20
maistro history --archived --limit 20

# Search past choices, checklist selections, comments, and persistent notes
maistro search "sqlite" --workspace maistro
maistro search "auth" --limit 10 --json
```

Pass `--json` to `workspaces`, `history`, `get`, or `search` for machine-readable output.

---

## 3. Triage & Updating Screens (`update`, `move`, `dismiss`)

Use the deterministic triage commands to clean up workspaces, tag screens, record follow-up notes, or close stale asks:

```bash
# Move legacy #general screens into a dedicated workspace
maistro move scr_abc123 scr_def456 --workspace my-app

# Mark stale or duplicate asks as dismissed in bulk
maistro dismiss scr_old1 scr_old2

# Prune all currently disconnected pending screens (no live CLI waiter)
maistro prune-stale
maistro prune-stale --workspace maistro --min-age-ms 60000 --json

# Mark an older ask as superseded by a newer screen
maistro update scr_old1 --status superseded --superseded-by scr_new2

# Rename, tag, and attach a persistent note
maistro update scr_new2 \
  --title "Pricing Config v2" \
  --add-tag pricing --add-tag q4 \
  --remove-tag draft \
  --note "Confirmed flat-rate cap with team."

# Archive or unarchive via update (or archive/unarchive shortcuts)
maistro update scr_old1 --archive
maistro archive scr_old1
maistro unarchive scr_old1
```

---

## 4. Recovering from a Timed-Out or Crashed Agent Session

If an agent's terminal command timed out or crashed while waiting on `maistro ask`, the user's answer is **never lost** — it stays stored in SQLite as `status = "answered"` with `deliveredAt = null` until retrieved.

### Step A: Check for undelivered answers or still-pending screens
```bash
maistro history --workspace <slug> --undelivered
maistro history --workspace <slug> --status pending
```

### Step B: Re-attach or fetch the answer
- **If the screen is still pending** (or you're not sure whether the user already submitted):
  ```bash
  maistro wait <screenId>
  ```
  `wait` checks the screen first: if already answered, it prints `{ screenId, workspace, ...response }` immediately and marks it delivered; if still pending, it attaches over WebSocket until the user clicks Submit.

- **If you want the full screen record + response and want to acknowledge delivery explicitly:**
  ```bash
  maistro get <screenId> --mark-delivered --json
  ```

---

## 5. Exporting Decisions to Markdown

Export a workspace's decision log directly into your repo's `docs/decisions.md` (or inspect on stdout):

```bash
maistro export --workspace <slug>
maistro export --workspace <slug> > docs/decisions.md
```

---

## 6. Direct Read-Only SQLite Inspection

For ad-hoc analytics or debugging, open the ledger in **read-only** mode so you never contend with the daemon's WAL writer:

```bash
sqlite3 -readonly ~/.local/state/maistro/palette.db ".tables"
sqlite3 -readonly ~/.local/state/maistro/palette.db \
  "SELECT id, workspace, status, title, datetime(created_at/1000, 'unixepoch', 'localtime') FROM screens ORDER BY created_at DESC LIMIT 10;"
```
