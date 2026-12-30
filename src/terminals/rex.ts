import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { LiveAgentSession, ScreenProvenance } from "../types.ts";
import { classifyCliAgentProcess } from "./tty.ts";

export interface RexProcessEntry {
  pid?: number;
  name?: string;
  path?: string;
  invoked_path?: string;
  argv0?: string;
  cwd?: string;
}

export interface RexProcessInfo {
  foreground?: RexProcessEntry | null;
  ancestors?: RexProcessEntry[] | null;
  child?: RexProcessEntry | null;
  last_exit?: { code?: number; signal?: string } | null;
}

export interface RexProgramStatusRecord {
  state?: string;
  kind?: string;
  app?: string;
  effective_app?: string;
  msg?: string;
  updated_at?: string;
  owner?: { pid?: number; name?: string };
}

export interface RexActionResult {
  ok: boolean;
  error?: string;
  command?: string;
}

const GENERIC_REX_WINDOW_RE = /^window\s+[0-9a-f]{6,}$/i;

export function getRexBin(): string | null {
  const candidates = [
    process.env.REX_BIN_DIR ? join(process.env.REX_BIN_DIR, "rex") : null,
    join(
      homedir(),
      "Library",
      "Application Support",
      "com.superlogical.rex",
      "RexServer",
      "Versions",
      "Current",
      "Rex Server.app",
      "Contents",
      "MacOS",
      "rex",
    ),
    "/Applications/Rex.app/Contents/MacOS/rex",
    "/opt/homebrew/bin/rex",
    "/usr/local/bin/rex",
    Bun.which("rex"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

export function getRexSocketPath(): string {
  const raw = process.env.REX_SERVER?.trim();
  if (raw?.startsWith("unix://")) {
    try {
      return decodeURIComponent(raw.slice("unix://".length));
    } catch {
      return raw.slice("unix://".length);
    }
  }
  return join(homedir(), "Library", "Application Support", "rex", "server.sock");
}

/**
 * Guard every Rex CLI call so mAIstro NEVER auto-starts Rex Server when
 * the user does not have Rex running.
 */
export function isRexRunning(): boolean {
  if (!getRexBin()) return false;
  return existsSync(getRexSocketPath());
}

function runRex(
  args: string[],
  opts: { timeoutMs?: number; stdin?: string } = {},
): { ok: boolean; stdout: string; stderr: string; exitCode: number } {
  const bin = getRexBin();
  if (!bin) {
    return { ok: false, stdout: "", stderr: "rex CLI not found", exitCode: -1 };
  }
  try {
    const res = Bun.spawnSync([bin, "--autostart=false", ...args], {
      timeout: opts.timeoutMs ?? 2500,
      stdout: "pipe",
      stderr: "pipe",
      ...(opts.stdin !== undefined ? { stdin: new TextEncoder().encode(opts.stdin) } : {}),
    });
    return {
      ok: res.exitCode === 0,
      stdout: res.stdout.toString(),
      stderr: res.stderr.toString().trim(),
      exitCode: res.exitCode ?? -1,
    };
  } catch (err) {
    return {
      ok: false,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: -1,
    };
  }
}

function parseJson<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

export function deriveRexWorkspaceName(opts: {
  sessionLabel?: string;
  windowLabel?: string;
  cwd?: string;
}): string {
  const cwd = opts.cwd?.trim();
  if (cwd) {
    const base = basename(cwd);
    const parent = basename(dirname(cwd));
    if (parent === ".worktrees") {
      const repo = basename(dirname(dirname(cwd)));
      if (repo) return `${repo}/${base}`;
    }
    if (base) return base;
  }
  const win = opts.windowLabel?.trim();
  if (win && !GENERIC_REX_WINDOW_RE.test(win)) {
    return win;
  }
  return opts.sessionLabel?.trim() || "Rex";
}

export function classifyRexAgent(
  proc: RexProcessInfo | null,
  statusRecords?: RexProgramStatusRecord[],
): { agent: string; displayName: string; pid?: number; cwd?: string } | null {
  const entries: RexProcessEntry[] = [];
  if (proc?.foreground) entries.push(proc.foreground);
  if (Array.isArray(proc?.ancestors)) entries.push(...proc.ancestors);
  if (proc?.child) entries.push(proc.child);

  const fallbackCwd = entries.find((e) => e.cwd?.trim())?.cwd?.trim();

  for (const entry of entries) {
    const candidate = [entry.argv0, entry.path, entry.name].find((v) => v && v.trim()) || "";
    const match = classifyCliAgentProcess(candidate);
    if (match) {
      return {
        ...match,
        pid: entry.pid,
        cwd: entry.cwd?.trim() || fallbackCwd,
      };
    }
  }

  // Fallback to OSC 7501 program_status app reporting (e.g. "antigravity", "claude", "codex")
  if (Array.isArray(statusRecords)) {
    for (const rec of statusRecords) {
      const appName = (rec.effective_app || rec.app || rec.owner?.name || "").trim();
      if (!appName) continue;
      const match = classifyCliAgentProcess(appName);
      if (match) {
        return {
          ...match,
          pid: rec.owner?.pid,
          cwd: fallbackCwd,
        };
      }
    }
  }

  return null;
}

export function mapRexProgramStatusLifecycle(
  records?: RexProgramStatusRecord[],
): "working" | "waiting" | "running" {
  if (!Array.isArray(records) || records.length === 0) return "running";
  // Prefer the most recent record with a recognized state
  for (let i = records.length - 1; i >= 0; i--) {
    const state = (records[i]?.state || "").toLowerCase().trim();
    if (state === "working" || state === "running" || state === "busy") {
      return "working";
    }
    if (state === "blocked" || state === "waiting" || state === "needs_input" || state === "permission") {
      return "waiting";
    }
  }
  return "running";
}

export type RexProvenanceResolution =
  | { matched: LiveAgentSession; replacedStale: boolean }
  | { keepEnv: true }
  | { staleDrop: true };

function normalizeFsPath(p?: string): string {
  const trimmed = p?.trim() ?? "";
  if (!trimmed) return "";
  const stripped = trimmed.replace(/\/+$/, "");
  return stripped || "/";
}

function detectEnvHarness(): string | undefined {
  const explicit = process.env.CMUX_AGENT_LAUNCH_KIND?.trim();
  if (explicit) return explicit.toLowerCase();
  if (process.env.ANTIGRAVITY_AGENT) return "antigravity";
  if (process.env.CLAUDECODE) return "claude";
  if (process.env.CODEX_THREAD_ID || process.env.CODEX_SANDBOX) return "codex";
  return undefined;
}

export function resolveLiveRexBlockForProvenance(opts: {
  envBlockId?: string;
  cwd: string;
  harness?: string;
  liveAgents: LiveAgentSession[];
  knownBlockIds?: Set<string>;
}): RexProvenanceResolution {
  const envBlockId = opts.envBlockId?.trim() || undefined;
  const normCwd = normalizeFsPath(opts.cwd);
  const normHarness = opts.harness?.trim().toLowerCase() || undefined;
  const rexAgents = opts.liveAgents.filter((a) => !a.provider || a.provider === "rex");
  const hasKnownBlocks = Boolean(opts.knownBlockIds && opts.knownBlockIds.size > 0);
  const envInKnown = Boolean(envBlockId && opts.knownBlockIds?.has(envBlockId));
  const envLiveAgent = envBlockId ? rexAgents.find((a) => a.surfaceId === envBlockId) : undefined;

  const findUniqueCwdMatch = (harnessFilter?: string): LiveAgentSession | null => {
    if (!normCwd) return null;
    const matches = rexAgents.filter((a) => {
      if (!a.surfaceId) return false;
      if (normalizeFsPath(a.cwd) !== normCwd) return false;
      if (harnessFilter && (a.agent || "").trim().toLowerCase() !== harnessFilter) return false;
      return true;
    });
    return matches.length === 1 ? matches[0]! : null;
  };

  if (normHarness === "codex") {
    if (envLiveAgent) {
      const sameCwd = Boolean(normCwd && normalizeFsPath(envLiveAgent.cwd) === normCwd);
      const sameHarness = (envLiveAgent.agent || "").trim().toLowerCase() === "codex";
      if (sameCwd && sameHarness) {
        return { keepEnv: true };
      }
      const match = findUniqueCwdMatch("codex");
      if (match) {
        return { matched: match, replacedStale: true };
      }
      return { staleDrop: true };
    }

    const match = findUniqueCwdMatch("codex");
    if (match) {
      return { matched: match, replacedStale: Boolean(envBlockId) };
    }
    if (envBlockId && hasKnownBlocks && !envInKnown) {
      return { staleDrop: true };
    }
    return envBlockId ? { keepEnv: true } : { staleDrop: true };
  }

  if (envBlockId) {
    if (envLiveAgent) {
      return { keepEnv: true };
    }
    if (hasKnownBlocks && !envInKnown) {
      const match = findUniqueCwdMatch(normHarness);
      if (match) {
        return { matched: match, replacedStale: true };
      }
      return { staleDrop: true };
    }
    return { keepEnv: true };
  }

  const match = findUniqueCwdMatch(normHarness);
  if (match) {
    return { matched: match, replacedStale: false };
  }
  return { staleDrop: true };
}

export function detectRexProvenance(cwd: string): Partial<ScreenProvenance> | null {
  const blockEnv = process.env.REX_BLOCK?.trim();
  const isRex = Boolean(blockEnv) || process.env.TERM_PROGRAM?.toLowerCase() === "rex";
  if (!isRex) return null;

  let sessionId: string | undefined;
  let windowId: string | undefined;
  let blockId = blockEnv;
  let sessionLabel: string | undefined;
  let matchedWorkspaceName: string | undefined;

  if (isRexRunning()) {
    const whoRes = runRex(["whoami", "--json"], { timeoutMs: 1500 });
    const who = whoRes.ok
      ? parseJson<{ session_id?: string; window_id?: string; block_id?: string }>(whoRes.stdout)
      : null;
    if (who) {
      sessionId = who.session_id?.trim() || sessionId;
      windowId = who.window_id?.trim() || windowId;
      blockId = who.block_id?.trim() || blockId;
    }

    let inspectedLive: ReturnType<typeof inspectRexLiveState> | null = null;
    if (blockEnv || blockId) {
      try {
        inspectedLive = inspectRexLiveState(new Map());
        const resolution = resolveLiveRexBlockForProvenance({
          envBlockId: blockId,
          cwd,
          harness: detectEnvHarness(),
          liveAgents: inspectedLive.agents,
          knownBlockIds: inspectedLive.knownSurfaceIds,
        });
        if ("matched" in resolution) {
          blockId = resolution.matched.surfaceId;
          sessionId = resolution.matched.workspaceId || sessionId;
          windowId =
            (blockId ? inspectedLive.windowIdsBySurface.get(blockId) : undefined) ||
            (resolution.replacedStale ? undefined : windowId);
          matchedWorkspaceName = resolution.matched.workspaceName;
        } else if ("staleDrop" in resolution) {
          blockId = undefined;
          sessionId = undefined;
          windowId = undefined;
        }
      } catch {
        // Fail-safe: keep whatever whoami/env gave us if Rex CLI inspection fails.
      }
    }

    if (sessionId && !matchedWorkspaceName) {
      const fromLive = inspectedLive?.workspaceNames.get(sessionId);
      if (fromLive) {
        sessionLabel = fromLive;
      } else {
        const lsRes = runRex(["ls", "--json"], { timeoutMs: 1500 });
        const ls = lsRes.ok
          ? parseJson<{ sessions?: Array<{ session_id?: string; label?: string }> }>(lsRes.stdout)
          : null;
        sessionLabel = ls?.sessions?.find((s) => s.session_id === sessionId)?.label?.trim();
      }
    }
  }

  const workspaceName = matchedWorkspaceName || deriveRexWorkspaceName({ sessionLabel, cwd });

  return {
    terminal: "rex",
    ...(sessionId ? { terminalWorkspaceId: sessionId } : {}),
    ...(workspaceName ? { terminalWorkspaceName: workspaceName } : {}),
    ...(windowId ? { terminalTabId: windowId } : {}),
    ...(blockId ? { terminalSurfaceId: blockId } : {}),
  };
}

interface RexSessionInspect {
  session_id?: string;
  label?: string;
  active_window_id?: string;
  windows?: Array<{
    window_id?: string;
    label?: string;
    focused_block_id?: string;
    layers?: Array<{
      blocks?: Array<{
        block_id?: string;
        label?: string;
        creator_name?: string;
      }>;
    }>;
  }>;
  clients?: Array<{
    client_id?: string;
    info?: { kind?: string; platform?: string; name?: string };
  }>;
}

function inspectRexLiveState(firstSeenMap: Map<string, number>): {
  agents: LiveAgentSession[];
  workspaceNames: Map<string, string>;
  knownSurfaceIds: Set<string>;
  windowIdsBySurface: Map<string, string>;
} {
  const workspaceNames = new Map<string, string>();
  const knownSurfaceIds = new Set<string>();
  const windowIdsBySurface = new Map<string, string>();
  if (!isRexRunning()) {
    return { agents: [], workspaceNames, knownSurfaceIds, windowIdsBySurface };
  }

  const lsRes = runRex(["ls", "--json"], { timeoutMs: 2000 });
  if (!lsRes.ok) {
    return { agents: [], workspaceNames, knownSurfaceIds, windowIdsBySurface };
  }
  const lsParsed = parseJson<{ sessions?: Array<{ session_id?: string; label?: string }> }>(lsRes.stdout);
  const sessions = lsParsed?.sessions ?? [];
  if (sessions.length === 0) {
    return { agents: [], workspaceNames, knownSurfaceIds, windowIdsBySurface };
  }

  const agents: LiveAgentSession[] = [];
  const activeKeys = new Set<string>();

  for (const sess of sessions) {
    const sessionId = sess.session_id?.trim();
    if (!sessionId) continue;

    const inspectRes = runRex(["session", "inspect", sessionId, "--json"], { timeoutMs: 2000 });
    if (!inspectRes.ok) continue;
    const inspected = parseJson<RexSessionInspect>(inspectRes.stdout);
    if (!inspected) continue;

    const sessionLabel = inspected.label?.trim() || sess.label?.trim();
    const hasAppClient = Boolean(inspected.clients?.some((c) => c.info?.kind === "app"));

    if (sessionLabel) {
      workspaceNames.set(sessionId, sessionLabel);
    }

    for (const win of inspected.windows ?? []) {
      const windowId = win.window_id?.trim();
      const windowLabel = win.label?.trim();
      const isActiveWindow = Boolean(windowId && windowId === inspected.active_window_id);

      for (const layer of win.layers ?? []) {
        for (const block of layer.blocks ?? []) {
          const blockId = block.block_id?.trim();
          if (!blockId || block.creator_name !== "com.superlogical.terminal") continue;

          knownSurfaceIds.add(blockId);
          if (windowId) windowIdsBySurface.set(blockId, windowId);

          const procRes = runRex(["block", "call", "-b", blockId, "process", "{}"], { timeoutMs: 1500 });
          const proc = procRes.ok ? parseJson<RexProcessInfo>(procRes.stdout) : null;

          const statusRes = runRex(["block", "call", "-b", blockId, "program_status", "{}"], {
            timeoutMs: 1500,
          });
          const statusParsed = statusRes.ok
            ? parseJson<{ records?: RexProgramStatusRecord[] }>(statusRes.stdout)
            : null;
          const records = statusParsed?.records ?? [];

          const classified = classifyRexAgent(proc, records);
          const name = deriveRexWorkspaceName({
            sessionLabel,
            windowLabel,
            cwd: classified?.cwd || proc?.foreground?.cwd || proc?.ancestors?.[0]?.cwd,
          });
          workspaceNames.set(blockId, name);
          if (windowId) workspaceNames.set(windowId, name);

          if (!classified) continue;

          const key = `rex:${blockId}`;
          activeKeys.add(key);
          let firstSeen = firstSeenMap.get(key);
          if (!firstSeen) {
            firstSeen = Date.now();
            firstSeenMap.set(key, firstSeen);
          }

          const latestUpdatedAt = records.reduce<number>((acc, rec) => {
            if (!rec.updated_at) return acc;
            const parsedTs = Date.parse(rec.updated_at);
            return Number.isFinite(parsedTs) && parsedTs > acc ? parsedTs : acc;
          }, 0);

          const lifecycle = mapRexProgramStatusLifecycle(records);
          const selected = Boolean(
            hasAppClient && isActiveWindow && blockId === win.focused_block_id,
          );

          agents.push({
            sessionId: key,
            provider: "rex",
            agent: classified.agent,
            displayName: classified.displayName,
            lifecycle,
            workspaceId: sessionId,
            workspaceName: name,
            surfaceId: blockId,
            cwd: classified.cwd,
            selected,
            updatedAt: latestUpdatedAt || firstSeen,
          });
        }
      }
    }
  }

  for (const k of Array.from(firstSeenMap.keys())) {
    if (k.startsWith("rex:") && !activeKeys.has(k)) {
      firstSeenMap.delete(k);
    }
  }

  return { agents, workspaceNames, knownSurfaceIds, windowIdsBySurface };
}

export function pollRexLiveAgents(firstSeenMap: Map<string, number>): {
  agents: LiveAgentSession[];
  workspaceNames: Map<string, string>;
  knownSurfaceIds: Set<string>;
} {
  const { agents, workspaceNames, knownSurfaceIds } = inspectRexLiveState(firstSeenMap);
  return { agents, workspaceNames, knownSurfaceIds };
}

export function focusRexTarget(sessionId?: string, blockId?: string): RexActionResult {
  const sid = sessionId?.trim();
  const bid = blockId?.trim();
  if (!sid && !bid) {
    return { ok: false, error: "Missing Rex sessionId or blockId" };
  }
  if (!isRexRunning()) {
    return { ok: false, error: "Rex Server is not running" };
  }

  // 1. Focus the block inside its session (activates its window/tab too)
  if (sid && bid) {
    const res = runRex(
      ["api", "call", "session.focus_block", JSON.stringify({ session_id: sid, block_id: bid })],
      { timeoutMs: 3000 },
    );
    if (!res.ok) {
      return {
        ok: false,
        error: res.stderr || `rex session.focus_block exited with ${res.exitCode}`,
        command: `rex api call session.focus_block '${JSON.stringify({ session_id: sid, block_id: bid })}'`,
      };
    }
  }

  // 2. Ask connected macOS Rex app client to display the session
  const clientsRes = runRex(["api", "call", "client.list", "{}"], { timeoutMs: 2000 });
  const clientsParsed = clientsRes.ok
    ? parseJson<{
        clients?: Array<{
          client_id?: string;
          info?: { kind?: string; platform?: string; name?: string };
        }>;
      }>(clientsRes.stdout)
    : null;
  const macAppClient = clientsParsed?.clients?.find(
    (c) => c.info?.kind === "app" && c.info?.platform === "macos" && c.client_id,
  );

  if (macAppClient?.client_id && sid) {
    runRex(["-C", macAppClient.client_id, "do", "session.select", `session_id=${sid}`], {
      timeoutMs: 2000,
    });
  }

  // 3. Bring Rex.app to front only when a macOS Rex app client is connected
  if (process.platform === "darwin" && macAppClient) {
    try {
      Bun.spawnSync(["/usr/bin/open", "-a", "Rex"], {
        timeout: 2000,
        stdout: "ignore",
        stderr: "ignore",
      });
    } catch {}
  }

  return { ok: true };
}

export function dispatchRexPrompt(opts: {
  sessionId?: string;
  blockId?: string;
  prompt: string;
}): RexActionResult {
  const sid = opts.sessionId?.trim();
  const bid = opts.blockId?.trim();
  if (!bid) {
    return { ok: false, error: "Missing Rex blockId for dispatch" };
  }
  if (!isRexRunning()) {
    return { ok: false, error: "Rex Server is not running" };
  }

  // Prefer bracketed paste via block.event when session_id is known (bypasses Lua keybinds)
  if (sid) {
    const payload = JSON.stringify({
      session_id: sid,
      block_id: bid,
      event: {
        type: "paste",
        payload: { text: opts.prompt },
      },
    });
    const pasteRes = runRex(["api", "call", "block.event", "-"], {
      timeoutMs: 4000,
      stdin: payload,
    });
    if (!pasteRes.ok) {
      return {
        ok: false,
        error: pasteRes.stderr || `rex block.event paste exited with ${pasteRes.exitCode}`,
      };
    }
  } else {
    const sendRes = runRex(["send", "-b", bid], {
      timeoutMs: 4000,
      stdin: opts.prompt,
    });
    if (!sendRes.ok) {
      return {
        ok: false,
        error: sendRes.stderr || `rex send exited with ${sendRes.exitCode}`,
      };
    }
  }

  // Submit with Enter key
  const keyArgs = ["send-key", "-b", bid, ...(sid ? ["-s", sid] : []), "enter"];
  const keyRes = runRex(keyArgs, { timeoutMs: 3000 });
  if (!keyRes.ok) {
    return {
      ok: false,
      error: keyRes.stderr || `rex send-key enter exited with ${keyRes.exitCode}`,
    };
  }

  return { ok: true };
}
