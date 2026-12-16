import { describe, expect, test } from "bun:test";
import {
  classifyCliAgentProcess,
  deriveGhosttyWorkspaceName,
  resolveScreenTerminalTarget,
} from "../src/terminals/index.ts";
import type { GhosttyTerminalInfo } from "../src/terminals/ghostty.ts";
import { inferPassiveLifecycle } from "../src/terminals/tty.ts";

describe("Ghostty & unified terminal provider", () => {
  test("classifies CLI agent processes including agy/agx, claude, codex, opencode, pi", () => {
    expect(classifyCliAgentProcess("agy --dangerously-skip-permissions")).toEqual({
      agent: "antigravity",
      displayName: "Antigravity",
    });
    expect(classifyCliAgentProcess("/usr/local/bin/agx")).toEqual({
      agent: "antigravity",
      displayName: "Antigravity",
    });
    expect(classifyCliAgentProcess("/opt/homebrew/bin/claude --model opus")).toEqual({
      agent: "claude",
      displayName: "Claude",
    });
    expect(classifyCliAgentProcess("claude daemon")).toBeNull();
    expect(classifyCliAgentProcess("codex --full-auto")).toEqual({
      agent: "codex",
      displayName: "Codex",
    });
    expect(classifyCliAgentProcess("codex app-server")).toBeNull();
    expect(classifyCliAgentProcess("/bin/zsh")).toBeNull();
  });

  test("derives smart Ghostty workspace names from custom titles or worktree/repo cwd", () => {
    const base: GhosttyTerminalInfo = {
      windowId: "win-1",
      windowName: "agx",
      tabId: "tab-1",
      tabName: "agx",
      tabIndex: 1,
      tabSelected: true,
      terminalId: "term-uuid-1",
      terminalName: "agx",
      cwd: "/Users/avi/Development/code/Ai/maistro-flow",
      pid: 1234,
      tty: "ttys003",
    };
    expect(deriveGhosttyWorkspaceName(base)).toBe("maistro-flow");

    expect(
      deriveGhosttyWorkspaceName({
        ...base,
        cwd: "/Users/avi/Development/code/Ai/maistro-flow/.worktrees/ghostty-support",
      }),
    ).toBe("maistro-flow/ghostty-support");

    expect(
      deriveGhosttyWorkspaceName({
        ...base,
        tabName: "Payments Refactor",
      }),
    ).toBe("Payments Refactor");
  });

  test("resolves Ghostty and cmux screen terminal targets cleanly", () => {
    expect(
      resolveScreenTerminalTarget({
        terminal: "ghostty",
        terminalWorkspaceId: "tab-1",
        terminalWorkspaceName: "maistro-flow",
        terminalTabId: "tab-1",
        terminalSurfaceId: "4007577E-124E-4463-BB22-8E2D3286E063",
      }),
    ).toEqual({
      provider: "ghostty",
      workspaceId: "tab-1",
      workspaceName: "maistro-flow",
      tabId: "tab-1",
      surfaceId: "4007577E-124E-4463-BB22-8E2D3286E063",
    });

    expect(
      resolveScreenTerminalTarget({
        cmuxWorkspaceId: "ws-1",
        cmuxWorkspaceName: "My Workspace",
        cmuxPanelId: "panel-1",
        cmuxSurfaceId: "surf-1",
      }),
    ).toEqual({
      provider: "cmux",
      workspaceId: "ws-1",
      workspaceName: "My Workspace",
      tabId: undefined,
      panelId: "panel-1",
      surfaceId: "surf-1",
    });

    expect(resolveScreenTerminalTarget({ cwd: "/tmp" })).toBeNull();
  });

  test("infers passive lifecycle from terminal title glyphs", () => {
    expect(inferPassiveLifecycle("claude", "⠋ Running tests")).toBe("working");
    expect(inferPassiveLifecycle("claude", "🔔 Waiting for approval")).toBe("waiting");
    expect(inferPassiveLifecycle("antigravity", "agx")).toBe("running");
  });
});
