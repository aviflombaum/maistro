# Search and recall: "I was working on something, find it and reopen it"

Written 2026-12-16 against mAIstro 1.4.0. Research only; nothing here is implemented.

Tags: **[local]** checked on this machine, **[src]** from a cited source, **[inf]** my inference.

## Short answer

- **Does SQLite have a vector database?** Not built in. There are add-ons: `sqlite-vec` is a loadable extension, and libSQL (Turso's fork) has vector columns natively. Neither works with mAIstro's SQLite today, because `bun:sqlite` on macOS uses Apple's system SQLite, which is built with `OMIT_LOAD_EXTENSION` [local]. Bun's fix is `Database.setCustomSQLite()` with a SQLite you ship yourself [src].
- **mAIstro doesn't need one.** At hundreds to tens of thousands of tickets, a plain loop over vectors stored as BLOBs takes milliseconds [inf]. The extension buys nothing at this size and costs a bundled dylib.
- **The bigger gap is keyword search, not vectors.** Today `maistro search` only looks inside decisions, and it matches the whole query as one substring. "update signing" returns nothing, and "sparkle" finds 1 of the 8 tickets that mention it [local]. FTS5 is already compiled into the SQLite mAIstro uses [local]. FTS5, plus recency and filters, plus a "reopen" action, would fix most of the problem.
- **Embeddings can stay on device.** Apple's `NLEmbedding.sentenceEmbedding` is free, built in, and gives 512 dimensions in about 3 ms per text [local]. Its quality is mediocre for technical text [local]. EmbeddingGemma (308M, runs through transformers.js, MLX or Ollama) is the quality upgrade [src].

## What exists today

| Surface | Where | What it searches | Gap |
| --- | --- | --- | --- |
| Quick jump (Cmd-K) | `ui/components/CommandPalette.tsx:31-46, 64, 131` | Client-side cmdk fuzzy match over title, workspace, status, tags and id. Pending tickets, workspaces, and the **15 most recent** non-pending tickets | Never sees older tickets or their body, notes, PRs or artifacts [local] |
| Decisions view | `ui/components/DecisionsView.tsx:52` → `GET /api/decisions` (`src/daemon.ts:3223`) | `store.searchDecisions` | Same as below |
| `maistro search <q>` | `bin/maistro.ts:1948` → same endpoint | `src/store.ts:1753`: `LOWER(col) LIKE '%q%'` over the decision's screen_title, label, value, block_id and workspace. Archived tickets are excluded | Only covers tickets that have decisions. Never reads `spec_json` (the body), notes, PRs or artifacts. Whole query is one substring, no ranking, no dates [local] |
| Indexes | `src/store.ts:757-761, 858-859` | B-tree on workspace, status, created/updated | No FTS table [local] |

What the ledger holds: `screens` has title, `spec_json` (body, average ~4 KB, max 15 KB), notes, `tags_json`, `prs_json`, `artifacts_json`, `provenance_json` (cwd, harness, model, sessionId, terminal and cmux ids), branch, and timestamps. Read-only on the live ledger (`~/.local/state/maistro/palette.db`, 1.2 MB): 136 screens from 2026-12-10 to 2026-12-16, 175 decisions, 10 workspaces. 114 screens carry a `sessionId`. Harness is antigravity 82, codex 31, claude 3, unset 20. 17 screens have PRs and 34 have artifacts [local]. At that rate a year is roughly 5-10k screens [inf].

What a vague-recall query needs and what's missing [inf]: words that don't appear verbatim ("signing" vs "Sparkle EdDSA appcast"), a time phrase ("last week"), and an implied "things I touched". Today's search handles none of these.

## Options, least to most work

### 1. Real keyword search over everything (small)

- **What the user sees:** Cmd-K searches all tickets, archived ones too, by title, body, notes, tags, PR titles and URLs, artifact paths, branch and workspace. Results are ranked, show a snippet with the match highlighted, and support quick filters (`ws:maistro`, `pr:42`, `is:archived`, `last week`). `maistro search` gets the same results.
- **Code:** An FTS5 table `screens_fts(title, body, notes, tags, prs, artifacts, workspace, branch)` with `tokenize='porter unicode61'`. FTS5 and that tokenizer work in Bun's system SQLite [local]. Keep it in sync from the store's write paths, or with triggers that flatten `spec_json` into text (a JS flatten on write is simpler). Add one backfill migration, a `GET /api/search` endpoint, and a server-backed Cmd-K group. Score = BM25 × a recency decay × a small boost for tickets I answered or commented on (`answered_at`, decisions rows). Parse the time words with a small rule table ("today", "yesterday", "last week", "in december"), not an LLM.
- **Size:** small (a few hundred lines).
- **Risks:** Synonyms and paraphrase still miss ("signing" doesn't match "notarize"). Porter stemming helps only with word forms. Body text is JSON, so the flatten has to skip keys and ids, or the noise drowns the signal.

### 2. Option 1 plus "reopen" that does something (small to medium)

- **What the user sees:** Each result offers **Open** (the screen), **Focus** (jump to the terminal pane if the agent is still alive), and **Resume** (`claude --resume <id>` or `codex resume <id>` in a new pane, using the launching-agents adapters).
- **Code:** Reuse the existing provenance (`sessionId`, cmux and terminal ids) and the Live Agents scan to decide which actions are available. Resume flags are verified: `claude -r/--resume [id or name, or search term]`, `claude --from-pr [number|url]`, `codex resume [SESSION_ID] [--last]` [local].
- **Size:** small if launching-agents step 2 has landed. Medium if not.
- **Risks:** Most current screens come from antigravity [local], and I did not check whether it has a resume command. Sessions get deleted or moved, so Resume must fail softly to Open.

### 3. Option 1 plus semantic search on device (medium)

- **What the user sees:** "that thing about update signing" finds the Sparkle ticket even with no shared words. There is no visible setting; it just ranks better.
- **Code:** An `embeddings(screen_id, model, dim, vec BLOB, text_hash)` table. Embed title + summary + notes (not the whole JSON) on write and in a backfill. Query: embed the query, compute cosine against every row in JS (`Float32Array`), take the top 50, fuse with the FTS top 50 by reciprocal rank fusion (`1/(60+rank)`), then apply recency and filters. RRF with k=60 is the standard pattern for FTS5 plus sqlite-vec [src: Willison/Garcia, Spanner docs]. No extension, no custom SQLite.
- **Where vectors come from (pick one, behind one `embed(texts)` interface):**
  - *Apple NLEmbedding* via the Swift app, served to the daemon over its existing local channel. Ships with the OS, no download. 512 dims, about 3 ms per text [local]. In my probe it ranked the right doc first, but only by a thin margin (distance 1.077 vs 1.180/1.208) [local]. Apple says to use it, not `NLContextualEmbedding`, for sentence similarity; contextual gives per-token vectors [src]. Good enough to start; weak on jargon [inf].
  - *EmbeddingGemma 308M* through transformers.js/ONNX in Bun (q8/q4; fp16 unsupported) or MLX in Swift. 768 dims, truncatable to 256 via Matryoshka, 2K context. Google's claim is that it's the best open multilingual model under 500M on MTEB [src]. A ~200-300 MB one-time download [inf]. This is the quality option.
  - *Ollama*, only if it's already installed: `POST /api/embed` with `embeddinggemma` or `nomic-embed-text` [src]. Zero bundling, but an optional dependency.
  - *Hosted API* (OpenAI, Voyage and others): opt-in only, off by default. It sends ticket text off the machine.
- **Size:** medium. The search code is small. Running the model (bundling, first-run download, background backfill, re-embedding when the model changes) is most of the work.
- **Risks:** Model drift (store `model` per row and re-embed on change). Bun plus onnxruntime-node packaging inside the signed app is unverified. If the model is slow, embedding on the write path slows down posting; queue it in the background instead [inf].

### 4. Recall across the agent's own trail (large)

- **What the user sees:** One box that also finds the Claude Code or Codex session where it happened, even with no ticket, plus linked PRs (titles and bodies via `gh`) and artifact files. A result like "Codex thread 'Sparkle feed signing', maistro repo, branch release-1.4, Dec 12 → Resume".
- **Code:** Read-only indexers, run on idle:
  - Claude: `~/.claude/projects/*/*.jsonl`. 1,040 files, 4.0 GB here. Records carry `sessionId`, `cwd`, `gitBranch`, `timestamp` and an `ai-title` line [local]. Index the title, the first user message and the cwd, never the full transcript.
  - Codex: `~/.codex/state_5.sqlite`, table `threads` with `title`, `cwd`, `git_branch`, `first_user_message`, `preview` and `updated_at_ms` [local]. This is an undocumented internal schema, and its version number is in the filename.
  - PRs via `gh` (see pr-loop doc); artifacts by path and name, with markdown bodies optional.
- **Size:** large, mostly from schema churn in other tools and from keeping indexes fresh.
- **Risks:** Codex/Claude internals change without notice. Size (6 GB of transcripts) means summaries only. Privacy surface grows: secrets pasted into transcripts would land in mAIstro's index [inf].

## Recommendation

Do **1 then 2** now. Together they answer "find it and reopen it" for every ticket, using only what's already in the binary. Then add **3 with Apple NLEmbedding** behind an `embed()` interface, and brute-force cosine in JS. Measure on real queries. If it misses jargon, swap in EmbeddingGemma without a schema change. Do **4 only for titles and metadata**, starting with Codex threads and Claude `ai-title`s matched to tickets by `sessionId`, which already sits on 114 of 136 screens [local].

Do not adopt sqlite-vec, sqlite-vss or libSQL:

- **sqlite-vss** is no longer maintained; its author moved to sqlite-vec [src].
- **sqlite-vec** is still pre-v1. Its latest is a 0.1.10 alpha with ANN indexes [src], and it needs a shipped custom SQLite on macOS [src][local].
- **libSQL** means swapping the database engine for a feature a 20-line loop provides [inf].

Revisit if the ledger passes roughly 100k embedded rows. At 768 floats that is about 300 MB to scan, and then an index starts to matter [inf].

No LLM step is needed for the query. The time phrases and filter tokens are rules. An LLM is only worth it later for "summarize what I was doing Tuesday", not for finding [inf].

## Where the line is

- **mAIstro indexes its own record** (tickets, decisions, notes, PR links) **and reads metadata from harnesses** (session id, title, cwd, branch). It does not copy or own full transcripts. The harness owns the session, as in the spikes README boundary.
- **Reopen = open, focus or resume through the harness CLI.** Never replay a transcript inside mAIstro.
- **Local by default.** Embeddings run on device. Any hosted embedding is an explicit opt-in per install, and indexed text never leaves the machine otherwise.
- **No screen or keystroke capture.** Rewind-style "record everything" is out. That product category was shut down when Meta acquired Limitless in Dec 2025 [src], and it would make mAIstro a surveillance tool rather than an inbox.

## Comparable tools (brief)

- **Linear** "Similar issues": embeddings plus pgvector, prototyped as blobs in the main store first [src]. That is the same blob-first path recommended here.
- **Claude Code**: `--resume` and `--from-pr` take a search term [local]. The search is per harness, with no ticket context. Third-party pickers (claude-resume, cchb, ccsession) add fuzzy search, which shows unmet demand [src].
- **Rectilinear** (a Linear mirror CLI): SQLite FTS5 + vectors + RRF [src]. It's a close template for option 3.
- **Raycast, Cursor**: not researched in depth. See Not verified.

## Blue sky (a year out)

Hit Cmd-K and type "the signing thing from last week". The top hit is the ticket, with the decision you made ("EdDSA, rotate yearly"), the merged PR, and the Codex thread that did it. One keystroke resumes that thread in the pane it used, with the ticket pinned beside it. A "Yesterday" lens rebuilds your day: tickets touched, decisions made, sessions run, PRs merged. Agents can ask too. `maistro recall "update signing"` gives an agent the past decisions and the reasons for them before it re-asks a question you already answered. All of it runs on device with a small model, in milliseconds.

## Prior art added after the spike: QMD

QMD is installed on the owner's Mac and is the closest prior art: hybrid BM25 and vector search with reranking over Markdown, one SQLite index, and an MCP server for agents [local: `qmd --help`, `qmd status`]. Two uses: read its design before building option 3, and as a zero-code stopgap, export tickets to Markdown and add the folder as a QMD collection.

## Not verified

- Whether Bun's `setCustomSQLite` with a bundled dylib works inside the signed and notarized app, and its effect on WAL and performance. Bun picks Apple's build partly for speed [src].
- Whether transformers.js and onnxruntime run under Bun in the packaged daemon. I did not install anything.
- EmbeddingGemma speed and memory on Apple silicon for short ticket text. Its quality vs NLEmbedding was not measured on real tickets.
- NLEmbedding language coverage beyond English, and whether its model changes across macOS updates. I saw `revision 1` [local].
- Whether antigravity has a resume command or session store that mAIstro could read.
- Whether the built-in `claude --resume` picker searches transcript contents or only titles.
- How Raycast and Cursor do history search. I found no sources in this pass.
- sqlite-vec release dates: the GitHub releases page did not show years.

## Sources

- sqlite-vec releases: https://github.com/asg017/sqlite-vec/releases · README: https://raw.githubusercontent.com/asg017/sqlite-vec/main/README.md
- sqlite-vss status: https://github.com/asg017/sqlite-vss/
- Bun `loadExtension` / `setCustomSQLite`: https://bun.com/reference/bun/sqlite/Database/loadExtension · https://bun.com/reference/bun/sqlite/Database/setCustomSQLite · https://bun.com/docs/api/sqlite
- libSQL vectors: https://docs.turso.tech/features/ai-and-embeddings · https://docs.turso.tech/guides/vector-search
- Hybrid FTS5 + vec with RRF: https://simonwillison.net/2024/Oct/4/hybrid-full-text-search-and-vector-search-with-sqlite/ · RRF k=60: https://docs.cloud.google.com/spanner/docs/hybrid-full-text-vector-search
- Apple: https://developer.apple.com/documentation/naturallanguage/nlembedding · https://developer.apple.com/documentation/naturallanguage/nlcontextualembedding · https://developer.apple.com/documentation/naturallanguage/finding-similarities-between-pieces-of-text
- EmbeddingGemma: https://developers.googleblog.com/en/introducing-embeddinggemma/ · https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX · https://huggingface.co/blog/embeddinggemma
- Ollama embed: https://docs.ollama.com/api/embed · https://docs.ollama.com/capabilities/embeddings
- Linear similar issues: https://linear.app/now/using-ai-to-detect-similar-issues · Rectilinear: https://docs.rs/crate/rectilinear/0.5.1/source/README.md
- Claude Code sessions: https://code.claude.com/docs/en/sessions · claude-resume: https://pypi.org/project/claude-resume/
- Limitless/Rewind shutdown: https://9to5mac.com/2025/12/05/rewind-limitless-meta-acquisition/ · https://www.techcrunch.com/2025/12/05/meta-acquires-ai-device-startup-limitless/
