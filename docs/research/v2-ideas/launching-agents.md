# Spike: starting agents from mAIstro

Date: 2026-12-16. Research only, no code changed.

Each claim carries a tag: **[local]** means checked on this Mac (Ghostty 1.4.1, Rex 0.1.0-preview.25, cmux 2.0.0, Claude Code 2.1.350, codex-cli 0.178.0, Bun 1.4.5). **[src]** links the page it came from. **[inference]** is my own reading.

## Short answer

- **Starting an agent in an existing terminal is small work.** All three terminals now have one call that opens a tab or pane with a working directory and a command. mAIstro would add a `launch()` method to `TerminalAdapter` and a small table of harness commands, and nothing else moves. The new pane is then found by the same live-agent poll and claim flow that works today. [local, inference]
- **Running in the background with no terminal is medium work.** Both harnesses support the hard part themselves:
  - Claude Code has `claude --bg`, and `claude attach <id>` opens the session in a terminal later. [local]
  - Codex has `codex exec --json`, and `codex resume --include-non-interactive` picks the session up later in the full interactive UI. [local]
  - What mAIstro would own is a run record, a status view, and turning permission requests into inbox items.
- **A terminal inside mAIstro is the line.** That means a daemon-owned PTY rendered with xterm.js or ghostty-web, or libghostty inside the Swift app. Either way mAIstro becomes a terminal emulator, owning keyboard input, rendering, scrollback and keeping sessions alive. Ghostty, Rex and cmux already do that well. [inference]

## What each terminal offers today

| Terminal | Open a new tab or pane with cwd and command | Notes |
| --- | --- | --- |
| Ghostty | AppleScript `new window`, `new tab` and `split` take a `surface configuration` record. Its fields are `initial working directory`, `command`, `initial input`, `wait after command` and `environment variables`. [local: `sdef /Applications/Ghostty.app`] | See the Ghostty notes below the table. |
| Rex | `rex run [--split DIR] -c DIR --label TEXT --focus=false --json -- CMD...` (a new tab), `rex split ...` (a pane), `rex new LABEL -c DIR -- CMD` (a new session). [local: `rex run --help`] | See the Rex notes below the table. |
| cmux | `cmux workspace create --name N --cwd DIR -- argv...`, or `--worktree <name> --repo <path>`. `cmux workspace <sel> run -- argv`. [local: `cmux workspace --help`] | See the cmux notes below the table. |

