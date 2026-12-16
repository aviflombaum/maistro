# Spike: "work on this ticket in the cloud"

Date: 2026-12-16. Research only; nothing was built, no cloud resources were created.

Labels: **[local]** = verified in this repo or on this Mac. **[source]** = from the linked doc. **[inference]** = my reasoning, not checked.

## Short answer

- **Starting** a cloud run from mAIstro is easy. Claude Code and Codex both have a one-line CLI for it now (`claude --cloud "<prompt>"`, `codex exec --cloud --env <id>`) [local: both flags are in `--help` on this Mac, Claude Code 2.1.350, codex-cli 0.178.0]. Tracking the result as a PR also fits, because mAIstro already stores PR links on screens (`maistro pr add`) [local: skill/SKILL.md].
- **The hard part is the return path.** Mid-run questions and reviews from a remote agent need to reach a daemon that only listens on 127.0.0.1 and rejects any other Host header [local: src/daemon.ts:1239-1246, bind at :3446]. Answers then have to reach an agent that may be in a sandbox with an allowlisted network, while the laptop is asleep.
- Rough size: launch and track is **small** (days). A real two-way inbox for remote agents is **medium to large** (a few weeks). It needs either a small hosted relay or a remote mAIstro daemon that the laptop syncs with.
- **No prior research in the repo.** I found nothing about cloud, remote agents, tunnels or relays in git history (`git log --grep`), README.md, docs/ or skill/ [local]. The only "remote" hits are Tart VM release testing over SSH (docs/distribution.md:47). `docs/spikes/` did not exist before this file.

## How mAIstro works today (what any option must preserve)

- An agent runs `maistro ask`, the CLI posts the screen to the daemon and waits on a WebSocket. When the user answers, the CLI prints JSON and exits [local: skill/SKILL.md].
- A UI "Execute" writes a durable row to `dispatch_jobs` (src/store.ts:775). The daemon then pokes the agent's terminal with a one-line `maistro claim <jobId>` via cmux paste, Ghostty or Rex, falling back to osascript [local: src/daemon.ts:100-132, 426, 734].
- Security model: TCP requests must carry Host `127.0.0.1:<port>` or `localhost:<port>` and a same-origin header. The Unix socket skips that check and relies on 0600 file permissions [local: src/daemon.ts:1231-1246]. There is no token auth. Loopback is the auth.

So a remote agent needs three things. A way to create screens and post status. A way to block until it gets an answer. A wake-up path for dispatches, which today is terminal paste and cannot reach a hosted sandbox.

## 1. Hosted agent runtimes

