import { existsSync } from "node:fs";
import type { LiveAgentSession } from "../types.ts";
import type { TtyAgentInfo } from "./tty.ts";

export const CMUX_BIN = "/Applications/cmux.app/Contents/Resources/bin/cmux";

export interface CmuxActionResult {
  ok: boolean;
  error?: string;
  command?: string;
}

export function isCmuxAvailable(): boolean {
  return existsSync(CMUX_BIN);
}

export function pollCmuxLiveAgents(
  ttyAgents: Map<string, TtyAgentInfo>,
  firstSeenMap: Map<string, number>,
): { agents: LiveAgentSession[]; workspaceNames: Map<string, string> } {
  const workspaceNames = new Map<string, string>();
  if (!isCmuxAvailable()) return { agents: [], workspaceNames };

  try {
    const cmuxEnv = { ...process.env, CMUX_QUIET: "1" };
    const treeRes = Bun.spawnSync([CMUX_BIN, "tree", "--all", "--id-format", "both", "--json"], {
      timeout: 2000,
      stdout: "pipe",
      stderr: "pipe",
      env: cmuxEnv,
    });
    if (treeRes.exitCode !== 0) return { agents: [], workspaceNames };

    const tree = JSON.parse(treeRes.stdout.toString()) as {
      windows?: Array<{
        workspaces?: Array<{
          id?: string;
          title?: string;
          selected?: boolean;
          panes?: Array<{
            surfaces?: Array<{
              id?: string;
              type?: string;
              tty?: string | null;
              title?: string;
            }>;
          }>;
        }>;
      }>;
    };

    const openWorkspaces = new Map<string, { name: string; selected: boolean }>();
    const terminalSurfaces: Array<{
      workspaceId: string;
      workspaceName: string;
      selected: boolean;
      surfaceId: string;
      tty: string;
    }> = [];

    for (const win of tree.windows ?? []) {
      for (const ws of win.workspaces ?? []) {
        if (!ws.id) continue;
        const name = (ws.title || "Workspace").trim();
        const selected = Boolean(ws.selected);
        openWorkspaces.set(ws.id, { name, selected });
        workspaceNames.set(ws.id, name);
        for (const pane of ws.panes ?? []) {
          for (const surf of pane.surfaces ?? []) {
            if (!surf.id || surf.type !== "terminal" || !surf.tty) continue;
            terminalSurfaces.push({
              workspaceId: ws.id,
              workspaceName: name,
              selected,
              surfaceId: surf.id,
              tty: surf.tty.replace(/^\/dev\//, ""),
            });
          }
        }
      }
    }

    const bySurface = new Map<string, LiveAgentSession>();
    const historicalBySurface = new Map<
      string,
      { sessionId: string; agent: string; cwd?: string; updatedAt: number }
    >();

    const sessRes = Bun.spawnSync([CMUX_BIN, "sessions", "list", "--json"], {
      timeout: 2000,
      stdout: "pipe",
      stderr: "pipe",
      env: cmuxEnv,
    });
    if (sessRes.exitCode === 0) {
      const parsed = JSON.parse(sessRes.stdout.toString()) as {
        sessions?: Array<{
          session_id?: string;
          agent?: string;
          agent_display_name?: string;
          agent_lifecycle?: string;
          workspace_id?: string;
          surface_id?: string;
          cwd?: string;
          stored_pid_exists?: boolean;
          updated_at_unix?: number;
        }>;
      };

      for (const s of parsed.sessions ?? []) {
        if (!s.workspace_id || !s.session_id) continue;
        const wsInfo = openWorkspaces.get(s.workspace_id);
        if (!wsInfo) continue;

        const updatedAt =
          typeof s.updated_at_unix === "number" ? Math.round(s.updated_at_unix * 1000) : Date.now();
        const key = `${s.workspace_id}:${s.surface_id || "default"}`;

        const prevHist = historicalBySurface.get(key);
        if (!prevHist || prevHist.updatedAt < updatedAt) {
          historicalBySurface.set(key, {
            sessionId: s.session_id,
            agent: s.agent || "agent",
            cwd: s.cwd,
            updatedAt,
          });
        }

        if (s.stored_pid_exists === false) continue;

        const prev = bySurface.get(key);
        if (prev && prev.updatedAt >= updatedAt) continue;

        bySurface.set(key, {
          sessionId: s.session_id,
          provider: "cmux",
          agent: s.agent || "agent",
          displayName: s.agent_display_name || s.agent || "Agent",
          lifecycle: s.agent_lifecycle,
          workspaceId: s.workspace_id,
          workspaceName: wsInfo.name,
          surfaceId: s.surface_id,
          cwd: s.cwd,
          selected: wsInfo.selected,
          updatedAt,
        });
      }
    }

    const activeSynthesizedKeys = new Set<string>();
    for (const surf of terminalSurfaces) {
      const key = `${surf.workspaceId}:${surf.surfaceId}`;
      if (bySurface.has(key)) continue;
      const proc = ttyAgents.get(surf.tty);
      if (!proc) continue;

      const seenKey = `cmux:${key}`;
      activeSynthesizedKeys.add(seenKey);
      const hist = historicalBySurface.get(key);
      const matchingHist = hist && hist.agent === proc.agent ? hist : undefined;
      let firstSeen = firstSeenMap.get(seenKey);
      if (!firstSeen) {
        firstSeen = matchingHist?.updatedAt ?? Date.now();
        firstSeenMap.set(seenKey, firstSeen);
      }

      bySurface.set(key, {
        sessionId: matchingHist?.sessionId ?? `surface:${surf.surfaceId}`,
        provider: "cmux",
        agent: proc.agent,
        displayName: proc.displayName,
        lifecycle: "running",
        workspaceId: surf.workspaceId,
        workspaceName: surf.workspaceName,
        surfaceId: surf.surfaceId,
        cwd: matchingHist?.cwd,
        tty: surf.tty,
        selected: surf.selected,
        updatedAt: firstSeen,
      });
    }

    for (const k of Array.from(firstSeenMap.keys())) {
      if (k.startsWith("cmux:") && !activeSynthesizedKeys.has(k)) {
        firstSeenMap.delete(k);
      }
    }

    return { agents: Array.from(bySurface.values()), workspaceNames };
  } catch {
    return { agents: [], workspaceNames };
  }
}

export function focusCmuxTarget(workspaceId?: string, panelId?: string): CmuxActionResult {
  const wsId = workspaceId?.trim();
  const pId = panelId?.trim();
  if (!wsId && !pId) {
    return { ok: false, error: "Missing workspaceId or panelId" };
  }
  if (!isCmuxAvailable()) {
    return { ok: false, error: "cmux CLI not found" };
  }

  const cmuxEnv = { ...process.env, CMUX_QUIET: "1" };
  const fallbackCmd = wsId ? `cmux workspace select ${wsId}` : `cmux focus-panel --panel ${pId}`;

  if (wsId) {
    const res = Bun.spawnSync([CMUX_BIN, "workspace", "select", wsId], {
      timeout: 3000,
      stdout: "pipe",
      stderr: "pipe",
      env: cmuxEnv,
    });
    if (res.exitCode !== 0) {
      const rawErr = res.stderr.toString().trim() || `cmux workspace select exited with ${res.exitCode}`;
      const friendly = rawErr.includes("Access denied")
        ? "cmux socket only allows processes started inside cmux. Enable external/password socket access in cmux Settings (command copied)."
        : rawErr;
      return { ok: false, error: friendly, command: fallbackCmd };
    }
  }

  if (pId) {
    const args = [CMUX_BIN, "focus-panel", "--panel", pId];
    if (wsId) args.push("--workspace", wsId);
    const res = Bun.spawnSync(args, {
      timeout: 3000,
      stdout: "pipe",
      stderr: "pipe",
      env: cmuxEnv,
    });
    if (res.exitCode !== 0) {
      const rawErr = res.stderr.toString().trim() || `cmux focus-panel exited with ${res.exitCode}`;
      const friendly = rawErr.includes("Access denied")
        ? "cmux socket only allows processes started inside cmux. Enable external/password socket access in cmux Settings (command copied)."
        : rawErr;
      return { ok: false, error: friendly, command: fallbackCmd };
    }
  }

  return { ok: true };
}

export function dispatchCmuxPrompt(opts: {
  workspaceId?: string;
  surfaceId?: string;
  harness?: string;
  prompt: string;
}): CmuxActionResult {
  if (!isCmuxAvailable()) {
    return { ok: false, error: "cmux CLI not found" };
  }
  const target = opts.surfaceId?.trim() || opts.workspaceId?.trim();
  if (!target) {
    return { ok: false, error: "Missing cmux surfaceId or workspaceId" };
  }
  const cmuxEnv = { ...process.env, CMUX_QUIET: "1" };
  const harness = (opts.harness || "").toLowerCase();
  const supportsHookWake = harness === "claude" || harness === "codex";

  const res = supportsHookWake
    ? Bun.spawnSync([CMUX_BIN, "agent", "message", target, "--from", "maistro", "--", opts.prompt], {
        timeout: 5000,
        stdout: "pipe",
        stderr: "pipe",
        env: cmuxEnv,
      })
    : Bun.spawnSync(
        [
          CMUX_BIN,
          "paste",
          ...(opts.workspaceId ? ["--workspace", opts.workspaceId] : []),
          ...(opts.surfaceId ? ["--surface", opts.surfaceId] : []),
          "--submit",
          "-",
        ],
        {
          timeout: 5000,
          stdin: new TextEncoder().encode(opts.prompt),
          stdout: "pipe",
          stderr: "pipe",
          env: cmuxEnv,
        },
      );

  if (res.exitCode === 0) return { ok: true };
  return {
    ok: false,
    error: res.stderr?.toString().trim() || `cmux dispatch exited with ${res.exitCode}`,
  };
}
