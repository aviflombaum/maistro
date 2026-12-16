import type { LiveAgentSession, ScreenProvenance, TerminalProvider } from "../types.ts";
import { dispatchCmuxPrompt, focusCmuxTarget, isCmuxAvailable, pollCmuxLiveAgents } from "./cmux.ts";
import { focusGhosttyTerminal, isGhosttyRunning, pollGhosttyLiveAgents, sendGhosttyPrompt } from "./ghostty.ts";
import { detectLiveAgentsByTty } from "./tty.ts";

export {
  detectAncestorTtys,
  detectCurrentTty,
  classifyCliAgentProcess,
  detectLiveAgentsByTty,
} from "./tty.ts";
export {
  isGhosttyRunning,
  listGhosttyTerminals,
  pollGhosttyLiveAgents,
  resolveGhosttyTerminalByTty,
  resolveGhosttyTerminalByTtys,
  deriveGhosttyWorkspaceName,
  focusGhosttyTerminal,
  sendGhosttyPrompt,
} from "./ghostty.ts";
export { CMUX_BIN, isCmuxAvailable, focusCmuxTarget, dispatchCmuxPrompt } from "./cmux.ts";

export interface ResolvedTerminalTarget {
  provider: TerminalProvider;
  workspaceId?: string;
  workspaceName?: string;
  tabId?: string;
  panelId?: string;
  surfaceId?: string;
}

export interface TerminalActionResult {
  ok: boolean;
  error?: string;
  command?: string;
}

export function resolveScreenTerminalTarget(
  provenance?: ScreenProvenance,
): ResolvedTerminalTarget | null {
  if (!provenance) return null;

  if (provenance.terminal === "ghostty") {
    const surfaceId = provenance.terminalSurfaceId?.trim();
    const workspaceId = provenance.terminalWorkspaceId?.trim() || provenance.terminalTabId?.trim();
    if (!surfaceId && !workspaceId) return null;
    return {
      provider: "ghostty",
      workspaceId,
      workspaceName: provenance.terminalWorkspaceName?.trim(),
      tabId: provenance.terminalTabId?.trim(),
      surfaceId,
    };
  }

  const cmuxWorkspaceId = provenance.cmuxWorkspaceId?.trim();
  const cmuxSurfaceId = provenance.cmuxSurfaceId?.trim();
  const cmuxPanelId = provenance.cmuxPanelId?.trim();
  if (provenance.terminal === "cmux" || cmuxWorkspaceId || cmuxSurfaceId || cmuxPanelId) {
    return {
      provider: "cmux",
      workspaceId: cmuxWorkspaceId || provenance.terminalWorkspaceId?.trim(),
      workspaceName: provenance.cmuxWorkspaceName?.trim() || provenance.terminalWorkspaceName?.trim(),
      tabId: provenance.cmuxTabId?.trim() || provenance.terminalTabId?.trim(),
      panelId: cmuxPanelId,
      surfaceId: cmuxSurfaceId || provenance.terminalSurfaceId?.trim(),
    };
  }

  return null;
}

export function pollAllLiveAgents(firstSeenMap: Map<string, number>): {
  agents: LiveAgentSession[];
  cmuxWorkspaceNames: Map<string, string>;
  ghosttyWorkspaceNames: Map<string, string>;
} {
  const cmuxAvail = isCmuxAvailable();
  const ghosttyRunning = isGhosttyRunning();

  if (!cmuxAvail && !ghosttyRunning) {
    return {
      agents: [],
      cmuxWorkspaceNames: new Map(),
      ghosttyWorkspaceNames: new Map(),
    };
  }

  const ttyAgents = detectLiveAgentsByTty();
  const cmux = cmuxAvail
    ? pollCmuxLiveAgents(ttyAgents, firstSeenMap)
    : { agents: [], workspaceNames: new Map<string, string>() };
  const ghostty = ghosttyRunning
    ? pollGhosttyLiveAgents(ttyAgents, firstSeenMap)
    : { agents: [], workspaceNames: new Map<string, string>() };

  const merged = [...cmux.agents, ...ghostty.agents].sort(
    (a, b) => (b.selected ? 1 : 0) - (a.selected ? 1 : 0) || b.updatedAt - a.updatedAt,
  );

  return {
    agents: merged,
    cmuxWorkspaceNames: cmux.workspaceNames,
    ghosttyWorkspaceNames: ghostty.workspaceNames,
  };
}

export function focusTerminalTarget(opts: {
  provider?: TerminalProvider;
  workspaceId?: string;
  tabId?: string;
  panelId?: string;
  surfaceId?: string;
}): TerminalActionResult {
  const provider: TerminalProvider = opts.provider ?? "cmux";
  if (provider === "ghostty") {
    return focusGhosttyTerminal(opts.surfaceId || opts.panelId, opts.tabId || opts.workspaceId);
  }
  return focusCmuxTarget(opts.workspaceId, opts.panelId || opts.surfaceId);
}

export function dispatchTerminalPrompt(opts: {
  provider: TerminalProvider;
  workspaceId?: string;
  surfaceId?: string;
  harness?: string;
  prompt: string;
}): TerminalActionResult {
  if (opts.provider === "ghostty") {
    const terminalId = opts.surfaceId?.trim();
    if (!terminalId) {
      return { ok: false, error: "Missing Ghostty terminalId for dispatch" };
    }
    return sendGhosttyPrompt(terminalId, opts.prompt, true);
  }
  return dispatchCmuxPrompt({
    workspaceId: opts.workspaceId,
    surfaceId: opts.surfaceId,
    harness: opts.harness,
    prompt: opts.prompt,
  });
}