**Ghostty notes**
- AppleScript is the scripting surface; the project calls it a preview. [src: https://ghostty.org/docs/features/applescript, https://ghostty.org/docs/install/release-notes/1-3-0]
- Avoid the CLI `-e` on macOS. It shows an "Allow Ghostty to Execute" dialog on every run. [src: https://github.com/ghostty-org/ghostty/discussions/10203]
- `command` replaces the shell. That can drop the PATH set in `.zshrc`. [src: https://ghostty.org/docs/config/reference, inference for AppleScript]

**Rex notes**
- `--interactive` reads `~/.zshrc`. [local]
- `--json` returns the session and block ids, which mAIstro would store. [local: `rex skill show`]
- `--autostart` defaults to true, so mAIstro must pass `--autostart=false` or it can start a server the user did not open. [local]

**cmux notes**
- cmux 2.0 also starts agents itself, over ACP:
  - `cmux agents chat new --harness H --model M --effort E --cwd DIR -- PROMPT`
  - `cmux acp new -m claude/opus -e high --worktree REPO --policy approve-edits -d`
  - [local: `cmux agents --help`, `cmux acp new --help`]
- These are chats run by cmux's own engine (acpmux), not a `claude` process in a terminal. [local]

## Options, least to most work

### A. Launch into a terminal you already use (size: small)

**What the user sees.** A "New agent" sheet. The user picks:
- the folder, with an optional new worktree
- the harness (Claude Code, Codex, Antigravity, OpenCode, pi) and the model and effort
- the first prompt, or "start on this ticket"
- the terminal (Ghostty, Rex or cmux, defaulting to the last one used), and whether to open it in front or in the background

A new tab appears in that terminal with the agent running. The card in mAIstro links to it at once, with the same Focus button screens have today.

**How it works.**
1. The daemon creates a `DispatchJob` with `dispatchedVia: "queued"` and a target harness. The record already has `targetHarness`, `targetWorkspaceId` and `targetSurfaceId` (`src/types.ts`). [local]
2. It builds the argv from a small harness table, for example `claude --model opus --name <ticket> "<prompt>"` or `codex -m gpt-5.5 "<prompt>"`.
3. It calls `adapter.launch({ cwd, argv, env: { MAISTRO_JOB_ID }, label, focus })`.
4. It writes the returned pane id onto the job. From there the existing paths take over: live-agent polling (`pollAllLiveAgents`), provenance (`detectTerminalProvenance`) and claim. [inference]

The first prompt can tell the agent to run `maistro claim <job>`, so the ticket and the session are linked by the same mechanism used today.

**Code changes.**
- `src/terminals/index.ts`
  - Add `launch(opts): TerminalActionResult & { target?: ResolvedTerminalTarget }` to `TerminalAdapter`.
  - Add a `launchInTerminal()` helper beside `dispatchTerminalPrompt`.
- `src/terminals/ghostty.ts`
  - Build an `osascript` call: `new tab` (or `new window`) `with configuration` set to `initial working directory`, `environment variables` and `initial input` (the command plus a newline).
  - Read back the new terminal's `id`.
  - Use `initial input` rather than `command` so the login shell and `.zshrc` load. [inference]
- `src/terminals/rex.ts`: `rex --autostart=false run -c DIR --interactive --label L --focus=false --json -- argv`.
- `src/terminals/cmux.ts`: `cmux --json workspace create --name L --cwd DIR -- argv`, or `--worktree`.
- New `src/harnesses.ts`
  - Per harness: binary, model flag, effort flag, permission-mode flag and how to pass a first prompt.
  - It is the counterpart to the process classifier in `src/terminals/tty.ts`.
- `src/daemon.ts`: a `POST /api/launch` route next to the job routes (around line 1357).
- `src/store.ts`: store launch fields on the job. A separate `launches` table is only needed if launches without a ticket should be tracked.
- `ui/`: the sheet itself, plus `TerminalProviderId` labels that already exist.
- `src/setup.ts`: `maistro doctor` checks that each harness binary resolves.
- `tests/`: argv and AppleScript builders as pure functions, in the style of `tests/ghostty.test.ts`.

**Risks.**
- Quoting long prompts through AppleScript and shells. Writing the prompt to a temp file and passing `@file` or `$(cat file)` is safer. [inference]
- PATH differences between the daemon's environment and the user's shell.
- Ghostty AppleScript is new and labelled a preview. Rex is a preview build.
- cmux moved to 2.0.0 with a much larger CLI, so the existing `src/terminals/cmux.ts` calls should be rechecked against it. [local version; compatibility not checked]
- Ghostty may ask for macOS Automation permission the first time. mAIstro already drives it with `osascript`, so the grant probably exists. [inference]

### A2. For cmux users, hand off to cmux's own agent chats (size: small, optional)

**What the user sees.** Picking cmux plus a harness starts a cmux agent chat rather than a terminal tab. It can run in a worktree, on another machine or on a Cloud VM. [local: `cmux chat --help`]

**Code changes.** A second launch path in `src/terminals/cmux.ts` that calls `cmux agents chat new ...` or `cmux acp new ... -d --json`.

**Risks.**
- These sessions are ACP chats, not a `claude` process on a TTY. mAIstro's TTY scan would not see them. Status would have to come from `cmux agents chat state/read` or `cmux agents events`. [local help, inference]
- It deepens dependence on cmux, which now overlaps with mAIstro's own goals. [inference]

### B. Run headless with no terminal, attach later (size: medium)

**What the user sees.** The same sheet, with "Background (no terminal)" as the target. The run card shows the following:
- state: starting, working, waiting on permission, done or failed
- the last assistant message
- files touched and cost or tokens, where the harness reports them

Permission requests arrive as ordinary mAIstro inbox items. An "Open in terminal" button reuses option A's `launch()` with the harness's resume command.

**Claude Code, two ways.**
1. **Let Claude own the process (preferred).** `claude --bg --name <ticket> --model M --permission-mode M "<prompt>"` returns an id. `claude agents --json` lists the background sessions, and `claude attach <id>` opens one in a terminal while it keeps running. [local: `claude --help`, `claude attach --help`, `claude agents --help`] mAIstro stores the id and polls `claude agents --json`, and the terminal button runs `claude attach <id>`. Process lifetime belongs to Claude Code, not mAIstro. [inference]
2. **Let the daemon own the process.** Use the Agent SDK in Bun (`@anthropic-ai/claude-agent-sdk`, `query()`), or `claude -p --output-format stream-json --input-format stream-json --session-id <uuid>`.
   - `canUseTool` and `--permission-prompt-tool` can route approvals into the mAIstro inbox. That fits mAIstro better than anything else here. [src: https://code.claude.com/docs/en/agent-sdk/typescript, https://code.claude.com/docs/en/headless]
   - `claude --resume <id>` works later in a terminal. [src: https://code.claude.com/docs/en/sessions]
   - Caveat: running the same session in two places at once can lose messages. mAIstro must stop the headless run before attaching, or use `--fork-session`. [src: same page]
   - Caveat: resume does not restore `--allowedTools`, `--mcp-config` or `--settings`. [src: same page]
   - Caveat: `-p` with no permission mode denies anything that would prompt. [src: https://code.claude.com/docs/en/headless]

**Codex.**
- `codex exec --json -C DIR -m MODEL -s workspace-write "<prompt>"` writes JSONL events: `thread.started`, `turn.*`, `item.*`. [local: `codex exec --help`; src: https://learn.chatgpt.com/docs/non-interactive-mode]
- Later, `codex resume --include-non-interactive <id>` opens it in the interactive interface. [local: `codex resume --help`]
- For live approvals, `codex app-server` speaks JSON-RPC (`thread/start`, `turn/start`, `item/commandExecution/requestApproval`). The CLI marks it experimental. [local; src: https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md]

**Code changes.**
- New `src/runners/claude.ts` and `src/runners/codex.ts`: start a run, parse events, map them to a small common shape.
- `src/store.ts`: a `runs` table (harness, session id, cwd, state, last message, job id) and a capped event log.
- `src/daemon.ts`: start and stop routes, plus supervision of child processes on daemon restart.
- `ui/`: run card and a short transcript view.
- Uses option A for "Open in terminal".

**Risks.**
- Scope creep into a full chat or transcript interface. Keep it to state, last message and approvals. [inference]
- Two event protocols to track, and both change often (the app-server is experimental).
- With daemon-owned processes (way 2), a daemon restart or update kills or orphans runs. `claude --bg` avoids this for Claude. Codex has no equivalent I found. [inference]
- Headless permission defaults are strict. Runs that stall silently need a visible "waiting on permission" state.

### C. Terminal inside the mAIstro window via a daemon PTY (size: medium to large)

**What the user sees.** A terminal tab inside mAIstro running the agent's own interface.

**How it works.**
- Bun 1.4.5 supports `Bun.spawn(cmd, { terminal: { cols, rows, data() } })`, and `proc.terminal.write/resize` stream bytes over the existing `/ws` socket. [local: ran `/bin/echo` under it; src: https://bun.sh/docs/api/spawn]
- The UI renders with xterm.js or ghostty-web. ghostty-web is Ghostty's parser in WASM with an xterm.js-compatible API. [src: https://github.com/coder/ghostty-web]

**Code changes.**
- New `src/pty.ts`.
- `/ws` message types in `src/daemon.ts`.
- A terminal component in `ui/`.
- Scrollback ring buffers so the view survives UI reloads.

**Risks.** This is where the terminal emulator starts:
- keyboard, IME and shortcuts inside WKWebView
- copy and paste, links, resize, themes, fonts
- sessions dying when the daemon restarts, unless tmux, dtach, Rex or cmux sit underneath [inference]

### D. libghostty inside the Swift app (size: large)

**What the user sees.** A native Ghostty-quality terminal pane in mAIstro.

**State of libghostty.**
- libghostty-vt 1.0 shipped on 2026-11-06 with a stable C ABI and semver. Users named in the announcement include JetBrains, Turborepo, OrbStack, ghostty-web and cmux. [src: https://mitchellh.com/writing/libghostty-1-0]
- libghostty-vt is the terminal-state and parsing layer only. Rendering, input and the AppKit view would still be yours to build. [src: https://mitchellh.com/writing/libghostty-is-coming]
- The full surface API that Ghostty's own macOS app uses (`ghostty.h`, GhosttyKit) was described as "not intended for general use". I found no stability promise for it. [src: same post]
- A community Swift package exists. [src: https://lakr233.github.io/libghostty-spm/]
- cmux embeds Ghostty this way and is GPL-3.0. Copying its approach means reading its code, not lifting it. [src: https://github.com/manaflow-ai/cmux]

**Code changes.** `macos/MaistroApp.swift` gains a split view hosting a Ghostty surface next to the WKWebView, plus Swift-side PTY ownership. The daemon would no longer own the session. [inference]

**Risks.** You maintain a terminal emulator, pinned to an unstable API, inside a Swift app that today is a thin WebView shell.

## How comparable tools do it

- **Claude Squad.** tmux session per agent, plus a git worktree, plus a TUI. [src: https://github.com/smtg-ai/claude-squad]
- **cmux.**
  - Embeds Ghostty for terminals. [src: https://github.com/manaflow-ai/cmux]
  - Version 2.0 adds its own ACP session engine with harness, model and policy flags, worktrees and remote machines. [local]
- **Zed.**
  - Runs external agents as separate processes over the Agent Client Protocol (JSON-RPC over stdio), shown as native threads.
  - Also has terminal threads for plain CLIs. [src: https://zed.dev/docs/ai/external-agents]
  - Claude and Codex reach it through ACP adapters (`claude-agent-acp`, built on the Agent SDK, and `codex-acp`). [src: https://agentclientprotocol.com/overview/agents]
- **Crystal, now Nimbalyst.** Used the Claude Code SDK plus node-pty in worktrees. [src: https://raw.githubusercontent.com/stravu/crystal/v0.3.4/CLAUDE.md]
- **Conductor, Vibe Kanban, Superset.** Workspace per task with a branch, a terminal and a diff view. Their pages do not say whether agents run headless. [src: https://www.conductor.build/docs/, https://github.com/BloopAI/vibe-kanban, https://superset.sh/compare/superset-vs-sculptor]
- **Sculptor.** Container per agent. [src: https://docs.imbue.com/core-concepts/core-concepts/agents]

**Pattern.** The tools split into two groups. One group owns a terminal (cmux, Claude Squad through tmux). The other runs a structured protocol (ACP, SDK) with its own transcript UI (Zed, Nimbalyst). None of the "inbox" or "board" tools I could check embeds a full terminal and also runs headless well. [inference]

## Recommendation

1. **Build A now.** It is small, it is what the owner already said he wants (start in Ghostty, Rex or cmux, manage from mAIstro), and it reuses every existing path. Add `launch()` to the adapter interface and a harness table in `src/harnesses.ts`, and link the new pane to a job through `maistro claim`.
2. **Then B, for Claude only, through `claude --bg` + `claude attach`.** Claude keeps the process alive, mAIstro keeps the record, and "Open in terminal" is one `launch()` call. Add Codex through `codex exec --json` + `codex resume --include-non-interactive` after that.
   - Move to the Agent SDK (B, way 2) only if live permission approvals from the inbox turn out to matter. That is the one thing it gives that `--bg` does not. [inference]
3. **Skip C and D.** For "what is it doing right now", offer a read-only peek instead of a terminal:
   - `rex capture` [local]
   - `cmux terminal <id> screen read` [local]
   - the harness's own event stream in option B
4. **Treat A2 (cmux agent chats) as an optional extra.** It is not the main path.

## Where the line is

**mAIstro owns intent and record:**
- which ticket, repo, worktree, harness, model, effort, permission policy and first prompt
- the ledger row linking ticket to job to harness session id to terminal pane
- approvals, status, last message, notifications
- the "open it" and "focus it" buttons

**Terminals own the live session:**
- the PTY
- rendering, keyboard input, scrollback and layout
- keeping interactive sessions alive across mAIstro restarts

**Harnesses own their own persistence:** `claude --bg`, resume ids, Codex rollouts.

**Rule of thumb.** If a feature needs mAIstro to handle keystrokes or draw terminal output, it belongs to the terminal. If it needs a decision, a record or an approval, it belongs to mAIstro. Read-only screen snapshots are on mAIstro's side of the line. Typing into a pane through `dispatch()` already is too, and stays.

## Not verified

- Whether Ghostty's AppleScript `command` field runs through a login shell. Whether `initial input` waits until the shell is ready. Whether the AppleScript returns the new terminal's id directly or needs a follow-up query.
- Whether Ghostty `+new-window` works on macOS. A search result says no (issue #12556); I did not open it.
- Any stability promise for Ghostty's full embedding API (`ghostty.h`/GhosttyKit). The Ghostty 1.4.0 notes and the libghostty 1.0 post also disagree on whether libghostty-vt was at 1.0.
- Whether the existing `src/terminals/cmux.ts` commands still behave the same on cmux 2.0.0.
- Whether mAIstro's TTY scan would see `claude --bg` sessions. They have no TTY until attached, so polling `claude agents --json` is probably needed. [inference]
- How `claude --bg` sessions behave across reboots and Claude Code updates.
- The `--input-format stream-json` message schema. The headless docs reference it without defining it.
- How Conductor, Vibe Kanban and Nimbalyst actually start agents (headless vs PTY).
- xterm.js or ghostty-web keyboard and IME behaviour inside WKWebView (option C).
- Nothing was launched. No windows, tabs or agents were opened; only `--help`, `sdef` and a one-line Bun PTY echo ran.
