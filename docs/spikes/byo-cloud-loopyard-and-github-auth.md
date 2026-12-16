# Spike: bring your own cloud, Loopyard, and GitHub sign-in

Date: 2026-12-16. Research only, no code changed. This is a follow-up to [cloud-dispatch.md](cloud-dispatch.md), and it treats bring-your-own-cloud as a v3 idea.

Tags: **[local]** was read on this Mac today. **[src]** links the page it came from. **[inference]** is my own reading. **[memory]** is general knowledge I did not re-check today.

## Short answer

- **Bring your own cloud fits the boundary, and it is the same shape as option C in the cloud doc.** mAIstro would create a short-lived machine in the user's own account, run the agent there, and talk to it over a connection the laptop opens. mAIstro hosts nothing and stores no cloud keys. It is large work, and v3 is the right label. [inference]
- **The first provider should be "any machine I can SSH into".** A droplet, an EC2 instance, a home server and a cmux Cloud VM all look the same over SSH. Creating and destroying machines in AWS, Google Cloud or DigitalOcean is a second step on top. [inference]
- **Loopyard is not the same product.** It runs and talks to Claude Code agents on your machines. mAIstro records decisions across any harness and runs nothing. They overlap on question cards and the fleet view. Loopyard already has the part mAIstro would have to build for v3: a runner on each machine, including a VM. [src]
- **GitHub sign-in: yes, eventually, but not first.** A source install can use the `gh` login that is already on the machine. The packaged app, and any remote machine that needs to clone a private repo, need mAIstro's own GitHub authorization. A GitHub App with the device flow is the right kind. [inference]

## Bring your own cloud (v3)

### What the user would see

1. In settings, "Add a place to run": an SSH host, or a cloud account (AWS, Google Cloud, DigitalOcean).
2. On the "New agent" sheet, the "Run where" row gains that place.
3. Pressing Start creates a machine for the ticket (or reuses a warm one), clones the repo at the chosen branch, runs the project's setup, and starts the harness.
4. Questions, reviews and the pull request arrive in the local inbox like any other ticket.
5. When the ticket is done or idle for a while, the machine is stopped or destroyed. The user pays their provider for the minutes used.

### How it could work

- **A runner on the remote machine.** The smallest version is the mAIstro daemon itself, running headless on the VM with its own ledger. The agent on that machine uses the normal `maistro` CLI against it, so nothing about ask, claim or review changes. [inference]
- **The laptop connects out, never in.** The local daemon opens an SSH connection and forwards the remote daemon's Unix socket. The remote machine needs no public port and the local daemon stays loopback-only. Tailscale works the same way for people who use it. [inference]
- **Sync, not live dependence.** While the laptop sleeps, the remote daemon keeps the agent's questions in its own queue. On reconnect the local daemon pulls them into the inbox and pushes answers back. This is the main reason to run a daemon remotely instead of a tunnel to the laptop. [inference]
- **Provider adapters, like terminal adapters.** One interface: create, start, stop, destroy, and give me an SSH target. The first adapter is "existing SSH host", which creates nothing. Later adapters shell out to the user's own `aws`, `gcloud` or `doctl` login, the way mAIstro already shells out to terminal CLIs. mAIstro never holds a cloud key. [inference]
- **Project setup.** Each workspace declares how to prepare a machine: a setup script, or a devcontainer. This is the same declaration the PR doc wants for dev servers, so it should be one config block. [inference]

### What CloudAgents already proves

The Founders School project at `FounderSchool/CloudAgents` (Coder Cloud) is a hosted version of the same idea, on Cloudflare Containers, for an organisation. It is a separate project and none of it should be copied into mAIstro, but several of its patterns transfer. [local: its README and docs]

| Pattern in Coder Cloud | Use in mAIstro v3 |
| --- | --- |
| A single-use, 10-minute exchange code that is swapped for a 24-hour token stored in a `0600` file, never in chat or agent config | Pairing a remote runner with the local daemon |
| Lifecycle tools: list repos and branches, start, status, exec, stop | The provider adapter interface |
| A stdio-to-HTTPS MCP bridge so harnesses need no secret in their config | An alternative way for remote agents to reach the runner |
| A capacity cap (two boxes) and stopping idle boxes | Cost control when the bill is the user's |
| A GitHub App for sign-in, with access rechecked on every call | See GitHub sign-in below |

The difference that matters: Coder Cloud is a service that Founders School operates. mAIstro v3 would operate nothing. The user's laptop is the control plane and the user's cloud account is the compute.

### Costs and risks

- **Linux.** A remote runner is almost certainly Linux. mAIstro 1.4.0 dropped the Linux test run. A v3 that runs the daemon remotely has to bring Linux testing back for the daemon and CLI, though not for the app. [local]
- **Harness login on the remote machine.** Claude Code and Codex need to be signed in there. An API key is easy; a subscription login on a headless machine is not. [inference, not verified]
- **Secrets.** The app under development needs its environment variables. mAIstro should pass them from the user's own secret store at start and not keep copies.
- **Cleanup.** A machine that is not destroyed costs the user money. Destroy must be the default, and the app must show every machine it created.
- **Size.** Runner, sync, pairing, provider adapters and setup declarations are each medium. Together this is the largest idea in the spike.

### Recommendation

Do not start here. The order that gets to v3 with nothing wasted:

