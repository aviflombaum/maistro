# Spike: daily and weekly insights

Date: 2026-12-16, against mAIstro 1.4.0. Research only, nothing implemented.
Tags: **[local]** verified in the code or by a read-only query on this Mac, **[src]** from a cited source, **[inf]** my inference.

## Short answer

- About half of "what did I do this week" is plain SQL on today's ledger: tickets created, answered and closed, time you took to answer, time an agent took on a dispatched job, re-dispatches, superseded tickets, harness/model/effort mix, PR links. No model needed [local].
- The other half is missing because the ledger keeps **current state, not history**. A status change overwrites `screens.status` in place (`src/store.ts:1523`), and there is no `review_at`, `done_at` or `filed_at`. So "time in To Review", "time waiting on me vs on the agent" and "closed this week" can only be guessed from `updated_at`, which any later edit moves [local].
- So the first thing to build is a small `screen_events` table that records every stage change. It cannot be backfilled, so every week without it is a week of lost history [inf].
- The readable digest, clustering tickets, spotting a repeated workflow that should be a skill, and spotting a decision you always make need a model. To stay inside the agreed boundary (mAIstro owns the decision and the record, it does not run agents, see `README.md`), the model should run as a **dispatched ticket to your own Claude Code or Codex**, with the numbers computed locally first [inf].
- Claude Code already has `/insights`, which writes an HTML report on your Claude Code sessions [src]. It only sees Claude Code, while this ledger is mostly Antigravity and Codex work (see below), so mAIstro's view is complementary, not a duplicate [local].
- Recommendation: ship the event log plus a SQL-only Monday "Week in review" screen first (small). Add the model-written narrative and one-click suggestions as a dispatched ticket second (medium).

## What the ledger supports today

Real data, shapes and counts only: 136 screens from 2026-12-10 to 2026-12-16 in 10 workspaces, 175 decision rows, 17 dispatch jobs [local]. That is one week, so every trend below would be noise today [inf].

| Question | Supported now? | Where it comes from |
| --- | --- | --- |
| Created per day / week, by workspace, repo, branch, tag | Yes | `screens.created_at`, `workspace`, `repo_path`, `branch`, `tags_json` (`src/store.ts:719-743`) [local] |
| How long you took to answer an ask | Yes | `answered_at - created_at`. Today: 51 answered asks, mean 5.6 min, max 43 min [local] |
| How long an agent took on dispatched work | Yes | `dispatch_jobs.created_at`, `claimed_at`, `completed_at` (`src/store.ts:775-798`). Today: 16 jobs, mean 6.6 min from claim to completion [local] |
| Re-dispatch / rework | Partly | Jobs per screen (today 4 screens with 1 job, 5 with 2, 1 with 3), `attempts`, `last_error`, `superseded_by` (33 screens superseded) [local] |
| Harness / model / effort per ticket | Yes, but messy | `provenance_json` (`src/types.ts:145`) and `spec.model` (`src/types.ts:133`). Free text: the same model appears under two spellings, and 20 screens have no provenance. Needs a normalising map [local] |
| Closed this week | Approximate | Status `done`/`filed` exists (`src/types.ts:263`) but has no timestamp. `updated_at` is a proxy that later edits move [local] |
| Time in each stage, time in To Review | No | Needs an event log. `ItemExecution.updatedAt` (`src/types.ts:278`) keeps only the latest item change [local] |
| Waiting on you vs waiting on the agent, end to end | Partly | Asks: yes. Review → done: no (no timestamps). Agent: yes, for dispatched jobs only, not for work started in chat [local] |
| PR outcomes | Weak | `prs_json` status is whatever the agent typed (13 merged, 11 open today). The PR-loop spike found "open" ones that were already merged. Needs the `gh` sync from `pr-loop-and-actions.md` [local] |
| Stale items | Yes | Non-terminal, not archived, `updated_at` older than N days. Today: 0 older than 3 days [local] |
| Questions you answer the same way | Not by SQL | `decisions` stores `label` and `value` (`src/store.ts:745-755`, `:1126`). All 85 choice rows have a different label, because agents word each question freshly. Exact matching finds nothing, so a model or a stable question key is needed [local] |
| Notification history | No | `notifications` is trimmed to the last 60 rows (`src/store.ts:983`) [local] |
| A schedule hook | Partly | The daemon is a LaunchAgent (`~/Library/LaunchAgents/dev.maistro.daemon.plist`) with two `setInterval` timers for leases and cmux (`src/daemon.ts:1050`, `:1078`). Nothing calendar-based. `settings` can hold a "last digest" marker [local] |

