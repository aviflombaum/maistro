# Spike: quick wins, a rewrite in another language, and a "can others use this" audit

Date: 2026-12-16, against mAIstro 1.4.0. Everything marked **[local]** was run or read on this Mac today.

## Quick wins without a 2.0

These fit in patch or minor releases, in this order. Each is useful alone.

| # | What | Why now | Size |
| --- | --- | --- | --- |
| 1 | **Installer checks for Xcode Command Line Tools** and says what to do | The curl install fails on a clean Mac today (see the audit below) | tiny |
| 2 | **Event log**: a `screen_events` row for every stage change | Insights need it and the history cannot be rebuilt later. No UI. | small |
| 3 | **Merge means done**: poll linked PRs with `gh`, file the ticket on merge, show CI and review state on the chip | Six linked PRs show as open today although all are merged | small |
| 4 | **Search that works**: FTS5 over the whole ticket in `maistro search` and Cmd-K | "sparkle" finds 1 of the 8 tickets that mention it | small |
| 5 | **Reopen**: Open, Focus or Resume buttons on a ticket, using the stored session id | 114 of 136 tickets already store one | small |
| 6 | **Start a ticket in a terminal**: the "New agent" sheet for Ghostty, Rex and cmux | First step of the control plane, reuses the claim flow | small to medium |

If only one happens this week, make it 3. It removes a manual step done several times a day. Items 1 and 2 are cheap enough to ride along with it.

A zero-code version of item 4 exists today: QMD is installed on this Mac and already does hybrid keyword, vector and reranked search over Markdown, with its index in SQLite. mAIstro can export tickets as Markdown, so a `qmd collection add` on an export folder gives meaning-based recall before mAIstro has any of its own. [local: `qmd --help`, `qmd status`] QMD is also the closest prior art for the indexing design in [search-and-recall.md](search-and-recall.md): one SQLite file, BM25 and vectors combined, chunking, and an MCP server so agents can search too.

## Is there a benefit to rewriting in Rust (or anything else)?

Short answer: no. Nothing mAIstro does is limited by its language, and a rewrite would cost months for no change a user could see.

Measured on this Mac today [local]:

| | Value |
| --- | --- |
| Daemon memory (Bun) | 66 MB |
| App memory (Swift and WKWebView) | 75 MB |
| Daemon response to `/api/status` | under 1 ms |
| Download size | 90 MB DMG, almost all of it the bundled Bun runtime |
| Code | about 11,000 lines of TypeScript in the daemon and CLI, 12,000 in the UI, 1,100 of Swift |

What a Rust daemon would change:

- **Performance:** nothing noticeable. The daemon waits on SQLite, a WebSocket and terminal CLIs. Responses are already under a millisecond.
- **Memory and size:** real but small gains. Roughly 66 MB down to perhaps 15 MB of memory, and a 90 MB download down to perhaps 15 to 20 MB. [inference]
- **Complexity:** worse. Today the daemon, the CLI, the UI and the spec validation share one language and one set of types. A Rust daemon splits that, and the block schema would have to be kept in step across two languages.
- **Maintainability:** worse for this project. Agents and contributors iterate faster on TypeScript, and the test suite runs in 11 seconds.
- **Risk:** a rewrite of the ledger and dispatch code re-opens bugs that the durability tests have already closed.

Where another language would be the right call, later and narrowly:

- A remote runner for v3 that must be one small static binary on Linux. Bun can already compile a single executable, so even this is not forced.
- On-device embeddings through Apple's frameworks, which belong in the existing Swift app, not in a new language.

The 90 MB download is the one cost worth watching. If it ever matters, look at what is bundled before looking at languages.

## Can other people use this right now? Does anything need Avi's GitHub credentials?

**No credentials of yours are involved anywhere, and nothing secret is in the repository.**

| Check | Result |
| --- | --- |
| Repository visibility | `maistro` and `homebrew-tap` are public. `maistro-site` is private, which is fine: the site is served from Cloudflare. [local] |
| Secrets in the code and full git history | `gitleaks` scanned all 25 commits: no leaks. A second pattern search for tokens and private keys found nothing. [local] |
| GitHub use in shipped code | None. The daemon, CLI, UI, app and installer never call `gh` or the GitHub API and read no GitHub token. [local] |
| Update signing | Only the public Sparkle key is in the repo. The private key is in your Keychain and was never sent to CI. [local] |
| Downloads | The DMG, checksums and update feed download with no login. [local] |
| Personal details in the repo | Your home folder path appears in two test fixtures (`tests/ghostty.test.ts`, `tests/rex.test.ts`). Harmless, but worth replacing with a neutral path. The user's display name comes from their own config, defaulting to "You". [local] |

**Does it install for someone who is not you?** Three install paths, tested on machines with no GitHub login:

| Path | Tested how | Result |
| --- | --- | --- |
| DMG | Fresh macOS 26 VM account, 1.4.0, including setup and the ledger recovery test | Works [local] |
| Homebrew | GitHub's clean `macos-26` runner: install, reinstall, uninstall | Works [local: tap CI] |
| `curl … install.sh \| bash` | Fresh macOS 26 VM with no developer tools | **Fails.** It installs Bun, then `git clone` hits macOS's "no developer tools" stub and the install stops with no clear message. [local] |

The curl path needs the Xcode Command Line Tools for `git` and for building the app, and the README says so, but the installer does not check and the site's install card only says "Needs Bun". Fix: have the installer run `xcode-select -p` first and stop with one clear line (`xcode-select --install`), and add the requirement to the site's install card. The DMG is already the primary download, so new users are mostly not affected.

Not tested by anyone yet: a real person downloading the DMG in a browser and getting past Gatekeeper's first-launch warning (the build is not notarized), and a Sparkle update between two installed versions. Those are the two things to ask a friend to try.

A separate note for people who are not you: a user with none of Ghostty, Rex or cmux gets the inbox but no live agents or dispatch. The installer warns about this. [local]
