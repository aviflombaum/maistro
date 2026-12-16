import { describe, expect, test } from "bun:test";
import {
  TERMINAL_ADAPTERS,
  classifyRexAgent,
  deriveRexWorkspaceName,
  getTerminalAdapter,
  getTerminalDisplayName,
  isTerminalProvider,
  mapRexProgramStatusLifecycle,
  resolveScreenTerminalTarget,
} from "../src/terminals/index.ts";

describe("Rex terminal adapter & converged TerminalAdapter registry", () => {
  test("registers cmux, rex, and ghostty adapters cleanly", () => {
    const providers = TERMINAL_ADAPTERS.map((a) => a.provider);
    expect(providers).toEqual(["cmux", "rex", "ghostty"]);
    expect(isTerminalProvider("rex")).toBe(true);
    expect(isTerminalProvider("ghostty")).toBe(true);
    expect(isTerminalProvider("cmux")).toBe(true);
    expect(isTerminalProvider("iterm")).toBe(false);
    expect(getTerminalDisplayName("rex")).toBe("Rex");
    expect(getTerminalDisplayName("ghostty")).toBe("Ghostty");
    expect(getTerminalDisplayName("cmux")).toBe("cmux");
    expect(getTerminalAdapter("rex").needsTtyScan).toBe(false);
  });

  test("classifies Rex agents from native block.process foreground, ancestors, or OSC 7501 status", () => {
    expect(
      classifyRexAgent({
        foreground: {
          pid: 8571,
          name: "agy",
          path: "/Users/dev/.local/bin/agy",
          argv0: "agy",
          cwd: "/Users/dev/Development/code/AI/maistro",
        },
        ancestors: [{ pid: 8253, name: "zsh", argv0: "-zsh", cwd: "/Users/dev" }],
      }),
    ).toEqual({
      agent: "antigravity",
      displayName: "Antigravity",
      pid: 8571,
      cwd: "/Users/dev/Development/code/AI/maistro",
    });

    // When a CLI agent spawns a child command like `bun test`, ancestor classification still finds it
    expect(
      classifyRexAgent({
        foreground: {
          pid: 9999,
          name: "bun",
          argv0: "bun",
          cwd: "/Users/dev/Development/code/AI/maistro/.worktrees/rex-support",
        },
        ancestors: [
          {
            pid: 8888,
            name: "claude",
            path: "/opt/homebrew/bin/claude",
            argv0: "claude",
            cwd: "/Users/dev/Development/code/AI/maistro/.worktrees/rex-support",
          },
        ],
      }),
    ).toEqual({
      agent: "claude",
      displayName: "Claude",
      pid: 8888,
      cwd: "/Users/dev/Development/code/AI/maistro/.worktrees/rex-support",
    });

    // Fallback to OSC 7501 program_status effective_app
    expect(
      classifyRexAgent(
        { foreground: { pid: 1001, name: "node", cwd: "/tmp/demo" } },
        [{ state: "working", effective_app: "codex", owner: { pid: 1001, name: "node" } }],
      ),
    ).toEqual({
      agent: "codex",
      displayName: "Codex",
      pid: 1001,
      cwd: "/tmp/demo",
    });

    // Plain shell returns null
    expect(
      classifyRexAgent({
        foreground: { pid: 100, name: "zsh", argv0: "-zsh", cwd: "/Users/dev" },
      }),
    ).toBeNull();
  });

  test("maps OSC 7501 program_status records to mAIstro lifecycle states", () => {
    expect(mapRexProgramStatusLifecycle([{ state: "working", app: "antigravity" }])).toBe("working");
    expect(mapRexProgramStatusLifecycle([{ state: "blocked", kind: "permission" }])).toBe("waiting");
    expect(mapRexProgramStatusLifecycle([{ state: "waiting" }])).toBe("waiting");
    expect(mapRexProgramStatusLifecycle([{ state: "idle" }])).toBe("running");
    expect(mapRexProgramStatusLifecycle([])).toBe("running");
  });

  test("derives Rex workspace names from cwd/worktree, custom window label, or session label", () => {
    expect(
      deriveRexWorkspaceName({
        sessionLabel: "misty-cliff",
        windowLabel: "Window 58c7c10a",
        cwd: "/Users/dev/Development/code/AI/maistro/.worktrees/rex-support",
      }),
    ).toBe("maistro/rex-support");

    expect(
      deriveRexWorkspaceName({
        sessionLabel: "misty-cliff",
        windowLabel: "Window 58c7c10a",
        cwd: "/Users/dev/Development/code/AI/maistro",
      }),
    ).toBe("maistro");

    expect(
      deriveRexWorkspaceName({
        sessionLabel: "misty-cliff",
        windowLabel: "API Server",
      }),
    ).toBe("API Server");

    expect(
      deriveRexWorkspaceName({
        sessionLabel: "misty-cliff",
        windowLabel: "Window 58c7c10a",
      }),
    ).toBe("misty-cliff");
  });

  test("resolves Rex screen terminal target cleanly", () => {
    expect(
      resolveScreenTerminalTarget({
        terminal: "rex",
        terminalWorkspaceId: "session:01a22a51-0a08-7213-957b-9a812ae2c458",
        terminalWorkspaceName: "maistro",
        terminalTabId: "window:01a22a51-0a24-7850-9782-36f258c7c10a",
        terminalSurfaceId: "block:01a22a51-0a08-7320-91c7-e39399fa2336",
      }),
    ).toEqual({
      provider: "rex",
      workspaceId: "session:01a22a51-0a08-7213-957b-9a812ae2c458",
      workspaceName: "maistro",
      tabId: "window:01a22a51-0a24-7850-9782-36f258c7c10a",
      surfaceId: "block:01a22a51-0a08-7320-91c7-e39399fa2336",
    });
  });
});