1. Cloud launch-and-track through the harnesses' own cloud flags (cloud doc, option A).
2. A remote runner on one SSH host you already own, with sync. This proves the hard part with no provider code.
3. Provider adapters that create and destroy machines.

## Loopyard

### What it is

Loopyard's own description: "Run Claude Code agents on your own machines. Steer them all from one page, even on your phone." [src: https://loopyard.ai/]

- Free and open source under AGPL-3.0, written in Elixir, at https://github.com/loopyard/loopyard. [src]
- Claude Code only, on the user's existing subscription, with several Claude accounts and moving an agent between them when one runs low. [src: repo README]
- A "mothership" server with a runner on each machine. A VM is a supported machine. Devices reach it over Tailscale or a VPN. [src: `docs/loopyard-v2.md` in the repo]
- It owns the agent process. It drives Claude Code's stream protocol, receives permission prompts and `AskUserQuestion` as control requests, and answers them from cards in its own chat view. [src: same doc]
- iPhone, iPad and Mac clients are in TestFlight. Remote access "from anywhere" is marked coming soon. [src: https://loopyard.ai/apps]

### Where it overlaps and where it does not

| | Loopyard | mAIstro |
| --- | --- | --- |
| Runs the agent process | Yes | No |
| Harnesses | Claude Code | Claude Code, Codex, Antigravity, OpenCode, pi |
| Where the agent's screen is | Its own chat view | Your terminal (Ghostty, Rex, cmux) |
| Questions as cards | Yes, from Claude's own prompts | Yes, from structured specs the agent writes |
| Decision ledger, diffs with line comments, stages | No | Yes |
| Several machines, including a VM | Yes | No |
| Phone | Yes | No |
| Licence | AGPL-3.0 | MIT |

You have not rebuilt it. Loopyard answers "where do my Claude agents run and how do I reach them". mAIstro answers "what did my agents ask, what did I decide, and where is that work now". The overlap is the question card and the list of live agents. [inference]

### Where mAIstro could plug in

- **Loopyard as a place to run.** A Loopyard adapter beside Ghostty, Rex and cmux: mAIstro lists Loopyard's agents as live agents and dispatches approved work to them. Loopyard then supplies what v3 needs most, runners on other machines and a phone client, without mAIstro building either. Whether Loopyard has an API or CLI another tool can call is not verified. [inference]
- **mAIstro as Loopyard's ledger.** An agent that Loopyard runs can already use the `maistro` CLI if it is on the same machine as the daemon, with no integration work. [inference]
- **Licence.** AGPL code cannot be copied into MIT-licensed mAIstro. Integrate over a protocol or a CLI, and talk to Brad before depending on anything internal. [memory]

The useful conversation with Brad is about the seam: does Loopyard want to own decisions and history, or would it rather hand those to something like mAIstro and stay the runner.

## GitHub sign-in

### Is it needed?

| Action | With the machine's `gh` login | With mAIstro's own GitHub authorization |
| --- | --- | --- |
| Read PR state, checks and reviews | Works for source installs. Not verified inside the packaged app. | Works |
| Merge, re-run checks, reply to review threads | Works, as the user | Works, with only the permissions granted |
| A user who never installed `gh` | Does not work | Works |
| A remote machine cloning a private repo | Would mean copying a broad personal token to that machine | A short-lived token limited to one repo |

So the v2 PR loop can start on `gh` alone. The packaged app and v3 are what make mAIstro's own authorization necessary. [inference]

### Which kind

- **A GitHub App, not a classic OAuth app.** A GitHub App is installed on chosen repositories with fine-grained permissions (pull requests, checks, contents), and its user tokens expire and refresh. A classic OAuth app asks for the broad `repo` scope. [memory; Coder Cloud uses a GitHub App with expiring user tokens, local]
- **The device flow for sign-in.** The app shows a code, the user approves it at github.com, and the app polls for the token. It needs no client secret in the app and no callback server, which suits a local Mac app. [memory: GitHub's "device flow" for apps]
- **Store the token in the macOS Keychain.** Never in the SQLite ledger and never in a file an agent can read. Agents should not be able to act on GitHub through mAIstro's token; that keeps the "no merge command for agents" rule enforceable. [inference]
- **For remote machines,** mint a repository-scoped token per run and let it expire, instead of sending the user's token. [inference]

### Recommendation

1. Build the PR loop on `gh` first and check whether the packaged daemon can use it.
2. Add "Sign in with GitHub" through a mAIstro GitHub App and the device flow when the merge button ships, since that is the first action worth protecting properly.
3. Reuse the same app for repository-scoped tokens in v3.

## Where the line is

- mAIstro creates and destroys machines in the user's account. It never owns the account, the bill or the keys.
- mAIstro runs a daemon on the remote machine so agents there can ask and receive answers. It still does not run the agent's terminal.
- If Loopyard, cmux Cloud or a harness's own cloud already runs the agent well, mAIstro should adapt to it before building a runner of its own.
- mAIstro acts on GitHub only on a click from the user, with a token agents cannot reach.

## Not verified

- Whether Loopyard exposes an API or CLI that another tool can use to list agents and send them text.
- Whether Claude Code and Codex subscription logins work on a headless remote machine without a browser.
- Whether the mAIstro daemon and CLI run correctly on Linux today.
- Whether the packaged app's daemon can use the user's `gh` login.
- GitHub App and device flow details were written from memory and should be re-read in GitHub's docs before any design.
- Loopyard facts come from its website and public repository as fetched today, not from running it.