Smallest schema change that unlocks the "No" rows [inf]:

```sql
CREATE TABLE screen_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  screen_id TEXT NOT NULL, item_id TEXT,        -- item_id NULL = whole screen
  field TEXT NOT NULL,                          -- 'status' | 'item_state' | 'priority' | 'archived' | 'pr_status'
  from_value TEXT, to_value TEXT,
  actor TEXT NOT NULL,                          -- 'user' | 'agent' | 'daemon'
  created_at INTEGER NOT NULL
);
```

It would be written in the same transaction as `updateScreen` and the item-state paths. The `actor` column is what makes "waiting on me vs on the agent" exact.

## What needs a model, and where it runs

Needs a model [inf]: a readable paragraph ("what you shipped"), grouping similar tickets across workspaces, spotting a repeated multi-step workflow ("you asked three agents to cut a release by hand, the same 6 steps"), noticing a decision you always make ("you always pick squash merge, always pick bun"), and drafting the skill or rule text.

| Where | Fits the boundary? | Privacy | Notes |
| --- | --- | --- | --- |
| Your own Claude Code / Codex, via a dispatched ticket | Yes. mAIstro writes the prompt and records the result | Same as your normal agent work, under that tool's account terms | Reuses dispatch, approval and the agent's access to your skills folder. Runs only when you approve it [inf] |
| Headless `claude -p` started by the daemon | Blurs it. mAIstro starts an agent | Same as above | `--bare` skips CLAUDE.md and the subscription login and needs `ANTHROPIC_API_KEY` [src: https://code.claude.com/docs/en/headless] |
| Claude API with your key, called by the daemon | No. mAIstro becomes a model client | Ticket titles and decisions leave the Mac. API data is deleted within 30 days, with exceptions [src: https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data] | Most predictable cost and output, but a new secret to hold [inf] |
| On-device model (Apple Foundation Models on macOS 26, or Ollama) | Yes | Nothing leaves the Mac | Fine for short summaries and labels, probably too weak for "draft a skill" [inf, not verified] |

Keep the cost down by sending aggregates and titles, not full screen bodies, and only on the weekly run. A digest input of counts plus about 100 titles is a few thousand tokens [inf].

## Delivery and scheduling

- **A screen in the inbox** (Monday morning, daily if you opt in) is the natural home. It is a `show` screen built from existing `metrics`, `table` and `task` blocks, so it needs no new UI, and its suggestions are tasks you can approve. Linear does the same: Pulse puts a summary in your Inbox around 6:00 local time, weekly on Mondays by default, and each user can change the cadence [src: https://linear.app/docs/pulse].
- **An in-app Insights view** suits on-demand questions ("cycle time on repo X this month"), the way Linear Insights works on the current view with no digest [src: https://linear.app/docs/insights].
- **Menu bar**: one line ("3 waiting on you, 2 to review") is useful. A weekly summary there is not [inf].
- **Markdown export**: `maistro insights --week --md` for pasting into a journal or end-of-week note. Cheap and composable [inf].

Scheduling on a Mac that sleeps:

- launchd `StartCalendarInterval`: "if the computer is asleep when the job should have run, your job will run when the computer wakes up. However, if the machine is off ... the job does not execute until the next designated time" [src: https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/ScheduledJobs.html].
- Claude Code's session-only `/loop` and cron tasks do not catch up missed runs. Cloud scheduled tasks run without your Mac but cannot see this local ledger [src: https://code.claude.com/docs/en/scheduled-tasks].
- Recommended: no new plist. Have the daemon check on its existing tick and at startup whether "this week's digest" exists (a key in `settings`), and create it if it is due and missing. Running it twice does nothing, and it catches up after sleep, power-off or a daemon restart, which a calendar job alone does not [inf].

## Closing the loop: from insight to change

Each suggestion is a `task` item on the digest screen. Nothing changes until you approve it, then it is dispatched like any other task [inf]:

- **"Draft a skill from these 5 tickets"**: dispatches to your chosen harness with the 5 screen ids and their titles, decisions and notes. It asks the agent to write `SKILL.md` into a branch or folder and come back with `maistro review` plus the file as an artifact. You review the diff. The skill is not installed until you approve it (the same "only advance when it matches" care as `src/shared-skills.ts`).
- **"Add this rule to CLAUDE.md / AGENTS.md"**: shows the exact line and target file as a `diff` block. Approving it dispatches the edit, with nothing auto-written.
- **"Raise priority on these 4 stale items"**: a checklist. Approving it is a direct ledger update (`itemPriorities`), with no agent involved.
- **"Capture this as a learning"**: for a ticket that was reworked 3 times, it offers to dispatch `ce-compound` on it, which already does that job.

## Options, least work first

**A. SQL-only Week in review (small).** You see a Monday screen with counts by workspace, closed vs opened, median time-to-answer, agent time, re-dispatches, stale list and the harness/model mix, plus `maistro insights --week [--md]`. Code: one query module in `src/`, a CLI verb, a due-check on the daemon tick, model-name normalising. Risks: "closed" is approximate until the event log exists, and with one week of data the numbers are noise.

**B. Event log + Insights view (medium).** You see stage times, a "waiting on you" vs "waiting on agents" split, and a week-over-week comparison in a new sidebar view. Code: the `screen_events` table written on every transition, a UI view, PR status from the `gh` sync spike. Risks: a dashboard that turns into a scoreboard, and pressure to show more numbers.

**C. Narrative + suggestions via a dispatched ticket (medium).** You see A's screen plus a "Write this week's notes" task. Approving it dispatches to your harness, which replies with a short narrative and 1-3 suggestion tasks (skill, rule, priority). Code: a prompt template, a JSON contract for the reply, and suggestion task kinds that the existing approve-then-dispatch path can carry. Risks: confident wrong patterns from sparse data, and the token cost each week.

**D. Continuous compounding (large).** You see suggestions at ticket close ("this looks like last Tuesday's release ticket, make it a skill?"), clusters across months, and a later check on whether an adopted skill or rule actually reduced rework. Code: embeddings or an on-device model, a suggestions table with accept/reject history, and before/after comparisons. Risks: nagging, and a lot of machinery for one person.

## Recommendation

Do the `screen_events` table now, even before any UI, because history cannot be backfilled. Then A. Add C once there are about 4 weeks of events. Skip B's dashboard until A's screen shows which numbers you actually look at. Leave D for later.

Grounding for keeping the numbers few and not scored: DORA warns that targets get gamed (Goodhart's law) and that you should not rank, use one metric alone, or build elaborate measurement before improving [src: https://dora.dev/guides/dora-metrics/]. SPACE says to use at least three dimensions and calls activity counts the most misused [src: https://queue.acm.org/detail.cfm?id=3454124, read only via search excerpts]. GitHub says its Copilot metrics show activity, not productivity, and association, not causation [src: https://docs.github.com/en/copilot/concepts/copilot-usage-metrics/copilot-metrics].

What gets a digest read [inf, with weak support]: one screen, the action first, at most 3 suggestions, nothing sent when nothing happened, and you control the cadence. Open rates fall as weekly sends rise [src, marketing source only: https://neilpatel.com/marketing-stats/email-cadence-open-rates]. "Open" also overstates reading [src: https://arxiv.org/pdf/2006.16508v1, seen as a summary].

## Mock: Week in review (fictional content)

> **Week of 7 Dec 2026 · 4 workspaces** *(all names and numbers invented)*
>
> **Shipped:** 14 tickets closed, 3 PRs merged (`lantern` onboarding flow, `tidepool` CSV import, `orbit-docs` typo sweep). 9 opened, so the backlog shrank by 5.
>
> | | This week | Last week |
> | --- | --- | --- |
> | Median time you took to answer | 4 min | 11 min |
> | Median time in To Review | 19 h | 6 h |
> | Agent jobs re-dispatched | 3 of 17 | 1 of 12 |
>
> **Where time went:** tickets sat in *To Review* longer than they took to build. 5 waited more than a day for you, 4 of them in `tidepool`.
>
> **Suggestions (approve to dispatch):**
> 1. ☐ *Draft a skill "cut-a-tidepool-release"*: you walked agents through the same 6 release steps in 4 tickets this month. Opens a review with a draft `SKILL.md`.
> 2. ☐ *Add a rule to `tidepool/AGENTS.md`*: "Use `bun test --filter` before full runs". You gave this answer in 5 of 5 asks.
> 3. ☐ *Raise to P1*: 2 `lantern` items untouched for 9 days.
>
> *Based on 1 week of history: treat these trends as hints. Change cadence · Mute suggestions*

## Where the line is

- mAIstro computes the numbers locally and shows them. Anything that needs a model goes out as a ticket you approve, to an agent you chose. mAIstro does not call a model API or start an agent on a timer by itself.
- Suggestions are proposals. Nothing edits a skill, CLAUDE.md, AGENTS.md or a priority without an approval in the inbox.
- No scores, streaks, productivity grades or rankings across workspaces. The digest describes, it does not judge.
- Show a sample size and say "not enough data" instead of a trend when n is small.
- One digest a week by default, daily is opt-in. If nothing happened, send nothing. Muting is one click.
- Screen bodies stay on the Mac unless a dispatched job's prompt includes them, and the prompt is shown before you approve it.

## Blue sky (a year out)

Every Monday there is one quiet screen: what you shipped, where things waited (usually on you), and two or three changes worth making, each already drafted. Over months mAIstro remembers which suggestions you accepted, and checks back four weeks later whether they helped: "since the release skill, release tickets take one ask instead of six". Skills in `~/.agents/skills` show where they came from ("drafted from 5 tickets in November"). Recurring decisions become defaults that agents read before they ask. Short summaries run on-device, and heavier drafting goes to your own agent. The ledger turns into a record of how you work, and the inbox gets quieter each month because the questions you always answered the same way stop being asked.

## Not verified

- Claude Code `/insights` contents beyond the docs: whether it suggests CLAUDE.md rules or skills (only third-party blogs say so). The doc says it uses a model and writes `~/.claude/usage-data/report.html` [src: https://code.claude.com/docs/en/costs, https://code.claude.com/docs/en/commands]. That folder exists on this Mac, with data dated 19 Nov. I did not open it.
- Whether Bun `setInterval` in the LaunchAgent fires promptly after wake, and whether the plist has `KeepAlive`. The due-check design does not depend on either.
- Apple Foundation Models availability and quality for summarising on macOS 26 from a Bun daemon. It would likely need the Swift app as a bridge.
- RescueTime, Reclaim, Rize and WakaTime weekly reports: seen only as search summaries or not found. They are not used for any claim above.
- SPACE paper: the ACM pages returned 403, so the claims come from search excerpts.
- Anthropic's no-training term for API data, in the Commercial Terms, which were not fetched.
- Token cost per weekly run: estimated, not measured.
- Whether decisions repeat in meaning. The SQL only shows that labels never repeat word for word.
