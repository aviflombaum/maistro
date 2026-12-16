import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface TtyAgentInfo {
  agent: string;
  displayName: string;
  pid: number;
}

export function classifyCliAgentProcess(args: string): { agent: string; displayName: string } | null {
  const trimmed = args.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split(/\s+/);
  const binPath = tokens[0] || "";
  const base = binPath.split("/").pop()?.toLowerCase() || "";
  const sub = (tokens[1] || "").toLowerCase();

  if (base === "codex") {
    if (sub === "app-server" || sub === "daemon") return null;
    return { agent: "codex", displayName: "Codex" };
  }
  if (base === "claude") {
    if (sub === "daemon" || sub === "bg-pty-host" || sub === "bg-spare") return null;
    return { agent: "claude", displayName: "Claude" };
  }
  if (base === "agy" || base === "agx" || base === "antigravity") {
    return { agent: "antigravity", displayName: "Antigravity" };
  }
  if (base === "opencode") {
    return { agent: "opencode", displayName: "OpenCode" };
  }
  if (base === "pi") {
    return { agent: "pi", displayName: "Pi" };
  }
  return null;
}

export function detectLiveAgentsByTty(): Map<string, TtyAgentInfo> {
  const byTty = new Map<string, TtyAgentInfo>();
  try {
    const psRes = Bun.spawnSync(["/bin/ps", "-eo", "pid=,tty=,args="], {
      timeout: 1500,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (psRes.exitCode !== 0) return byTty;
    for (const line of psRes.stdout.toString().split(/\r?\n/)) {
      const m = line.match(/^\s*(\d+)\s+(\S+)\s+(.+)$/);
      if (!m) continue;
      const pid = Number(m[1]);
      const tty = m[2]!.replace(/^\/dev\//, "");
      if (!tty || tty === "??" || tty === "?") continue;
      const info = classifyCliAgentProcess(m[3]!);
      if (!info) continue;
      byTty.set(tty, { ...info, pid });
    }
  } catch {}
  return byTty;
}

/**
 * Walk current process ancestors to collect all controlling TTYs (e.g. ["ttys007", "ttys003"]).
 * Collecting ancestors handles both piped stdin (`maistro ask <<'EOF'`) and harnesses like
 * Antigravity/Claude that run tool calls in a nested sub-PTY whose parent owns the Ghostty TTY.
 */
export function detectAncestorTtys(startPid = process.pid): string[] {
  const ttys: string[] = [];
  const seen = new Set<string>();
  let pid = startPid;
  for (let depth = 0; depth < 14 && pid > 1; depth++) {
    try {
      const res = Bun.spawnSync(["/bin/ps", "-o", "ppid=,tty=", "-p", String(pid)], {
        timeout: 800,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (res.exitCode !== 0) break;
      const line = res.stdout.toString().trim();
      const m = line.match(/^(\d+)\s+(\S+)$/);
      if (!m) break;
      const ppid = Number(m[1]);
      const tty = m[2]!.replace(/^\/dev\//, "");
      if (tty && tty !== "??" && tty !== "?" && !seen.has(tty)) {
        seen.add(tty);
        ttys.push(tty);
      }
      if (!Number.isFinite(ppid) || ppid === pid || ppid <= 1) break;
      pid = ppid;
    } catch {
      break;
    }
  }
  return ttys;
}

export function detectCurrentTty(startPid = process.pid): string | undefined {
  return detectAncestorTtys(startPid)[0];
}

function newestMtimeMs(dir: string, maxEntries = 20): number | null {
  try {
    if (!existsSync(dir)) return null;
    const entries = readdirSync(dir);
    let newest = 0;
    let checked = 0;
    for (let i = entries.length - 1; i >= 0 && checked < maxEntries; i--) {
      const name = entries[i];
      if (!name || name.startsWith(".")) continue;
      checked++;
      try {
        const st = statSync(join(dir, name));
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      } catch {}
    }
    return newest > 0 ? newest : null;
  } catch {
    return null;
  }
}

/**
 * Lightweight passive lifecycle inference from terminal title glyphs and
 * recent harness session file activity (read-only, never mutates user configs).
 */
export function inferPassiveLifecycle(
  agent: string,
  title?: string,
  pid?: number,
): "working" | "waiting" | "running" {
  const t = (title || "").trim();
  // Many harnesses emit spinner/braille/attention glyphs in OSC terminal titles
  if (/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒⣾⣽⣻⢿⡿⣟⣯⣷✳✶✻✽]/.test(t)) {
    return "working";
  }
  if (/[🔔❓⚠]/.test(t) || /\bwaiting\b|\bapproval\b|\bpermission\b/i.test(t)) {
    return "waiting";
  }

  const now = Date.now();
  const activeWindowMs = 12_000;

  if (agent === "claude" && pid) {
    const sessFile = join(homedir(), ".claude", "sessions", `${pid}.json`);
    try {
      if (existsSync(sessFile)) {
        const st = statSync(sessFile);
        if (now - st.mtimeMs < activeWindowMs) return "working";
      }
    } catch {}
  }

  if (agent === "codex") {
    const codexSessions = join(homedir(), ".codex", "sessions");
    const newest = newestMtimeMs(codexSessions, 8);
    if (newest && now - newest < activeWindowMs) return "working";
  }

  return "running";
}
