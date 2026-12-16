# Spike: closing the PR loop and PR actions in mAIstro

Date: 2026-12-16. Research only, nothing implemented.
Tags: **[local]** verified on this Mac or in the code, **[src]** from a cited source, **[inf]** my inference.

## Short answer

- Today nothing closes the loop. A linked PR is a link with a status the agent typed (`open` by default). The daemon never asks GitHub about it and nothing moves a screen when a PR merges [local].
- The ledger proves the gap: all 6 PRs stored as `open` are in fact `MERGED` on GitHub (#10, #12, #16 in maistro, #3 in maistro-site, #1 in homebrew-tap, #269 in enrollment-desk) [local].
- Smallest fix: a daemon timer that runs `gh` for every linked PR that is still `open`/`draft`, writes the real state back, and moves the screen to **Done** once every PR on it is merged. One file of logic plus tests. Size: small [inf].
- `gh` 2.107 on this Mac already has a preview `gh event listen` command that pushes PR merge, review, check and conflict events with no webhook server, and the account is enabled for it (one live subscription exists) [local]. That makes "instant" possible later without a tunnel, with polling as the fallback.
- After that, in order: live PR chip (state, CI, review), inbox items for failing CI and new review comments with an "Ask the agent to fix" button, preview links from GitHub deployments, a guarded Merge button for the user only, then dev-server status.
- No earlier "closing the loop" doc exists. The nearest is an archived gap brief about review handoffs (see below).

## Earlier research found

- `git log --all -- docs` in the maistro repo: only distribution, Homebrew and terminal docs. No PR-loop doc [local].
- `/Users/avi/Development/code/Ai/avi-ai` (`docs/`, `plans/`) and `/Users/avi/Development/code/AI/plans`: nothing on PRs or closing the loop [local].
- `maistro search` for "close the loop", "merged PR", "pull request", "dev server": no hits [local].
- Closest thing: `/Users/avi/Development/code/AI/maistro-archive.bak/docs/review-handoff-and-next-action-gap.md` (2026-12-15). It asks for a structured review handoff: PR URL and state, preview URL (Vercel, Cloudflare or local), verify steps, a "Next for Avi" callout, Open PR / Open Preview / Mark Done buttons. It does not cover merge detection, CI or comments. Its PR fields were partly built since (`--pr`, PR chips); preview and next-action were not [local]. The same folder has `related-screens-and-linked-issues-note.md` (screen links, not PRs).

## What exists today

- Data: `PrRef { id, url, title?, number?, repo?, status?, blockId?, addedBy?, createdAt }`, `PrStatus = open|draft|merged|closed` (`src/types.ts:235-247`). Stored as JSON in `prs_json` on the screen row (`src/store.ts:488`, `:1090`, `:1531`) [local].
- Parsing: `parsePrUrlMeta` takes owner/repo/number from GitHub and GitLab URLs; `normalizePrInput` defaults status to `open`; `mergePrs` de-dupes by URL plus block (`src/store.ts:310-386`) [local].
- Writes: `maistro pr add|remove`, `--pr` on `ask/show/review/done/update` (`bin/maistro.ts:275-281`, `:1546-1568`); patch fields `prs`, `addPrs`, `removePrIds` (`src/store.ts:1357-1368`) [local].
- UI: header "PRs" chips coloured by status, per-item chips that inherit the screen PR (`ui/components/ScreenView.tsx:1133-1160`, `:1860-1905`, `:2288-2305`); a PR count badge and search over PR URL/title in the list (`ui/components/ScreenList.tsx:217`, `:1016-1022`) [local].
- No `gh` calls anywhere in `src/` [local]. The only timers are lease sweeps and cmux live-agent polling (`src/daemon.ts:1050-1082`) [local].
- Useful for later: screens carry `repoPath`, `branch` and `provenance.cwd` (`src/types.ts:301-302`), and dispatch already spawns into the agent's pane with a fixed PATH that includes `/opt/homebrew/bin` (`src/daemon.ts:231`, `:278`) [local]. Screen statuses include `done` and `filed` (`src/types.ts:263-272`) [local].
- Habit observed: PR screens end as `filed` by hand, even when merged [local].

## GitHub side: what `gh` gives locally

- `gh pr view --json` fields include `state`, `mergedAt`, `mergeCommit`, `closedAt`, `isDraft`, `reviewDecision`, `mergeStateStatus`, `mergeable`, `statusCheckRollup`, `reviews`, `latestReviews`, `comments`, `headRefName`, `headRefOid`, `autoMergeRequest` [local, `gh pr view --help`]. Tried on maistro#10: `state: MERGED`, `mergedAt`, merge commit `6db842e`, five check runs with `conclusion` and `detailsUrl` [local].
- `gh pr checks --json/--watch/--required` [local]. `gh run rerun <run-id> --failed` re-runs only failed jobs [local, help text]; the REST "re-run a job" endpoint needs Actions write [src: https://docs.github.com/en/rest/actions/workflow-runs].
- `gh pr merge` has `--merge|--squash|--rebase`, `--auto`, `--delete-branch`, `--admin`, and `--match-head-commit SHA` (refuses if the head moved) [local].
- Review threads and their resolved state are GraphQL only: `reviewThreads { isResolved }`, mutations `resolveReviewThread` / `unresolveReviewThread` [src: https://docs.github.com/en/graphql/reference/pulls]. Query worked via `gh api graphql` [local].
- Preview URLs: GitHub deployment statuses carry `environment_url` and `log_url` [src: https://docs.github.com/en/rest/deployments/statuses]. Vercel's GitHub app writes to the Deployments API and also comments the preview URL [src: https://vercel.com/docs/git/vercel-for-github]. That Vercel fills `environment_url` with the preview is my inference, not confirmed. maistro itself has 0 deployments [local].
- Events without a server: `gh event listen --resource <PR url> --event …` prints CloudEvents for `pull_request.state.changed` (merged/closed/reopened/draft), `review.submitted`, `head.changed`, `merge_conflict`, `check_suite.status.changed`. Preview feature; subscriptions expire after 24 h; an account has a limited number; no replay while disconnected; events can repeat, so re-read state after each [local, `gh event listen --help`]. `gh event subscription list` shows one live subscription on this account [local].
- Webhooks need a public URL. smee.io relays to localhost but is for development only and unauthenticated [src: https://docs.github.com/en/webhooks/testing-webhooks]. A Cloudflare tunnel works but is a server to keep up [inf]. Neither suits a local-only app.
- Rate limits: 5,000/h for REST core and for GraphQL; this account used 52 and 16 [local, `gh api rate_limit`]. A conditional request that returns 304 does not count, when authorised, and ETags are per token [src: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api, https://github.com/github/docs/issues/34689]. Volume here is tiny: 79 screens, 7 with PRs, 12 PRs total [local]. One GraphQL query with aliases can read every open PR at once [inf].

## Proposed capabilities, least work first

### 1. Merge means done (small)
- User sees: PR chip turns purple "merged" on its own; the screen moves to Done with a note "PR #12 merged 14:02"; an undo via the existing stage menu.
- Code: new `src/github.ts` with `refreshPrs(screens)`: collect PRs with status `open|draft` on screens not `done|dismissed|superseded`, one `gh api graphql` call (aliases per PR: `state isDraft mergedAt closedAt title`), write back through the existing store patch. A daemon timer: every 2 min while the UI is connected, every 10 min otherwise, plus on demand when a screen opens. Skip quietly if `gh` is missing or not logged in [inf].
- Rules [inf]:
  - Several PRs: Done only when every linked PR is `merged` or `closed`, and at least one merged. Same as Linear, which waits for all linked PRs [src: https://linear.app/docs/github].
  - Item-level PRs (`blockId`): mark that item `done`; the screen follows only when its own rule holds.
  - Closed without merge: update the chip, do not finish the screen; put it back in the Inbox with "PR #N closed without merging".
  - Reopened: chip back to open; leave the stage alone.
  - Revert: GitHub has no "reverted" state; a revert is a new PR. Leave the screen Done. Optional later: if a newly linked PR's title starts "Revert", link it to the original screen.
  - Only move forward from Inbox/Queued/In Progress/To Review/Waiting/Filed. Never touch `dismissed`/`superseded`.
  - One-time backfill on first run fixes the 6 stale chips.
- Choose `done` over `filed`: the owner said "filed as done", and `done` is the stage that means finished [inf]. Make the target a setting if he prefers Filed.
- Risks: `gh` auth missing in the packaged app's environment; a screen that linked an unrelated PR "for reference" closes early (mitigate: only auto-close for PRs with `addedBy` agent/cli, or add `--no-close`).

### 2. Live PR chip (small)
- User sees: chip shows state, CI dot (pass/fail/running), review decision, conflict warning; hover lists checks with links.
- Code: extend the same query with `statusCheckRollup`, `reviewDecision`, `mergeStateStatus`, `headRefOid`; add optional fields to `PrRef`; render in the two chip spots in `ScreenView.tsx`.
- Risk: more GraphQL cost per poll (still far under the limit) [inf].

### 3. PR events become inbox items, fixing is one click (medium)
- User sees: the screen returns to Inbox with a red "CI failed: test-linux" or "3 new review comments from X". Buttons: **Ask agent to fix**, **Re-run failed**, **Open on GitHub**, **Ignore**.
- Code: diff new vs stored state (new failing check, new review or unresolved thread count up); write a thread message on the screen; "Ask agent to fix" builds a prompt (failing check names and log URLs, or comment bodies with file:line) and sends it through the existing dispatch path to the pane in `provenance`.
- Automatic vs button: noticing and surfacing is automatic; sending work to an agent is a button, because comments may be wrong, already handled, or need the user's call [inf]. Copilot also acts only on comments from people with write access and suggests batching [src: https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/review-copilot-prs]. Offer a per-workspace "auto-send CI failures" opt-in later.
- Risk: noisy bots (Vercel, Graphite, review bots). Filter by author type and collapse bot comments.

### 4. Preview link (small to medium)
- User sees: "Open preview" next to the PR chip.
- Code: read the latest deployment for the PR head SHA (`gh api repos/{o}/{r}/deployments?sha=…` then `/statuses`), take `environment_url`; fall back to scraping the Vercel/Netlify/Cloudflare bot comment for a URL; let the agent pass `--preview <url>` (the archived handoff brief's idea).
- Risk: providers differ; preview URLs behind Vercel auth open to a login page [inf].

### 5. Event push instead of polling (medium)
- User sees: merges and failures appear in seconds.
- Code: one `gh event listen --follow` child per watched PR (or one subscription per PR, re-created every 24 h), handled like the existing `cmux events` child (`src/daemon.ts:1008-1040`). On each event, re-read state with the step 1 query. Keep polling as the fallback.
- Risk: preview feature, subscription limit, no replay after sleep. Poll on wake anyway [local help text, inf].

### 6. Merge button (medium)
- User sees: **Merge** on the PR chip, enabled only when checks pass, no conflicts, review not "changes requested"; a confirm sheet showing method, title, checks, and "delete branch".
- Code: `POST /api/prs/merge` in the daemon calling `gh pr merge <url> --squash|--merge|--rebase --match-head-commit <sha shown to user> [--delete-branch]`; method defaults to the one the repo allows (read via `gh repo view --json squashMergeAllowed,…`). Success triggers step 1, so the screen goes Done.
- Guards: `--match-head-commit` so a push after you looked blocks the merge [local]; never pass `--admin`; offer `--auto` as "Merge when green".
- Agents: do not add a merge command to the `maistro` CLI and reject the endpoint unless it comes from the UI with a user gesture. Agents already have `gh` in their terminals; mAIstro should not add a second, easier path. Skill text should say "do not merge; mark review" [inf]. Conductor shows merge in its own PR page and discourages it when checks fail [src: https://www.conductor.build/docs/guides/review-and-merge].
- Risk: one click on a shared main branch. Keep the confirm, no keyboard shortcut.

### 7. Reply to or resolve review threads (medium)
- Show unresolved threads under the PR; "Resolve" calls `resolveReviewThread`; "Reply" posts via GraphQL. Mostly a convenience; GitHub's own UI does this well [inf].

### 8. Local dev server status (medium to large)
- User sees: on a screen with `repoPath`, a dot "dev server on :3000" with Open, or "not running".
- Options checked on this Mac [local]:
  - `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` lists listening PIDs and ports in ~60 ms; `lsof -a -p PID -d cwd -Fn` gives the process cwd. A Ruby process listening on 3666 resolved to `/Users/avi/Development/code/ProjectDashboard/avijects-app`.
  - Pitfalls seen: that listener was a Solid Queue worker, not the web server; the mAIstro daemon itself has cwd `/`; OrbStack/Docker ports belong to the helper, not the project.
  - Better: a declared entry per workspace (`.maistro.json` or config: `dev: { command, port, url }`), checked with a TCP connect or HTTP HEAD; use `lsof` cwd matching only as a guess to suggest the config. Reading `Procfile`/`package.json` scripts can suggest the command but not the port [inf].
- Starting the server from mAIstro: leave it to the terminal/agent pane; at most a "Start in pane" button that dispatches the declared command [inf].

## How others do it

- Vibe Kanban: a task moves to Done when its PR merges on GitHub, or when merged from inside the app [src: https://vibekanban.com/docs/core-features/completing-a-task].
- Linear: per-team automations move issues through states with the PR; with several PRs it waits for all to merge [src: https://linear.app/docs/github].
- Conductor (Mac): per-workspace Checks tab with CI, deployments, review comments; a PR page with merge, checks and comments (changelog 0.73) [src: https://www.conductor.build/docs/guides/review-and-merge, https://www.conductor.build/changelog/0.73.0-pr-page].
- GitHub Copilot agent: you comment `@copilot` on its PR and it pushes fixes; it only responds to users with write access [src: https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/review-copilot-prs].
- Cursor: Bugbot findings carry "Fix in Cursor" / "Fix in Web" links; an automation template auto-fixes review comments [src: https://cursor.com/docs/bugbot, https://cursor.com/blog/bugbot-autofix].
- Graphite: inbox of PRs with CI and review state, a stack-aware merge queue, CI via webhooks [src: https://graphite.com/docs/merge-pull-requests, https://graphite.com/docs/merge-queue-optimizations].
- Pattern [inf]: everyone auto-moves on merge; fixing comments is a click (Cursor, Copilot) or an explicit opt-in automation; merge lives in the tool but behind checks.

## Recommendation

Build 1 and 2 together now (one PR, small): a `gh`-based poll in the daemon, real PR state on chips, merged PRs move the screen to Done, plus a backfill. Then 3 with the "Ask agent to fix" button, because that is the real loop (GitHub talks back to the agent through the user). Do 4 when a Vercel project is in use. Treat 5 as an upgrade once the preview `gh event` API proves stable. Do 6 only for the user in the UI, never for agents. Leave 7 and 8 for later; for 8 start with a declared port, not discovery.

## Where the line is

- mAIstro does: notice GitHub state, keep the ledger honest, move stages, tell the user, and route fix requests to the right agent pane. It owns the "who should act next" question.
- GitHub does: reviews, threads, branch rules, merge queue, required checks, deployments. mAIstro reads them and links out; it does not rebuild PR review.
- The agent does: code changes, pushes, replies on the PR, `maistro review`. It never merges through mAIstro.
- The terminal does: running dev servers, long commands, `gh` work the agent does on its own. mAIstro may show status and send a command to a pane, but does not supervise processes.
- The user does: decide to merge, decide which comments matter.

## Not verified

- Whether Vercel, Netlify and Cloudflare Pages put the preview URL in `environment_url` of GitHub deployment statuses.
- `gh event` limits (how many subscriptions per account, rate of events), whether it survives sleep cleanly, and how long it stays in preview.
- Whether the packaged app's daemon environment has `gh` auth (keychain) the same as a shell. The running daemon's PATH includes `~/.local/bin`; `gh` location under launchd not tested.
- That 304 conditional requests are free when issued through `gh api` (needs `--include` and a stored ETag; not tried).
- `gh run rerun --failed` was read from help, never run.
- Conductor and Graphite details come from their own docs and a third-party extension; not tried.
- Behaviour of GitLab merge requests (the parser accepts them; nothing here covers `glab`).
