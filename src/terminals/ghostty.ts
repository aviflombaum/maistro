import { basename, dirname } from "node:path";
import type { LiveAgentSession } from "../types.ts";
import { inferPassiveLifecycle, type TtyAgentInfo } from "./tty.ts";

export interface GhosttyTerminalInfo {
  windowId: string;
  windowName: string;
  tabId: string;
  tabName: string;
  tabIndex: number;
  tabSelected: boolean;
  terminalId: string;
  terminalName: string;
  cwd: string;
  pid: number;
  tty: string; // normalized without leading /dev/
}

export interface GhosttyActionResult {
  ok: boolean;
  error?: string;
}

const GENERIC_TITLES = new Set([
  "",
  "ghostty",
  "zsh",
  "-zsh",
  "bash",
  "-bash",
  "fish",
  "sh",
  "login",
  "agy",
  "agx",
  "antigravity",
  "claude",
  "codex",
  "opencode",
  "pi",
]);

/**
 * Guard every osascript call so mAIstro NEVER accidentally launches Ghostty
 * when the user does not have Ghostty running.
 */
export function isGhosttyRunning(): boolean {
  if (process.platform !== "darwin") return false;
  try {
    const res = Bun.spawnSync(["/bin/ps", "-eo", "comm="], {
      timeout: 1000,
      stdout: "pipe",
      stderr: "ignore",
    });
    if (res.exitCode !== 0) return false;
    return res.stdout
      .toString()
      .split(/\r?\n/)
      .some((line) => {
        const comm = line.trim();
        return comm === "ghostty" || /\/Ghostty\.app\/Contents\/MacOS\/ghostty$/i.test(comm);
      });
  } catch {
    return false;
  }
}

const LIST_TERMINALS_JXA = `
const app = Application("Ghostty");
const out = [];
for (const w of app.windows()) {
  const windowId = String(w.id() || "");
  const windowName = String(w.name() || "");
  for (const tab of w.tabs()) {
    const tabId = String(tab.id() || "");
    const tabName = String(tab.name() || "");
    const tabIndex = Number(tab.index() || 0);
    const tabSelected = Boolean(tab.selected());
    for (const term of tab.terminals()) {
      out.push({
        windowId,
        windowName,
        tabId,
        tabName,
        tabIndex,
        tabSelected,
        terminalId: String(term.id() || ""),
        terminalName: String(term.name() || ""),
        cwd: String(term.workingDirectory() || ""),
        pid: Number(term.pid() || 0),
        tty: String(term.tty() || "").replace(/^\\/dev\\//, ""),
      });
    }
  }
}
JSON.stringify(out);
`;

export function listGhosttyTerminals(): GhosttyTerminalInfo[] {
  if (!isGhosttyRunning()) return [];
  try {
    const res = Bun.spawnSync(["/usr/bin/osascript", "-l", "JavaScript", "-e", LIST_TERMINALS_JXA], {
      timeout: 2500,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) return [];
    const raw = res.stdout.toString().trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is GhosttyTerminalInfo => Boolean(t && typeof t.terminalId === "string" && t.terminalId));
  } catch {
    return [];
  }
}

export function deriveGhosttyWorkspaceName(term: GhosttyTerminalInfo): string {
  const tabTitle = term.tabName.trim();
  if (tabTitle && !GENERIC_TITLES.has(tabTitle.toLowerCase())) {
    return tabTitle;
  }
  const cwd = term.cwd.trim();
  if (cwd) {
    const base = basename(cwd);
    const parent = basename(dirname(cwd));
    if (parent === ".worktrees") {
      const repo = basename(dirname(dirname(cwd)));
      return repo ? `${repo}/${base}` : base;
    }
    if (base) return base;
  }
  return tabTitle || term.terminalName.trim() || `Ghostty Tab ${term.tabIndex || 1}`;
}

export function resolveGhosttyTerminalByTty(tty: string): GhosttyTerminalInfo | null {
  return resolveGhosttyTerminalByTtys([tty]);
}

