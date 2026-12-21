# Roadmap

Last updated 2026-12-21, at mAIstro 1.6.0.

This file says what is planned and what is only being considered. The research behind it is in [research/v2-ideas](research/v2-ideas/README.md) and [feature-audit](feature-audit/README.md). Nothing in "Ambitions" is a commitment.

## The rule every item has to fit

mAIstro decides and remembers. It does not execute.

- **mAIstro owns** the ticket, the choice of harness, model and place to run, every approval, and the links between a ticket, its agent session, its pane and its pull requests.
- **Terminals own** the terminal: keyboard, rendering, scrollback.
- **Harnesses own** the session: running in the background, resuming, attaching.
- **GitHub owns** pull request state.

## Next: before 2.0

Small changes that ship in ordinary 1.x releases over the coming days and weeks. Each is useful alone.

| # | Change | Why | Status / Research |
| --- | --- | --- | --- |
| 1 | **Event log.** Record every stage change in a `screen_events` table. No UI. | Insights need it, and history cannot be rebuilt later. | **Shipped in 1.6.0** · [insights](research/v2-ideas/insights.md) |
| 2 | **Merge means done.** Read linked PRs with `gh`, mark the ticket done when they merge. | Nothing read GitHub before 1.6.0, so merged PRs stayed open. | **Shipped in 1.6.0** (CI/review chips next) · [PR loop](research/v2-ideas/pr-loop-and-actions.md) |
| 3 | **Search that works.** FTS5 over the whole ticket, in `GET /api/search` and Quick jump (`⌘K`). | Search previously only read decisions as one substring. | **Shipped in 1.6.0** · [recall](research/v2-ideas/search-and-recall.md) |
| 4 | **Reopen.** Open, Focus or Resume on any ticket, from the session id it already stores. | Finding a ticket is only half of getting back to the work. | Planned · [recall](research/v2-ideas/search-and-recall.md) |
| 5 | **Start a ticket in a terminal.** A "New agent" sheet for Ghostty, Rex and cmux. | First step toward managing agents from mAIstro. | Planned · [launching](research/v2-ideas/launching-agents.md) |

## Ambitions: considered for 2.0

The theme of 2.0 is moving from an inbox to the control plane for your agents. These are candidates, in rough order.

| Ambition | What it means | Research |
| --- | --- | --- |
| **Background runs** | Start a ticket with no terminal through the harness's own background mode, and attach it to a terminal later. | [launching](research/v2-ideas/launching-agents.md) |
| **Cloud, launch and track** | "Cloud" as one more place to run, through the harnesses' own cloud flags. The PR comes back through the PR loop. | [cloud](research/v2-ideas/cloud-dispatch.md) |
| **PR events in the inbox** | Failing checks and review comments arrive as inbox items, with a button that sends them to the agent. Preview links. | [PR loop](research/v2-ideas/pr-loop-and-actions.md) |
| **Merge button and GitHub sign-in** | Merge from the app, for the user only, with a confirmation. mAIstro's own GitHub authorization, with the token in the Keychain. | [PR loop](research/v2-ideas/pr-loop-and-actions.md), [GitHub sign-in](research/v2-ideas/byo-cloud-loopyard-and-github-auth.md) |
| **Recall by meaning** | On-device embeddings beside keyword search, and `maistro recall` so agents can read past decisions before asking again. | [recall](research/v2-ideas/search-and-recall.md) |
| **Week in review** | A Monday screen of what shipped and where things waited, then suggestions written by the user's own agent: draft a skill, add a rule, reprioritise. | [insights](research/v2-ideas/insights.md) |
| **A backlog** | A place for work nobody has started. Today a ticket exists only once an agent or the CLI posts a screen, so plans like this file live outside mAIstro. | none yet |

## Later: v3

| Ambition | What it means | Research |
| --- | --- | --- |
| **Bring your own cloud** | A runner on a machine in the user's own account, reached over SSH, so cloud agents can ask questions while the laptop sleeps. Then provider adapters that create and destroy machines. mAIstro hosts nothing and holds no keys. | [bring your own cloud](research/v2-ideas/byo-cloud-loopyard-and-github-auth.md) |
| **Other runners as places to run** | Adapters for tools that already run agents on other machines, such as Loopyard or cmux Cloud, beside the terminal adapters. | [bring your own cloud](research/v2-ideas/byo-cloud-loopyard-and-github-auth.md) |
| **Declared dev servers** | Each workspace declares its dev command and port, and mAIstro shows whether it is running. | [PR loop](research/v2-ideas/pr-loop-and-actions.md) |

## Decided against

| Not doing | Why |
| --- | --- |
| A terminal inside the mAIstro window (libghostty, or a PTY with xterm.js) | It would make mAIstro a terminal emulator competing with the apps it works with. |
| A hosted relay service | mAIstro would hold private repository content. |
| A rewrite in Rust or another language | Nothing is limited by the language. See [the assessment](research/v2-ideas/quick-wins-rewrite-and-audit.md). |
| A vector extension that needs a custom SQLite build | Not needed at this size. Plain comparison in code takes milliseconds. |
| A merge command agents can call | Merging stays a human action. |
| Scores, streaks or nagging in insights | A digest should inform, not grade. |
| Supporting macOS older than 26, Intel Macs or Linux desktops | The audience is developers on current Macs. Linux testing returns only if the v3 runner needs it. |
| An installer check for developer tools | The source install is for developers, who have them. |

## Questions to answer before building

- cmux 2.0 starts agents itself. Does mAIstro hand off to it or launch beside it? The cmux adapter has not been rechecked against 2.0.
- Can the packaged app's daemon use the user's `gh` login?
- Do background Claude Code sessions show up in Live Agents, which matches agents by terminal?
- Can a hosted cloud session run the `maistro` CLI at all?
- Which harnesses can resume a session by id?
