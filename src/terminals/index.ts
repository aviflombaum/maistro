import type { LiveAgentSession, ScreenProvenance, TerminalProvider } from "../types.ts";
import { dispatchCmuxPrompt, focusCmuxTarget, isCmuxAvailable, pollCmuxLiveAgents } from "./cmux.ts";
import {
  deriveGhosttyWorkspaceName,
  focusGhosttyTerminal,
  isGhosttyRunning,
  pollGhosttyLiveAgents,
  resolveGhosttyTerminalByTtys,
  sendGhosttyPrompt,
} from "./ghostty.ts";
import {
  detectRexProvenance,
  dispatchRexPrompt,
  focusRexTarget,
  getRexBin,
  isRexRunning,
  pollRexLiveAgents,
} from "./rex.ts";
import { detectAncestorTtys, detectLiveAgentsByTty, type TtyAgentInfo } from "./tty.ts";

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
export {
  getRexBin,
  getRexSocketPath,
  isRexRunning,
  deriveRexWorkspaceName,
  classifyRexAgent,
  mapRexProgramStatusLifecycle,
  detectRexProvenance,
  pollRexLiveAgents,
  focusRexTarget,
  dispatchRexPrompt,
} from "./rex.ts";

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

export interface TerminalPollResult {
  agents: LiveAgentSession[];
  workspaceNames: Map<string, string>;
  knownSurfaceIds: Set<string>;
}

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

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

const cmuxAdapter: TerminalAdapter = {
  provider: "cmux",
  displayName: "cmux",
  needsTtyScan: true,
  isAvailable: () => process.env.MAISTRO_DEV !== "1" && isCmuxAvailable(),
  detectProvenance: () => {
    const cmuxWorkspaceId = nonEmpty(process.env.CMUX_WORKSPACE_ID);
    const cmuxTabId = nonEmpty(process.env.CMUX_TAB_ID);
    const cmuxPanelId = nonEmpty(process.env.CMUX_PANEL_ID);
    const cmuxSurfaceId = nonEmpty(process.env.CMUX_SURFACE_ID);
    if (!cmuxWorkspaceId && !cmuxSurfaceId && !cmuxPanelId) return null;
    return {
      terminal: "cmux",
      ...(cmuxWorkspaceId ? { cmuxWorkspaceId, terminalWorkspaceId: cmuxWorkspaceId } : {}),
      ...(cmuxTabId ? { cmuxTabId, terminalTabId: cmuxTabId } : {}),
      ...(cmuxPanelId ? { cmuxPanelId } : {}),
      ...(cmuxSurfaceId ? { cmuxSurfaceId, terminalSurfaceId: cmuxSurfaceId } : {}),
    };
  },
  pollLiveAgents: (ttyAgents, firstSeenMap) => pollCmuxLiveAgents(ttyAgents, firstSeenMap),
  focus: (target) => focusCmuxTarget(target.workspaceId, target.panelId || target.surfaceId),
  dispatch: ({ target, harness, prompt }) =>
    dispatchCmuxPrompt({
      workspaceId: target.workspaceId,
      surfaceId: target.surfaceId || target.panelId,
      harness,
      prompt,
    }),
};

const rexAdapter: TerminalAdapter = {
  provider: "rex",
  displayName: "Rex",
  needsTtyScan: false,
  isAvailable: () => process.env.MAISTRO_DEV !== "1" && isRexRunning(),
  detectProvenance: (cwd) => detectRexProvenance(cwd),
  pollLiveAgents: (_ttyAgents, firstSeenMap) => pollRexLiveAgents(firstSeenMap),
  focus: (target) => focusRexTarget(target.workspaceId, target.surfaceId || target.panelId),
  dispatch: ({ target, prompt }) =>
    dispatchRexPrompt({
      sessionId: target.workspaceId,
      blockId: target.surfaceId || target.panelId,
      prompt,
    }),
};

const ghosttyAdapter: TerminalAdapter = {
  provider: "ghostty",
  displayName: "Ghostty",
  needsTtyScan: true,
  isAvailable: () => process.env.MAISTRO_DEV !== "1" && isGhosttyRunning(),
  detectProvenance: (cwd) => {
    const isGhostty =
      process.env.TERM_PROGRAM?.toLowerCase() === "ghostty" ||
      Boolean(nonEmpty(process.env.GHOSTTY_SURFACE_ID));
    if (!isGhostty) return null;
    const ttys = detectAncestorTtys();
    const ghosttyTerm = resolveGhosttyTerminalByTtys(ttys, cwd);
    return {
      terminal: "ghostty",
      ...(ghosttyTerm
        ? {
            terminalSurfaceId: ghosttyTerm.terminalId,
            terminalTabId: ghosttyTerm.tabId,
            terminalWorkspaceId: ghosttyTerm.tabId || ghosttyTerm.windowId,
            terminalWorkspaceName: deriveGhosttyWorkspaceName(ghosttyTerm),
          }
        : {}),
    };
  },
  pollLiveAgents: (ttyAgents, firstSeenMap) => {
    const res = pollGhosttyLiveAgents(ttyAgents, firstSeenMap);
    return {
      agents: res.agents,
      workspaceNames: res.workspaceNames,
      knownSurfaceIds: res.terminalIds,
    };
  },
  focus: (target) =>
    focusGhosttyTerminal(target.surfaceId || target.panelId, target.tabId || target.workspaceId),
  dispatch: ({ target, prompt }) => {
    const terminalId = target.surfaceId?.trim();
    if (!terminalId) {
      return { ok: false, error: "Missing Ghostty terminalId for dispatch" };
    }
    return sendGhosttyPrompt(terminalId, prompt, true);
  },
};