export function resolveGhosttyTerminalByTtys(
  ttys: string[],
  fallbackCwd?: string,
): GhosttyTerminalInfo | null {
  const terminals = listGhosttyTerminals();
  if (terminals.length === 0) return null;

  for (const raw of ttys) {
    const normalized = raw.replace(/^\/dev\//, "").trim();
    if (!normalized) continue;
    const match = terminals.find((t) => t.tty === normalized);
    if (match) return match;
  }

  if (fallbackCwd) {
    const normCwd = fallbackCwd.replace(/\/+$/, "");
    const exact = terminals.filter((t) => t.cwd.replace(/\/+$/, "") === normCwd);
    if (exact.length === 1) return exact[0]!;
    const prefix = terminals.filter((t) => {
      const tc = t.cwd.replace(/\/+$/, "");
      return tc && (normCwd === tc || normCwd.startsWith(`${tc}/`));
    });
    if (prefix.length === 1) return prefix[0]!;
  }

  return null;
}

export function pollGhosttyLiveAgents(
  ttyAgents: Map<string, TtyAgentInfo>,
  firstSeenMap: Map<string, number>,
): { agents: LiveAgentSession[]; workspaceNames: Map<string, string>; terminalIds: Set<string> } {
  const workspaceNames = new Map<string, string>();
  const terminalIds = new Set<string>();
  const terminals = listGhosttyTerminals();
  if (terminals.length === 0) {
    return { agents: [], workspaceNames, terminalIds };
  }

  const agents: LiveAgentSession[] = [];
  const activeKeys = new Set<string>();

  for (const term of terminals) {
    const name = deriveGhosttyWorkspaceName(term);
    if (term.terminalId) {
      terminalIds.add(term.terminalId);
      workspaceNames.set(term.terminalId, name);
    }
    if (term.tabId) workspaceNames.set(term.tabId, name);

    const proc = term.tty ? ttyAgents.get(term.tty) : undefined;
    if (!proc) continue;

    const key = `ghostty:${term.terminalId}`;
    activeKeys.add(key);
    let firstSeen = firstSeenMap.get(key);
    if (!firstSeen) {
      firstSeen = Date.now();
      firstSeenMap.set(key, firstSeen);
    }

    const lifecycle = inferPassiveLifecycle(proc.agent, term.terminalName || term.tabName, proc.pid);

    agents.push({
      sessionId: key,
      provider: "ghostty",
      agent: proc.agent,
      displayName: proc.displayName,
      lifecycle,
      workspaceId: term.tabId || term.windowId,
      workspaceName: name,
      surfaceId: term.terminalId,
      cwd: term.cwd || undefined,
      tty: term.tty || undefined,
      selected: term.tabSelected,
      updatedAt: firstSeen,
    });
  }

  for (const k of Array.from(firstSeenMap.keys())) {
    if (k.startsWith("ghostty:") && !activeKeys.has(k)) {
      firstSeenMap.delete(k);
    }
  }

  return { agents, workspaceNames, terminalIds };
}

const FOCUS_TERMINAL_JXA = `
function run(argv) {
  const targetTermId = String(argv[0] || "");
  const targetTabId = String(argv[1] || "");
  const app = Application("Ghostty");
  for (const w of app.windows()) {
    for (const tab of w.tabs()) {
      for (const term of tab.terminals()) {
        if (targetTermId && String(term.id()) === targetTermId) {
          app.activate();
          w.activateWindow();
          tab.selectTab();
          term.focus();
          return "ok";
        }
      }
      if (!targetTermId && targetTabId && String(tab.id()) === targetTabId) {
        app.activate();
        w.activateWindow();
        tab.selectTab();
        return "ok";
      }
    }
  }
  return "not_found";
}
`;

export function focusGhosttyTerminal(terminalId?: string, tabId?: string): GhosttyActionResult {
  const tid = terminalId?.trim() || "";
  const tab = tabId?.trim() || "";
  if (!tid && !tab) {
    return { ok: false, error: "Missing Ghostty terminalId or tabId" };
  }
  if (!isGhosttyRunning()) {
    return { ok: false, error: "Ghostty is not running" };
  }
  try {
    const res = Bun.spawnSync(
      ["/usr/bin/osascript", "-l", "JavaScript", "-e", FOCUS_TERMINAL_JXA, "--", tid, tab],
      { timeout: 3000, stdout: "pipe", stderr: "pipe" },
    );
    if (res.exitCode !== 0) {
      return {
        ok: false,
        error: res.stderr.toString().trim() || `Ghostty focus exited with ${res.exitCode}`,
      };
    }
    const out = res.stdout.toString().trim();
    if (out === "not_found") {
      return { ok: false, error: "Ghostty terminal pane no longer open" };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const SEND_PROMPT_JXA = `
ObjC.import("Foundation");
function readStdinUtf8() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const str = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
  return ObjC.unwrap(str) || "";
}
function run(argv) {
  const targetTermId = String(argv[0] || "");
  const submit = String(argv[1] || "1") === "1";
  const prompt = readStdinUtf8();
  const app = Application("Ghostty");
  let target = null;
  for (const term of app.terminals()) {
    if (String(term.id()) === targetTermId) {
      target = term;
      break;
    }
  }
  if (!target) return "not_found";
  app.inputText(prompt, { to: target });
  if (submit) {
    delay(0.08);
    app.sendKey("enter", { to: target });
  }
  return "ok";
}
`;

export function sendGhosttyPrompt(
  terminalId: string,
  prompt: string,
  submit = true,
): GhosttyActionResult {
  const tid = terminalId.trim();
  if (!tid) return { ok: false, error: "Missing Ghostty terminalId" };
  if (!isGhosttyRunning()) return { ok: false, error: "Ghostty is not running" };
  try {
    const res = Bun.spawnSync(
      [
        "/usr/bin/osascript",
        "-l",
        "JavaScript",
        "-e",
        SEND_PROMPT_JXA,
        "--",
        tid,
        submit ? "1" : "0",
      ],
      {
        timeout: 5000,
        stdin: new TextEncoder().encode(prompt),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    if (res.exitCode !== 0) {
      return {
        ok: false,
        error: res.stderr.toString().trim() || `Ghostty dispatch exited with ${res.exitCode}`,
      };
    }
    const out = res.stdout.toString().trim();
    if (out === "not_found") {
      return { ok: false, error: "Ghostty terminal pane no longer open" };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
