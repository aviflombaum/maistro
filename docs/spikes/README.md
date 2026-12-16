# v2 ideas: research spike

Written 2026-12-16 against mAIstro 1.4.0. Research only; nothing here is implemented.

Seven docs:

| Question | Doc | Short answer |
| --- | --- | --- |
| Can a ticket be started from mAIstro, with a chosen harness, model and terminal, or in the background? | [launching-agents.md](launching-agents.md) | Yes. Into Ghostty, Rex or cmux is small work. In the background is medium, because Claude Code and Codex already run headless and can be attached later. |
| Can a merged PR file the ticket as done, and can PR actions run from mAIstro? | [pr-loop-and-actions.md](pr-loop-and-actions.md) | Yes. Today nothing reads GitHub at all. A `gh` poll that files the ticket on merge is small. A merge button is medium. |
| Can a ticket be worked on in a cloud environment? | [cloud-dispatch.md](cloud-dispatch.md) | Starting one is a single CLI flag. Getting mid-run questions back into a loopback-only inbox is the hard part. |
| How do I find something I worked on and reopen it? Does SQLite have a vector database? | [search-and-recall.md](search-and-recall.md) | Not built in, and no index is needed at this size. Search today is the real gap. Keyword search with SQLite's FTS5 is small work; on-device embeddings can follow. |
| Can mAIstro give daily and weekly insights that improve how I work? | [insights.md](insights.md) | Counts are possible today. Time in each stage is not, because the ledger overwrites status. An event log has to come first, since history cannot be backfilled. |
| Could people bring their own cloud? How does Loopyard overlap? Does mAIstro need GitHub sign-in? | [byo-cloud-loopyard-and-github-auth.md](byo-cloud-loopyard-and-github-auth.md) | Bring-your-own-cloud fits the boundary and is v3: a runner on a machine in the user's account, reached over SSH. Loopyard runs Claude agents; mAIstro records decisions, so they complement each other. GitHub sign-in is needed for the packaged app and remote machines, not for the first PR loop. |
| What can ship now without a 2.0? Is a rewrite in Rust worth it? Can other people use this today? | [quick-wins-rewrite-and-audit.md](quick-wins-rewrite-and-audit.md) | Five small wins, starting with merge-means-done. No rewrite: nothing is limited by the language. No credentials or secrets are involved, and the DMG and Homebrew installs work on clean machines. The curl source install needs Xcode Command Line Tools, which the audience already has. |

Each doc lists options from least to most work, a recommendation, where the line is, and what was not verified.

## The boundary

mAIstro should be the control plane and stay out of execution.

- **mAIstro owns the decision and the record.** The ticket, the choice of repo, harness, model and place to run, every approval, and the links between a ticket, its agent session, its pane and its pull requests.
- **Terminals own the terminal.** Ghostty, Rex and cmux keep the PTY, the rendering, the keyboard and the scrollback. mAIstro opens a pane, focuses it and sends text into it.
- **Harnesses own the session.** Claude Code and Codex already run in the background, list their sessions and reattach them in a terminal. mAIstro stores the session id and calls those commands.
- **GitHub owns pull request state.** mAIstro reads it and reflects it. It does not keep its own copy of the truth.

The line that should not be crossed is drawing a terminal inside the mAIstro window, through libghostty or a PTY with xterm.js. That is the point where mAIstro becomes a terminal emulator and starts competing with the three apps it works with. A read-only "peek" at a pane's last lines stays on the right side of the line.

So the answer to "did I just build a new kind of emulator" is no, as long as background runs go through the harness (`claude --bg`, `codex exec`) and anything interactive opens in a real terminal.

## Suggested order

0. **Event log.** A small `screen_events` table, before any insights UI. Every week without it is history that cannot be recovered.
1. **Merge means done, and a live PR chip.** Small, and it fixes something wrong today: six linked PRs show as open in the ledger although all are merged.
2. **Start a ticket in a terminal.** A "new agent" sheet: repo, harness, model, terminal. Each adapter gets a `launch()` method.
3. **Start a ticket in the background.** Claude Code first (`claude --bg`, `claude agents`, `claude attach`), then Codex.
4. **Start a ticket in the cloud, launch and track only.** `claude --cloud` and `codex exec --cloud` are the same sheet with one more "where" choice. The PR comes back through step 1.
5. **PR events as inbox items.** Failing checks and review comments arrive in the inbox, with a button that sends them to the agent.
6. **Merge button.** For the user only, in the app, with a confirmation. No merge command for agents in the CLI.
7. **Real search and reopen.** FTS5 over the whole ticket, then Open, Focus or Resume from a result. On-device embeddings after that.
8. **Week in review.** A Monday screen from plain SQL first. Model-written suggestions go out as a ticket to the user's own agent once about four weeks of events exist.

Later, and only if the need is real: a mAIstro daemon on a VM for cloud runs that can ask questions while the laptop sleeps, and declared dev servers per workspace.

Not recommended: an embedded terminal, a hosted relay service, guessing dev servers from open ports, a vector extension that needs a custom SQLite build, and scores or streaks in insights.

## Things to check before building

- cmux 2.0 now starts agents itself (`cmux agents chat new`), which overlaps with step 2, and the cmux adapter has not been rechecked against 2.0.
- Whether the packaged app's daemon can use the user's `gh` login.
- Whether a background `claude --bg` session shows up in the Live Agents scan, which matches agents by TTY.
- Whether a hosted cloud session can run the `maistro` CLI at all. If not, cloud runs cannot ask questions through mAIstro without the VM option.