// Order matters for detectTerminalProvenance: explicit env-var terminals (cmux, rex) before ghostty.
export const TERMINAL_ADAPTERS: readonly TerminalAdapter[] = [
  cmuxAdapter,
  rexAdapter,
  ghosttyAdapter,
];

const ADAPTER_BY_PROVIDER: Record<TerminalProvider, TerminalAdapter> = {
  cmux: cmuxAdapter,
  ghostty: ghosttyAdapter,
  rex: rexAdapter,
};

export function isTerminalProvider(value: unknown): value is TerminalProvider {
  return value === "cmux" || value === "ghostty" || value === "rex";
}

export function getTerminalAdapter(provider: TerminalProvider): TerminalAdapter {
  return ADAPTER_BY_PROVIDER[provider];
}

export function getTerminalDisplayName(provider?: TerminalProvider | string | null): string {
  if (isTerminalProvider(provider)) return ADAPTER_BY_PROVIDER[provider].displayName;
  return "cmux";
}

export function isTerminalProviderAvailable(provider: TerminalProvider): boolean {
  return ADAPTER_BY_PROVIDER[provider].isAvailable();
}

export function detectTerminalProvenance(cwd: string): Partial<ScreenProvenance> | null {
  for (const adapter of TERMINAL_ADAPTERS) {
    const detected = adapter.detectProvenance(cwd);
    if (detected) return detected;
  }
  return null;
}

export function resolveScreenTerminalTarget(
  provenance?: ScreenProvenance,
): ResolvedTerminalTarget | null {
  if (!provenance) return null;

  if (provenance.terminal === "rex" || provenance.terminal === "ghostty") {
    const surfaceId = provenance.terminalSurfaceId?.trim();
    const workspaceId = provenance.terminalWorkspaceId?.trim() || provenance.terminalTabId?.trim();
    if (!surfaceId && !workspaceId) return null;
    return {
      provider: provenance.terminal,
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

export async function pollAllLiveAgents(firstSeenMap: Map<string, number>): Promise<{
  agents: LiveAgentSession[];
  workspaceNamesByProvider: Map<TerminalProvider, Map<string, string>>;
  knownSurfaceIdsByProvider: Map<TerminalProvider, Set<string>>;
}> {
  const workspaceNamesByProvider = new Map<TerminalProvider, Map<string, string>>();
  const knownSurfaceIdsByProvider = new Map<TerminalProvider, Set<string>>();

  const available = TERMINAL_ADAPTERS.filter((a) => a.isAvailable());
  if (available.length === 0) {
    return { agents: [], workspaceNamesByProvider, knownSurfaceIdsByProvider };
  }

  const ttyAgents = available.some((a) => a.needsTtyScan)
    ? detectLiveAgentsByTty()
    : new Map<string, TtyAgentInfo>();

  const results = await Promise.all(
    available.map(async (adapter) => ({
      provider: adapter.provider,
      res: await adapter.pollLiveAgents(ttyAgents, firstSeenMap),
    })),
  );

  const agents: LiveAgentSession[] = [];
  for (const { provider, res } of results) {
    agents.push(...res.agents);
    workspaceNamesByProvider.set(provider, res.workspaceNames);
    knownSurfaceIdsByProvider.set(provider, res.knownSurfaceIds);
  }

  agents.sort(
    (a, b) => (b.selected ? 1 : 0) - (a.selected ? 1 : 0) || b.updatedAt - a.updatedAt,
  );

  return { agents, workspaceNamesByProvider, knownSurfaceIdsByProvider };
}

export function focusTerminalTarget(opts: {
  provider?: TerminalProvider;
  workspaceId?: string;
  tabId?: string;
  panelId?: string;
  surfaceId?: string;
}): TerminalActionResult {
  const provider: TerminalProvider = opts.provider ?? "cmux";
  return getTerminalAdapter(provider).focus({
    provider,
    workspaceId: opts.workspaceId,
    tabId: opts.tabId,
    panelId: opts.panelId,
    surfaceId: opts.surfaceId,
  });
}

export function dispatchTerminalPrompt(opts: {
  provider: TerminalProvider;
  workspaceId?: string;
  surfaceId?: string;
  harness?: string;
  prompt: string;
}): TerminalActionResult {
  return getTerminalAdapter(opts.provider).dispatch({
    target: {
      provider: opts.provider,
      workspaceId: opts.workspaceId,
      surfaceId: opts.surfaceId,
    },
    harness: opts.harness,
    prompt: opts.prompt,
  });
}