| Product | Start programmatically | Progress and questions back | Auth | Can mAIstro drive it? |
|---|---|---|---|---|
| Claude Code cloud sessions | `claude --cloud "<prompt>"` clones the current dir's GitHub remote at the current branch. Follow-ups: `claude -p "<msg>" --cloud <session-id>` queues a message and exits. `claude --teleport <id>` pulls the session local [source: [web docs](https://code.claude.com/docs/en/claude-code-on-the-web.md); flags local]. Keeps running with the laptop closed [source]. | Transcript at claude.ai/code. Result is a branch, and you create the PR there. No documented event API for sessions [source]. Cross-session messaging can send local→cloud but the cloud session can't reply that way [source: [cross-session](https://code.claude.com/docs/en/cross-session-messaging.md)]. | claude.ai login, not an API key [source] | Yes for start and follow-up via CLI. Reading status means scraping or relying on the PR [inference]. |
| Claude cloud scheduled tasks (formerly routines) | `/fire` HTTP endpoint with a bearer token and beta header. Research preview, claude.ai users only [source: [routines](https://code.claude.com/docs/en/routines.md)] | Same as cloud sessions | claude.ai | Yes, but only for pre-saved prompts. Wrong fit for ad hoc tickets [inference]. |
| Claude Code Remote Control | `claude --remote-control` [local] | Runs **on your machine**. The laptop must stay on [source: [remote control](https://code.claude.com/docs/en/remote-control.md)] | claude.ai | Not a cloud option. It solves "watch from phone", not "laptop closed". |
| Claude Managed Agents (API) | Create agent, environment, session, then POST user events. Mounts a GitHub repo with a token. PRs need the GitHub MCP. Beta header `managed-agents-2026-04-01` [source: [overview](https://platform.claude.com/docs/en/managed-agents/overview), [GitHub](https://platform.claude.com/docs/en/managed-agents/github.md)] | SSE event stream plus a paginated events list. You can send messages and interrupt mid-run [source: [events](https://platform.claude.com/docs/en/api/beta/sessions/events.md)] | Console API key, billed per API usage [source] | Yes. It is the most programmable option, and mAIstro would be the client. Our own `ask` tool could be a custom tool the session pauses on [inference; overview page does not cover custom tools]. |
| OpenAI Codex cloud | `codex exec --cloud --env <ENV_ID>` [local: `codex exec --help`]. The standalone `codex cloud` subcommand is gone in 0.178.0 [local], though docs still list it [source: [CLI ref](https://developers.openai.com/codex/cli/reference)]. Newer Agents API (public beta) [source: [announcement](https://openai.com/index/introducing-the-agents-api/)] | Results as diffs or PRs. `codex apply` pulls a diff local [source]. | ChatGPT login or API | Yes via CLI. Agent internet is off by default per environment [source: [agent internet](https://developers.openai.com/codex/cloud/agent-internet)] |
| GitHub Copilot coding agent | Assign an issue to Copilot via REST or GraphQL, or use the agent tasks API (public preview) [source: [changelog](https://github.blog/changelog/2025-12-03-assign-issues-to-copilot-using-the-api/), [API how-to](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api)] | Draft PR. Steer it with PR comments [source] | GitHub user token | Yes. `gh` is already on this Mac. |
| Cursor cloud agents | v1 API (beta): durable agent plus per-prompt runs. v0 has POST `/followup` [source: [endpoints](https://cursor.com/docs/cloud-agent/api/endpoints.md)] | Webhooks (`statusChange`) on v0 only for now [source: [webhooks](https://cursor.com/docs/cloud-agent/api/webhooks.md)] | Cursor API key | Yes |
| Devin | v3 `POST /v3/organizations/{org}/sessions` and `/messages`. Sending a message resumes a suspended session [source: [v3 messages](https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions-messages.md)] | Session messages and PRs | Service-user token | Yes |
| Jules | `sessions.create`, `sendMessage`, `approvePlan` (v1alpha). State `AWAITING_PLAN_APPROVAL` [source: [REST](https://developers.google.com/jules/api/reference/rest/v1alpha/sessions)] | Activities list, PR | Google API key | Yes |

Takeaway [inference]: every hosted product has its own question/answer channel (plan approval, follow-up message, PR comment). None of them will call `maistro ask` unless the sandbox has outbound network to wherever the inbox lives. For Claude cloud the default network level is "Limited" (package registries plus GitHub). Adding a custom domain, or choosing "Full", is required [source: [cloud environments](https://code.claude.com/docs/en/cloud-environments.md)]. Codex cloud requires turning on internet with an allowlist [source].

## 2. Bring your own sandbox (run `claude`/`codex` headless yourself)

| Option | Start / lifetime | Persistence | Repo and credentials | Cost shape |
|---|---|---|---|---|
| **cmux Cloud VM** | `cmux vm new`, `cmux chat --on vm:new --prompt ... --wait --json`. Pause/resume and idle-pause after 15–120 min [local: `cmux vm --help`] | Full VM. Pause keeps it [local] | Clone or push. `deliver-secrets` command. Claude Code comes pre-installed and signed in on the default image [local: ~/.claude/skills/cmux-cloud-box, gotchas dated 2026-11-18] | Shared team pool capacity [local]. Pricing not checked. |
| cmux ports | `port-forward` (VM port → this Mac), `tunnel-attach`, `preview-share`, `provision-api` (publish a port as an API with a key) [local: help text only, not exercised] | | | |
| Vercel Sandbox | Session cap 45 min (Hobby) / 24 h (Pro). Persistent sandboxes snapshot the filesystem on stop [source: [duration](https://vercel.com/kb/guide/vercel-sandbox-duration-and-persistence), [pricing](https://vercel.com/docs/sandbox/pricing)] | Filesystem only. Processes don't survive [source] | SDK writes files and runs commands | Active usage. Snapshots ~$0.08/GB-mo [source] |
| E2B | 1 h (Hobby) / 24 h (Pro) per run. Pause keeps memory and processes [source: [Vercel vs E2B](https://vercel.com/kb/guide/vercel-sandbox-vs-e2b)] | Memory and filesystem on pause | SDK | Per vCPU-sec and GiB-sec while running. Paused is free compute [source, third-party] |
| Cloudflare Sandbox | Sleeps after 10 min idle by default. `keepAlive` option [source: [options](https://developers.cloudflare.com/sandbox/configuration/sandbox-options/)] | Disk resets on sleep unless you back up and restore [source: [lifetime](https://developers.cloudflare.com/sandbox/concepts/lifetime/index.md)] | Worker-driven SDK | Containers pricing |
| Daytona | Auto-stop after 15 min idle (0 disables). Auto-archive after 7 days, max 30 [source: [auto lifecycle](https://www.mintlify.com/daytonaio/daytona/advanced/auto-lifecycle)] | Disk while stopped | SDK | Per resource. Archive price not found |
| Modal | Default 5 min, max 24 h per sandbox. Snapshot to go longer [source: [sandboxes](https://modal.com/docs/guide/sandboxes.md)] | Snapshots | SDK | Per second |
| Fly Sprites | No duration cap. Sleeps on idle with filesystem kept. Checkpoint and restore [source: [Sprites](https://fly.io/sprites.md), [billing](https://docs.sprites.dev/reference/billing)] | Persistent disk | CLI/API | Per CPU-hour plus storage. Published rates conflict |
| GitHub Codespaces | Idle timeout 5 min–4 h, default 30 min [source: [billing](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces)] | Persistent until deleted | Repo is native. Codespaces secrets | $0.18/h (2-core) and up, storage $0.07/GB-mo [source] |
| Plain VM over SSH | Always on | Full | You manage it | Flat monthly |

Takeaway [inference]: for "agent waits for my answer overnight", only things that survive hours of idle work well: cmux VM, Sprites, a plain VM, or E2B with pause. Ephemeral sandboxes (Modal, Cloudflare, Vercel without persistence) push you to end the run at each question and resume later, which coding agents handle poorly.

## 3. The return path: reaching a loopback inbox

| Channel | How | Security | Laptop asleep |
|---|---|---|---|
| **Tunnel to the laptop** (Cloudflare Tunnel, Tailscale) | Expose the daemon to the remote box | Requires real auth in the daemon: a token per task, plus a change to the Host check. A tunnel with no access policy is a public URL [source: [CF Access service tokens](https://developers.cloudflare.com/tunnel/llms-full.txt)]. Tailscale Serve keeps it inside the tailnet with ACLs [source: [Tailscale vs Access](https://tailscale.com/compare/cloudflare-access)]. Hosted sandboxes generally can't join a tailnet [inference] | **Fails.** The agent's `ask` can't connect. You need retries anyway, so it does not solve the stated goal |
| **Hosted relay / queue** (e.g. a Cloudflare Worker with a Durable Object, or any small queue) | Remote `maistro` CLI posts to the relay and long-polls. The local daemon pulls on wake, mirrors screens and pushes answers back | Holds questions and answers from private repos in a third-party store. Needs per-task tokens and mutual auth. Encrypt end to end if content sensitivity matters [inference] | **Works.** Questions queue and the agent waits on the relay |
| **GitHub as the channel** | Agent posts questions as PR or issue comments with a marker. Local daemon polls `gh`. Answers go back as comments | Uses existing GitHub auth. Content lands in the repo's comment history (visible to collaborators) | **Works**, but the agent must poll comments. Copilot reacts to comments natively. Claude and Codex cloud do not wait on comments unless scripted [inference] |
| **Remote keeps its own queue, local pulls over SSH** | Run a headless mAIstro daemon on the VM. The agent there uses `maistro` unchanged. The laptop forwards the remote Unix socket (`ssh -L local.sock:remote.sock`) and syncs | Nothing public. The Unix-socket path already bypasses the Host check by design [local: daemon.ts:1240], so a forwarded socket works without loosening TCP rules [inference]. SSH key is the auth | **Works best.** The remote daemon is the source of truth. The agent blocks there and the laptop catches up on wake |

## 4. How others frame local vs cloud

- **Conductor**: per-workspace choice in the same app. Cloud workspaces run on Vercel Sandbox, and their chats are stored on Conductor's servers while local ones aren't [source: [Vercel case study](https://vercel.com/customers/how-conductor-moved-parallel-coding-agents-from-the-laptop-to-the-cloud-with-vercel-sandbox), [FAQ](https://www.conductor.build/docs/cloud/faq)]. One third-party page claims Conductor Cloud shuts down 2026-11-20 [source, unconfirmed].
- **Vibe Kanban**: local only, community-maintained, with phone access to the local web UI [source: [comparison](https://nimbalyst.com/compare/nimbalyst-vs-conductor-vs-vibe-kanban/)].
- **Claude Code**: one product, per-session choice (`--cloud` vs local), with one-way teleport cloud→local and Remote Control for local-from-phone [source].
- **Cursor / Codex**: same app or CLI, a "run in cloud" toggle per task [source].

Pattern [inference]: the market treats it as a **per-task "run where" choice inside one inbox**, not a separate product. That matches what the owner is asking for.

## Options, least to most work

### A. Launch and track (small)
- **User sees:** on a ticket, "Run in cloud: Claude / Codex / Copilot". The screen moves to Waiting with a link to the cloud session. When a PR appears it shows up on the screen and the item goes to To Review. Questions mid-run happen in the product's own UI, not mAIstro.
- **Code:** a `cloud_runs` table (screen, provider, session id, PR). A launcher that shells out to `claude --cloud`, `codex exec --cloud --env`, or `gh` to assign Copilot. A poller using `gh pr list --head <branch>` to call the existing PR and review transitions. The prompt is built from the screen like today's dispatch.
- **Infra:** none new. Uses the user's existing logins.
- **Risks:** no mid-run questions in mAIstro. Status relies on CLI output formats that change quickly (the `codex cloud` subcommand already vanished between docs and 0.178.0 [local]).

### B. GitHub as the return channel (medium)
- **User sees:** A, plus cloud agents' questions appear as normal mAIstro screens tagged "cloud". Answering posts a PR comment.
- **Code:** a "remote mode" in `bin/maistro.ts`: when `MAISTRO_CHANNEL=github`, `ask` posts a marked comment and polls for a reply. The daemon gets a GitHub poller that mirrors marked comments into screens and writes answers back.
- **Infra:** none, beyond a GitHub token in the cloud environment (already needed for pushing).
- **Risks:** questions and answers are visible in the repo history. Polling latency. Requires the cloud agent to have the `maistro` CLI and skill (install via setup script). Rate limits.

### C. Remote mAIstro daemon on a VM you own, federated to the laptop (medium to large)
- **User sees:** "Run on cloud box". The agent runs on a cmux Cloud VM (or Sprite or plain VM) with the real `maistro` CLI. Its screens appear in the local inbox with a "cloud" badge. Answers made while the laptop was closed queue up. Answers made on wake flow back instantly. Dispatch wake-ups work because cmux paste also targets VM terminals [inference, not tested].
- **Code:** run the daemon headless on Linux. Today it is macOS-only and launchd-managed, so this needs a Linux build path (Bun runs there; the osascript and `open` paths need guards) [inference]. Local daemon gets a "remote host" record and a sync loop over a forwarded Unix socket: pull screens and events, push answers and dispatches. Screen IDs namespaced by host. UI badge.
- **Infra:** a VM per user or per project. cmux Cloud is already in the owner's workflow [local: cmux-cloud-box skill].
- **Risks:** two ledgers to reconcile (conflicts when the same screen is answered in two places). Linux support for the daemon is new surface. The VM idle-pause interacts with a blocked agent.

### D. Hosted relay for any runtime (large)
- **User sees:** "Run in cloud" works with Claude cloud, Codex cloud, Managed Agents, E2B and others, and all questions land in mAIstro.
- **Code:** C's sync logic pointed at a relay instead of SSH. Per-task tokens minted at launch and injected into the cloud environment. Remote CLI mode speaking HTTPS. Relay service (Worker plus Durable Object per task) with expiry.
- **Infra:** a hosted service mAIstro now operates, plus per-provider network allowlisting of the relay domain.
- **Risks:** you now run a multi-tenant service holding private-repo content, which conflicts with "local-first". Provider network defaults block it until users configure them. Long-blocking `ask` keeps paid sandboxes alive.

## Recommendation

1. **Build A first.** It answers "laptop can close" today with no infrastructure, and puts the result (a PR) back in the inbox, where the review flow already works.
2. **Then C, using cmux Cloud as the first remote host**, if mid-run questions from cloud agents turn out to matter. It reuses the whole mAIstro protocol unchanged on the agent side, needs no public endpoint, and keeps data off a mAIstro-run server. Write the sync so the transport (SSH socket today) can be swapped.
3. **Skip tunnels** as the primary path, because they fail exactly when the laptop is asleep. **Defer D** until there is demand from people who don't own a VM. Revisit Managed Agents as a first-class provider for D, since it is the only runtime with a documented, stable send/stream API [source].

## Where the line is

mAIstro should own:
- The ticket, the "run where" choice, the prompt it sends, and the record of which run belongs to which screen.
- Mirroring questions, status and PRs into the one inbox, and the answer/review UX.
- Per-run auth tokens and the sync protocol, if it gets a channel at all.

Delegate to the cloud product or VM:
- Compute, sandboxing, repo checkout, secrets storage, network policy.
- The agent loop itself, model billing, and the product's native follow-up mechanism.
- PR creation (GitHub stays the system of record for code).

Don't build: a sandbox scheduler, a credentials vault, or a general hosted mAIstro, unless D is chosen deliberately.

## Not verified

- Whether a `claude --cloud` session can install and run the `maistro` CLI and reach a custom domain once it is allowlisted. Also whether a long-blocking `maistro ask` inside a cloud session is allowed or times out.
- The output format of `claude --cloud` and `codex exec --cloud` (session id, URL), for parsing. I only read `--help`; I did not start sessions.
- Whether cmux paste and `maistro claim` wake-ups work against a terminal on a cmux Cloud VM. Also cmux Cloud pricing, and what `tunnel-attach` / `provision-api` actually do. I only read help text.
- Whether the daemon runs on Linux. It has never been tried; the repo is macOS 26 only.
- Managed Agents custom tools or "requires action" pausing, and pricing. Not on the overview page.
- Cursor v1 follow-up endpoint path, and Copilot REST assignment reliability (community reports of 422s).
- Sandbox prices from third-party pages (E2B, Sprites, Daytona archive). The Conductor Cloud shutdown claim.
- Codex Agents API endpoints (announcement only).
