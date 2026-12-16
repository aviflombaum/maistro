# Terminal Adapters (`TerminalAdapter`)

`mAIstro` integrates with your terminal so you can see live coding agents in the sidebar, jump straight to the originating window/tab/pane in one click, and dispatch approved prompts (`maistro claim`) directly back into the running session.

## Supported Terminals & Maintenance Scope

mAIstro ships first-class, maintainer-supported adapters for the three terminals used daily by the maintainer:

| Terminal | Transport | Provenance Detection | Live Agent Discovery | Focus & Dispatch |
| --- | --- | --- | --- | --- |
| **[Ghostty](https://ghostty.org)** | macOS AppleScript (`osascript`) | `TERM_PROGRAM=ghostty` / `GHOSTTY_SURFACE_ID` + ancestor TTY match | AppleScript terminal list + shared TTY process scan (`src/terminals/tty.ts`) | Focus terminal/tab + send text & submit via AppleScript |
| **[Rex](https://www.superlogical.com/rex)** | `rex` CLI over Unix socket (`REX_SERVER`) | `REX_BLOCK` / `TERM_PROGRAM=rex` + session/window lookup | Native Rex server tree + OSC 7501 `program_status` (no TTY scan needed) | Focus session/block + send input via `rex` CLI |
| **[`cmux`](https://cmux.dev)** | `cmux` CLI (`CMUX_QUIET=1`) | `CMUX_WORKSPACE_ID` / `CMUX_TAB_ID` / `CMUX_PANEL_ID` / `CMUX_SURFACE_ID` | `cmux tree --all --json` + shared TTY process scan (`src/terminals/tty.ts`) | Focus workspace/panel + paste/send prompt via `cmux` CLI |

> **Community adapters:** If you use another terminal — especially a Ghostty-based / `libghostty` shell or any terminal with a CLI, IPC socket, or AppleScript API — the `TerminalAdapter` interface is designed so you can add an adapter cleanly via PR. The maintainer does not test or support additional terminals outside Ghostty, Rex, and `cmux`, so community adapters are expected to be self-contained, well-tested, and maintained by contributors who use them.

---

## Architecture Overview

All terminal integrations live under `src/terminals/` and converge behind a single registry in `src/terminals/index.ts`:

```text
src/terminals/
├── index.ts     # TerminalAdapter contract, TERMINAL_ADAPTERS registry, unified helpers
├── tty.ts       # Shared macOS TTY process scanner & CLI agent classifier
├── ghostty.ts   # Ghostty AppleScript adapter
├── rex.ts       # Rex CLI / Unix socket + OSC 7501 adapter
└── cmux.ts      # cmux CLI adapter
```

The daemon (`src/daemon.ts`) and CLI (`bin/maistro.ts`) never call terminal-specific code directly. Instead they call the unified functions exported from `src/terminals/index.ts`:

- `detectTerminalProvenance(cwd)` — runs during `maistro ask` / `maistro show` to record where a screen came from.
- `pollAllLiveAgents(firstSeenMap)` — runs on the daemon's polling loop to populate the **Live Agents** sidebar across all currently running terminals simultaneously.
- `resolveScreenTerminalTarget(provenance)` — maps stored `ScreenProvenance` fields into a `ResolvedTerminalTarget`.
- `focusTerminalTarget(opts)` — brings the originating window/tab/pane to the foreground.
- `dispatchTerminalPrompt(opts)` — sends the wake/claim prompt into the target pane.

---

## The `TerminalAdapter` Interface

Defined in `src/terminals/index.ts`:

```ts
export interface TerminalAdapter {
  readonly provider: TerminalProvider;
  readonly displayName: string;
  readonly needsTtyScan: boolean;
  isAvailable(): boolean;
  detectProvenance(cwd: string): Partial<ScreenProvenance> | null;
  pollLiveAgents(
    ttyAgents: Map<string, TtyAgentInfo>,
    firstSeenMap: Map<string, number>,
  ): TerminalPollResult | Promise<TerminalPollResult>;
  focus(target: ResolvedTerminalTarget): TerminalActionResult;
  dispatch(opts: {
    target: ResolvedTerminalTarget;
    harness?: string;
    prompt: string;
  }): TerminalActionResult;
}
```

### Method & Property Notes

- **`provider` / `displayName`**: Lowercase ID (e.g. `"ghostty"`) and UI button/badge label (e.g. `"Ghostty"`).
- **`needsTtyScan`**: Set to `true` if your adapter relies on `src/terminals/tty.ts` (`detectLiveAgentsByTty()`) to match running CLI agents (`claude`, `codex`, `agy`, `opencode`, `pi`, etc.) to terminal panes by TTY. Set to `false` if your terminal natively reports foreground/process state (like Rex).
- **`isAvailable()`**: Fast, non-blocking check returning `true` only when the terminal is actually running/reachable. Always guard with `process.env.MAISTRO_DEV !== "1"` and **never** invoke a command (like bare `osascript -e 'tell application "..."'`) that would launch a closed app.
- **`detectProvenance(cwd)`**: Called inside the agent's shell by the CLI. Return `null` immediately if the current process is not inside your terminal. Otherwise return `{ terminal: "<provider>", terminalWorkspaceId, terminalWorkspaceName, terminalTabId, terminalSurfaceId }`.
- **`pollLiveAgents(ttyAgents, firstSeenMap)`**: Return `{ agents, workspaceNames, knownSurfaceIds }`. Keep subprocess timeouts short (`<= 2000ms`) so polling never stalls other adapters.
- **`focus(target)` / `dispatch(opts)`**: Return `{ ok: true, command? }` or `{ ok: false, error }`.

---

## Checklist for Adding a New Adapter

1. **Add the provider union member** in `src/types.ts`:
   - Extend `TerminalProvider` (e.g. `"cmux" | "ghostty" | "rex" | "<your-terminal>"`) and the `dispatched` / `dispatchedVia` unions.
2. **Create `src/terminals/<name>.ts`**:
   - Implement availability, provenance detection, live agent polling, focus, and prompt dispatch.
   - Reuse `detectAncestorTtys`, `classifyCliAgentProcess`, and `inferPassiveLifecycle` from `src/terminals/tty.ts` if your terminal exposes TTYs or process trees.
3. **Register the adapter** in `src/terminals/index.ts`:
   - Add your `TerminalAdapter` to `TERMINAL_ADAPTERS` and `ADAPTER_BY_PROVIDER`.
   - **Ordering matters:** Place terminals with explicit env vars (e.g. `CMUX_*`, `REX_BLOCK`, or your own env var) *before* `ghosttyAdapter` in `TERMINAL_ADAPTERS`, especially if your shell wraps Ghostty and inherits `TERM_PROGRAM=ghostty`.
   - Update `isTerminalProvider()` and `resolveScreenTerminalTarget()`.
4. **Update persistence validation** in `src/store.ts`:
   - Allow the new provider string in provenance and `dispatched_via` normalization.
5. **Add `maistro doctor` detection** in `src/setup.ts`:
   - Report whether your terminal binary/app is installed and running.
6. **Wire UI display labels** in `ui/`:
   - Add the provider ID to `TerminalProviderId` in `ui/lib/ws.ts`.
   - Add display label handling in `ui/components/ScreenView.tsx`, `ui/components/ScreenList.tsx`, `ui/components/Sidebar.tsx`, and `ui/components/ItemThread.tsx`.
   - Rebuild the frontend with `bun run build:ui`.
7. **Write unit tests** in `tests/<name>.test.ts`:
   - Follow `tests/ghostty.test.ts` and `tests/rex.test.ts`.
   - Tests must pass in CI without your terminal installed (test pure parsers, provenance detection with mocked env vars, lifecycle mapping, and error handling when unavailable).
8. **Verify locally**:
   - Run `bun run typecheck`, `bun run build:ui`, and `bun test`.
   - Smoke-test live provenance capture, focus button, and prompt dispatch in your terminal.
