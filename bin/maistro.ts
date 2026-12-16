#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  slugifyWorkspace,
  type ArtifactInput,
  type DecisionEntry,
  type ItemPriority,
  type PrInput,
  type PrStatus,
  type ScreenProvenance,
  type ScreenRecord,
  type ScreenStatus,
  type ScreenUpdatePatch,
  type WorkspaceSummary,
} from "../src/types.ts";
import { getDefaultPort, getStateDir } from "../src/config.ts";
import { buildOpenUiArgs } from "../src/open-ui.ts";
import { runDoctor, runSetup } from "../src/setup.ts";
import { validateSpec } from "../src/validate.ts";

const VERSION = "1.1.0";
const VALID_STATUSES = new Set<ScreenStatus>([
  "pending",
  "answered",
  "shown",
  "review",
  "waiting",
  "filed",
  "done",
  "superseded",
  "dismissed",
]);
const VALID_PRIORITIES = new Set<ItemPriority>(["p0", "p1", "p2", "p3"]);
const PORT = getDefaultPort();
const BASE_HTTP = `http://127.0.0.1:${PORT}`;
const BASE_WS = `ws://127.0.0.1:${PORT}`;

const __dirname = dirname(fileURLToPath(import.meta.url));
const DAEMON_PATH = join(__dirname, "..", "src", "daemon.ts");
const LAUNCHD_LABEL = "dev.maistro.daemon";
const LAUNCHD_PLIST = join(homedir(), "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
const STATE_DIR = getStateDir();
const DAEMON_LOG = join(STATE_DIR, "daemon.log");

interface ParsedFlags {
  workspace?: string;
  tag?: string;
  title?: string;
  model?: string;
  effort?: string;
  harness?: string;
  session?: string;
  minAgeMs?: number;
  messageId?: string;
  author?: string;
  addTags: string[];
  removeTags: string[];
  priority?: string;
  artifacts: string[];
  removeArtifacts: string[];
  prs: string[];
  removePrs: string[];
  blockId?: string;
  note?: string;
  supersededBy?: string;
  archive: boolean;
  unarchive: boolean;
  file?: string;
  open: boolean;
  silent: boolean;
  json: boolean;
  status?: string;
  undelivered: boolean;
  archived: boolean;
  limit?: number;
  markDelivered: boolean;
  strict: boolean;
  dryRun: boolean;
  noOpen: boolean;
  noStarters: boolean;
  omakase: boolean;
  help: boolean;
}

interface ParsedCli {
  cmd: string;
  positional: string[];
  flags: ParsedFlags;
}

function parseCliArgs(argv: string[]): ParsedCli {
  const flags: ParsedFlags = {
    addTags: [],
    removeTags: [],
    artifacts: [],
    removeArtifacts: [],
    prs: [],
    removePrs: [],
    archive: false,
    unarchive: false,
    open: false,
    silent: false,
    json: false,
    undelivered: false,
    archived: false,
    markDelivered: false,
    strict: false,
    dryRun: false,
    noOpen: false,
    noStarters: false,
    omakase: false,
    help: false,
  };
  const positional: string[] = [];

  const first = argv[0];
  let cmd = "help";
  let startIdx = 0;

  if (!first || first === "-h" || first === "--help" || first === "help") {
    cmd = "help";
    flags.help = true;
    startIdx = 1;
  } else if (first === "-v" || first === "--version" || first === "version") {
    cmd = "version";
    startIdx = 1;
  } else if (!first.startsWith("-")) {
    cmd = first;
    startIdx = 1;
  }

  const readValue = (arg: string, i: number): { value: string; nextIdx: number } => {
    const eqIdx = arg.indexOf("=");
    if (eqIdx !== -1) {
      return { value: arg.slice(eqIdx + 1), nextIdx: i };
    }
    const next = argv[i + 1];
    if (next === undefined) {
      throw new Error(`Flag ${arg} requires a value.`);
    }
    return { value: next, nextIdx: i + 1 };
  };

  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-") {
      positional.push(arg);
      continue;
    }
    if (arg === "--open") {
      flags.open = true;
    } else if (arg === "--silent") {
      flags.silent = true;
    } else if (arg === "--strict") {
      flags.strict = true;
    } else if (arg === "--dry-run") {
      flags.dryRun = true;
    } else if (arg === "--no-open") {
      flags.noOpen = true;
    } else if (arg === "--no-starter-skills") {
      flags.noStarters = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--undelivered") {
      flags.undelivered = true;
    } else if (arg === "--archived") {
      flags.archived = true;
    } else if (arg === "--archive") {
      flags.archive = true;
    } else if (arg === "--unarchive") {
      flags.unarchive = true;
    } else if (arg === "--omakase" || arg === "--yes" || arg === "-y") {
      flags.omakase = true;
    } else if (arg === "--mark-delivered") {
      flags.markDelivered = true;
    } else if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else if (arg === "--workspace" || arg === "-w" || arg.startsWith("--workspace=") || arg.startsWith("-w=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.workspace = value;
      i = nextIdx;
    } else if (arg === "--title" || arg.startsWith("--title=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.title = value;
      i = nextIdx;
    } else if (arg === "--tag" || arg.startsWith("--tag=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.tag = value;
      i = nextIdx;
    } else if (arg === "--model" || arg.startsWith("--model=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.model = value;
      i = nextIdx;
    } else if (arg === "--effort" || arg.startsWith("--effort=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.effort = value;
      i = nextIdx;
    } else if (arg === "--harness" || arg.startsWith("--harness=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.harness = value;
      i = nextIdx;
    } else if (arg === "--session" || arg.startsWith("--session=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.session = value;
      i = nextIdx;
    } else if (arg === "--min-age-ms" || arg.startsWith("--min-age-ms=")) {
      const { value, nextIdx } = readValue(arg, i);
      const parsed = Number.parseInt(value, 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid --min-age-ms value: "${value}" (expected non-negative integer).`);
      }
      flags.minAgeMs = parsed;
      i = nextIdx;
    } else if (arg === "--add-tag" || arg.startsWith("--add-tag=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.addTags.push(value);
      i = nextIdx;
    } else if (arg === "--remove-tag" || arg.startsWith("--remove-tag=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.removeTags.push(value);
      i = nextIdx;
    } else if (arg === "--priority" || arg === "-p" || arg.startsWith("--priority=") || arg.startsWith("-p=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.priority = value;
      i = nextIdx;
    } else if (arg === "--artifact" || arg === "-a" || arg.startsWith("--artifact=") || arg.startsWith("-a=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.artifacts.push(value);
      i = nextIdx;
    } else if (arg === "--remove-artifact" || arg.startsWith("--remove-artifact=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.removeArtifacts.push(value);
      i = nextIdx;
    } else if (arg === "--pr" || arg.startsWith("--pr=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.prs.push(value);
      i = nextIdx;
    } else if (arg === "--remove-pr" || arg.startsWith("--remove-pr=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.removePrs.push(value);
      i = nextIdx;
    } else if (arg === "--block" || arg.startsWith("--block=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.blockId = value;
      i = nextIdx;
    } else if (arg === "--note" || arg === "--notes" || arg.startsWith("--note=") || arg.startsWith("--notes=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.note = value;
      i = nextIdx;
    } else if (arg === "--superseded-by" || arg.startsWith("--superseded-by=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.supersededBy = value;
      i = nextIdx;
    } else if (arg === "--message-id" || arg.startsWith("--message-id=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.messageId = value;
      i = nextIdx;
    } else if (arg === "--author" || arg.startsWith("--author=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.author = value;
      i = nextIdx;
    } else if (arg === "--file" || arg.startsWith("--file=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.file = value;
      i = nextIdx;
    } else if (arg === "--status" || arg.startsWith("--status=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.status = value;
      i = nextIdx;
    } else if (arg === "--limit" || arg.startsWith("--limit=")) {
      const { value, nextIdx } = readValue(arg, i);
      const parsed = Number.parseInt(value, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --limit value: "${value}" (expected positive integer).`);
      }
      flags.limit = parsed;
      i = nextIdx;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return { cmd, positional, flags };
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseLaunchArgv(): { model?: string; effort?: string } {
  const b64 = nonEmpty(process.env.CMUX_AGENT_LAUNCH_ARGV_B64);
  if (!b64) return {};
  try {
    const decoded = Buffer.from(b64, "base64").toString("utf8");
    const tokens = decoded.split(/\s+/).filter(Boolean);
    let model: string | undefined;
    let effort: string | undefined;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      const next = tokens[i + 1];
      if ((t === "--model" || t === "-m") && next && !next.startsWith("-")) {
        model = next;
        i++;
      } else if (t.startsWith("--model=")) {
        model = t.slice("--model=".length);
      } else if (t === "--effort" && next && !next.startsWith("-")) {
        effort = next;
        i++;
      } else if (t.startsWith("--effort=")) {
        effort = t.slice("--effort=".length);
      } else if (t.includes("model_reasoning_effort=")) {
        effort = t.split("model_reasoning_effort=")[1]?.replace(/^["']|["']$/g, "");
      } else if (t.includes("reasoning_effort=")) {
        effort = t.split("reasoning_effort=")[1]?.replace(/^["']|["']$/g, "");
      }
    }
    return { model: nonEmpty(model), effort: nonEmpty(effort) };
  } catch {
    return {};
  }
}

function readHarnessDefaults(harness?: string): { model?: string; effort?: string } {
  try {
    if (harness === "claude") {
      const p = join(homedir(), ".claude", "settings.json");
      if (existsSync(p)) {
        const parsed = JSON.parse(readFileSync(p, "utf8")) as { model?: unknown; effortLevel?: unknown; effort?: unknown };
        return {
          model: nonEmpty(parsed.model),
          effort: nonEmpty(parsed.effortLevel) ?? nonEmpty(parsed.effort),
        };
      }
    } else if (harness === "codex") {
      const p = join(homedir(), ".codex", "config.toml");
      if (existsSync(p)) {
        const text = readFileSync(p, "utf8");
        const mMatch = text.match(/^\s*model\s*=\s*"([^"]+)"/m);
        const eMatch = text.match(/^\s*(?:model_reasoning_effort|reasoning_effort)\s*=\s*"([^"]+)"/m);
        return {
          model: nonEmpty(mMatch?.[1]),
          effort: nonEmpty(eMatch?.[1]),
        };
      }
    }
  } catch {}
  return {};
}

function detectContext(
  spec?: Record<string, unknown>,
  flags?: ParsedFlags,
): { workspace: string; repoPath: string; branch?: string; provenance: ScreenProvenance } {
  const cwd = process.cwd();
  let repoPath = cwd;
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (top.status === 0 && top.stdout.trim()) {
    repoPath = top.stdout.trim();
  }

  let branch: string | undefined;
  const br = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (br.status === 0 && br.stdout.trim()) {
    branch = br.stdout.trim();
  }

  const harness =
    nonEmpty(flags?.harness) ??
    nonEmpty(spec?.harness) ??
    nonEmpty(process.env.CMUX_AGENT_LAUNCH_KIND) ??
    (process.env.ANTIGRAVITY_AGENT ? "antigravity" : undefined) ??
    (process.env.CLAUDECODE ? "claude" : undefined) ??
    (process.env.CODEX_THREAD_ID || process.env.CODEX_SANDBOX ? "codex" : undefined);

  const launchArgs = parseLaunchArgv();
  const harnessDefaults = readHarnessDefaults(harness);

  const model =
    nonEmpty(flags?.model) ??
    nonEmpty(spec?.model) ??
    nonEmpty(process.env.ANTHROPIC_MODEL) ??
    nonEmpty(process.env.CLAUDE_MODEL) ??
    nonEmpty(process.env.OPENAI_MODEL) ??
    nonEmpty(process.env.CODEX_MODEL) ??
    launchArgs.model ??
    harnessDefaults.model;

  const effort =
    nonEmpty(flags?.effort) ??
    nonEmpty(spec?.effort) ??
    nonEmpty(process.env.CLAUDE_CODE_EFFORT_LEVEL) ??
    nonEmpty(process.env.REASONING_EFFORT) ??
    nonEmpty(process.env.CODEX_REASONING_EFFORT) ??
    launchArgs.effort ??
    harnessDefaults.effort;

  const sessionId =
    nonEmpty(flags?.session) ??
    nonEmpty(process.env.ANTIGRAVITY_CONVERSATION_ID) ??
    nonEmpty(process.env.CLAUDE_SESSION_ID) ??
    nonEmpty(process.env.CODEX_THREAD_ID) ??
    nonEmpty(process.env.CMUX_SURFACE_ID);

  const cmuxWorkspaceId = nonEmpty(process.env.CMUX_WORKSPACE_ID);
  const cmuxTabId = nonEmpty(process.env.CMUX_TAB_ID);
  const cmuxPanelId = nonEmpty(process.env.CMUX_PANEL_ID);
  const cmuxSurfaceId = nonEmpty(process.env.CMUX_SURFACE_ID);

  const provenance: ScreenProvenance = { cwd };
  if (harness) provenance.harness = harness;
  if (model) provenance.model = model;
  if (effort) provenance.effort = effort;
  if (sessionId) provenance.sessionId = sessionId;
  if (cmuxWorkspaceId) provenance.cmuxWorkspaceId = cmuxWorkspaceId;
  if (cmuxTabId) provenance.cmuxTabId = cmuxTabId;
  if (cmuxPanelId) provenance.cmuxPanelId = cmuxPanelId;
  if (cmuxSurfaceId) provenance.cmuxSurfaceId = cmuxSurfaceId;

  const workspace = slugifyWorkspace(basename(repoPath));
  return { workspace, repoPath, branch, provenance };
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function guiDomain(): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  return `gui/${uid}`;
}

function buildLaunchdPlist(): string {
  const pathEnv = [
    join(homedir(), ".local", "share", "mise", "shims"),
    join(homedir(), ".bun", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ].join(":");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(process.execPath)}</string>
    <string>${xmlEscape(DAEMON_PATH)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>2</integer>
  <key>StandardOutPath</key>
  <string>${xmlEscape(DAEMON_LOG)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(DAEMON_LOG)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
    <key>HOME</key>
    <string>${xmlEscape(homedir())}</string>
    <key>MAISTRO_PORT</key>
    <string>${PORT}</string>
    ${process.env.MAISTRO_STATE_DIR?.trim() ? `<key>MAISTRO_STATE_DIR</key><string>${xmlEscape(STATE_DIR)}</string>` : ""}
  </dict>
</dict>
</plist>
`;
}

function tryKickstartLaunchd(): boolean {
  if (process.platform !== "darwin" || !existsSync(LAUNCHD_PLIST)) return false;
  const plist = readFileSync(LAUNCHD_PLIST, "utf8");
  const installedPort = plist.match(/<key>MAISTRO_PORT<\/key>\s*<string>(\d+)<\/string>/)?.[1];
  if (Number(installedPort) !== PORT) return false;
  const domain = guiDomain();
  const target = `${domain}/${LAUNCHD_LABEL}`;
  const kick = spawnSync("/bin/launchctl", ["kickstart", "-k", target], { stdio: "ignore" });
  if (kick.status === 0) return true;
  const boot = spawnSync("/bin/launchctl", ["bootstrap", domain, LAUNCHD_PLIST], { stdio: "ignore" });
  return boot.status === 0;
}

async function getStatus(): Promise<{ ok: boolean; browserClients?: number } | null> {
  try {
    const res = await fetch(`${BASE_HTTP}/api/status`, { signal: AbortSignal.timeout(600) });
    if (!res.ok) return null;
    return (await res.json()) as { ok: boolean; browserClients?: number };
  } catch {
    return null;
  }
}

async function ensureDaemon(): Promise<void> {
  if (await getStatus()) return;

  // Prefer macOS launchd when installed (survives all agent subshells, crashes, and reboots)
  const startedViaLaunchd = tryKickstartLaunchd();
  if (startedViaLaunchd) {
    for (let i = 0; i < 30; i++) {
      await Bun.sleep(100);
      if (await getStatus()) return;
    }
  }

  // Fallback: true POSIX setsid() detached spawn via node:child_process so parent PGID kills never touch it
  const child = spawn(process.execPath, [DAEMON_PATH], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();

  for (let i = 0; i < 30; i++) {
    await Bun.sleep(100);
    if (await getStatus()) return;
  }
  throw new Error(`Failed to start maistro daemon on ${BASE_HTTP}`);
}

async function installLaunchd(): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("launchd installation is macOS-only.");
  }
  mkdirSync(dirname(LAUNCHD_PLIST), { recursive: true });
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(LAUNCHD_PLIST, buildLaunchdPlist(), "utf8");

  const domain = guiDomain();
  const target = `${domain}/${LAUNCHD_LABEL}`;
  // Stop any previously loaded LaunchAgent or ad-hoc daemon on the configured port so launchd owns the port cleanly
  spawnSync("/bin/launchctl", ["bootout", target], { stdio: "ignore" });
  if (await getStatus()) {
    await fetch(`${BASE_HTTP}/api/stop`, { method: "POST" }).catch(() => {});
    await Bun.sleep(150);
  }

  const boot = spawnSync("/bin/launchctl", ["bootstrap", domain, LAUNCHD_PLIST], { encoding: "utf8" });
  if (boot.status !== 0) {
    throw new Error(`launchctl bootstrap failed: ${(boot.stderr || boot.stdout || "").trim()}`);
  }
  spawnSync("/bin/launchctl", ["enable", target], { stdio: "ignore" });

  for (let i = 0; i < 40; i++) {
    await Bun.sleep(100);
    const st = await getStatus();
    if (st) {
      console.log(JSON.stringify({ ok: true, installed: true, plist: LAUNCHD_PLIST, status: st }));
      return;
    }
  }
  throw new Error(`LaunchAgent installed at ${LAUNCHD_PLIST} but daemon did not answer on ${BASE_HTTP}`);
}

async function uninstallLaunchd(): Promise<void> {
  if (process.platform !== "darwin") return;
  const target = `${guiDomain()}/${LAUNCHD_LABEL}`;
  spawnSync("/bin/launchctl", ["bootout", target], { stdio: "ignore" });
  if (existsSync(LAUNCHD_PLIST)) {
    unlinkSync(LAUNCHD_PLIST);
  }
  console.log("maistro LaunchAgent uninstalled.");
}

async function readSpecInput(arg?: string): Promise<Record<string, unknown>> {
  let raw = "";
  if (!arg || arg === "-") {
    raw = await new Response(Bun.stdin.stream()).text();
  } else {
    raw = readFileSync(arg, "utf8");
  }
  if (!raw.trim()) {
    throw new Error("Empty JSON spec passed to maistro.");
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

async function apiError(res: Response, action: string): Promise<Error> {
  let detail = `HTTP ${res.status}`;
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: string };
        detail = parsed.error ? `${detail}: ${parsed.error}` : `${detail}: ${text.slice(0, 200)}`;
      } catch {
        detail = `${detail}: ${text.slice(0, 200)}`;
      }
    }
  } catch {}
  return new Error(`${action} failed (${detail})`);
}

async function waitForAnswer(screenId: string): Promise<Record<string, unknown>> {
  let delayMs = 500;
  while (true) {
    try {
      const answer = await new Promise<Record<string, unknown>>((resolve, reject) => {
        let settled = false;
        const ws = new WebSocket(`${BASE_WS}/ws?role=cli&screenId=${encodeURIComponent(screenId)}`);
        ws.onopen = () => {
          delayMs = 500;
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data));
            if (msg.type === "answered" && !settled) {
              settled = true;
              ws.close();
              resolve(msg.response as Record<string, unknown>);
            }
          } catch {}
        };
        ws.onerror = () => {
          if (!settled) {
            settled = true;
            reject(new Error("WebSocket error"));
          }
        };
        ws.onclose = () => {
          if (!settled) {
            settled = true;
            reject(new Error("WebSocket closed before answer"));
          }
        };
      });
      return answer;
    } catch {
      await Bun.sleep(delayMs);
      delayMs = Math.min(delayMs * 2, 2000);
      await ensureDaemon().catch(() => {});
    }
  }
}

function formatRelativeTime(ts?: number): string {
  if (!ts) return "-";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

function truncate(s: string, max: number): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function printTable(headers: string[], rows: string[][]): void {
  if (rows.length === 0) {
    console.log("(none)");
    return;
  }
  const widths = headers.map((h, idx) =>
    Math.max(h.length, ...rows.map((r) => (r[idx] ?? "").length)),
  );
  const formatRow = (cols: string[]) =>
    cols.map((c, idx) => c.padEnd(widths[idx]!)).join("  ").trimEnd();
  console.log(formatRow(headers));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of rows) {
    console.log(formatRow(r));
  }
}

function printHelp(): void {
  console.log(`maistro v${VERSION} — persistent zero-token WebSocket UI & decision ledger

Commands:
  maistro ask [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>]
              [--model <name>] [--effort <level>] [--harness <name>] [--session <id>]
              [--open] [--silent]
      Push interactive screen, wait over WebSocket for Submit, print answer JSON
  maistro show [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>]
               [--model <name>] [--effort <level>] [--harness <name>] [--session <id>]
               [--open] [--silent]
      Push non-blocking visual board and print screen metadata JSON
  maistro validate [file|-]
      Validate a palette JSON spec against the v2 schema (exit 0 if valid, 1 if invalid)
  maistro review <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...]
      Mark dispatched item(s) or whole screen as To Review (ready for review)
  maistro done <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...]
      Mark dispatched item(s) or whole screen as Done (moves to Finished)
  maistro file <screenId...> [--note "<summary>"]
      Mark screen(s) as Filed (done for now / kept for reference)
  maistro waiting <screenId...> [--note "<summary>"]
      Mark screen(s) as Waiting (delegated / blocked on someone else)
  maistro artifact add <screenId> <path> [--title "<label>"] [--block <itemId>]
  maistro artifact remove <screenId> <artifactIdOrPath>
      Attach or remove a linked local file or URL artifact on a screen
  maistro item-state <screenId> <itemId> <running|queued|review|done|failed|deferred|clear> [--note "<summary>"]
      Set or clear the execution stage of a single item block
  maistro reply <screenId> <itemId> [--message-id <id>] [--author <name>] "<text>"
      Post an agent reply into an item's inline Q&A thread
  maistro workspaces [--json]
      List workspaces with screen, pending, and undelivered counts
  maistro history [--workspace <slug>] [--tag <tag>]
                  [--status pending|answered|shown|review|waiting|filed|done|superseded|dismissed]
                  [--undelivered] [--archived] [--limit N] [--json]
      List recorded screens from the SQLite decision ledger (pending* = live waiter)
  maistro get <screenId> [--mark-delivered] [--json]
      Fetch a screen record and response JSON (optionally mark delivered)
  maistro wait <screenId>
      Re-attach to a pending screen (or return immediately if already answered)
  maistro update <screenId> [--title T] [--workspace W]
                 [--status pending|answered|shown|review|waiting|filed|done|superseded|dismissed]
                 [--priority p0|p1|p2|p3|clear] [--artifact <path>...] [--remove-artifact <id|path>...]
                 [--add-tag T] [--remove-tag T] [--note N]
                 [--superseded-by ID] [--archive|--unarchive]
      Update screen metadata, priority, artifacts, tags, status, notes, or archive state
  maistro move <screenId...> --workspace <slug>
      Bulk-move one or more screens to another workspace
  maistro dismiss <screenId...>
      Bulk-mark one or more screens as dismissed
  maistro prune-stale [--workspace <slug>] [--min-age-ms <N>] [--json]
      Dismiss disconnected pending screens with no active CLI waiter (default min-age-ms: 0)
  maistro search <query> [--workspace <slug>] [--limit N] [--json]
      Search past choices, checklists, comments, and notes
  maistro archive <screenId> | unarchive <screenId>
      Archive or unarchive a screen
  maistro export [--workspace <slug>]
      Export Markdown decision log to stdout
  maistro open [workspace]
      Ensure daemon is running & open http://127.0.0.1:${PORT}/ (or /w/<workspace>)
  maistro setup [--omakase] [--dry-run] [--no-open] [--no-starter-skills]
      Interactive Omakase/Configure setup wizard (daemon, mAIstro.app, skills, config)
  maistro doctor [--json] [--strict]
      Check macOS, cmux, daemon, LaunchAgent, mAIstro.app, and skill health
  maistro install | uninstall
      Install or remove macOS LaunchAgent (KeepAlive + RunAtLoad)
  maistro status | stop | version
      Inspect daemon status, stop daemon, or print version`);
}

async function main() {
  const { cmd, positional, flags } = parseCliArgs(process.argv.slice(2));

  if (cmd === "help" || (flags.help && cmd !== "ask" && cmd !== "show")) {
    printHelp();
    return;
  }

  if (cmd === "version") {
    console.log(VERSION);
    return;
  }

  if (cmd === "setup") {
    await runSetup({
      repoRoot: resolve(__dirname, ".."),
      port: PORT,
      omakaseFlag: flags.omakase,
      dryRun: flags.dryRun,
      noOpen: flags.noOpen,
      noStarters: flags.noStarters,
      installDaemon: installLaunchd,
      ensureDaemon,
    });
    return;
  }

  if (cmd === "doctor") {
    const ok = await runDoctor({
      port: PORT,
      launchdPlist: LAUNCHD_PLIST,
      strict: flags.strict,
      json: flags.json,
    });
    process.exit(ok ? 0 : 1);
  }

  if (cmd === "install") {
    await installLaunchd();
    return;
  }

  if (cmd === "uninstall") {
    await uninstallLaunchd();
    return;
  }

  if (cmd === "status") {
    const st = await getStatus();
    console.log(JSON.stringify(st ?? { ok: false, running: false, url: BASE_HTTP }));
    process.exit(st ? 0 : 1);
  }

  if (cmd === "stop") {
    const st = await getStatus();
    if (!st) {
      console.log("maistro daemon is not running.");
      return;
    }
    await fetch(`${BASE_HTTP}/api/stop`, { method: "POST" }).catch(() => {});
    console.log("maistro daemon stopped.");
    return;
  }

  if (cmd === "open") {
    await ensureDaemon();
    const rawWs = flags.workspace ?? positional[0];
    const targetUrl = rawWs ? `${BASE_HTTP}/w/${encodeURIComponent(slugifyWorkspace(rawWs))}` : `${BASE_HTTP}/`;
    const opener = spawn("/usr/bin/open", buildOpenUiArgs(targetUrl), { detached: true, stdio: "ignore" });
    opener.unref();
    console.log(targetUrl);
    return;
  }

  if (cmd === "validate") {
    const spec = await readSpecInput(flags.file ?? positional[0]);
    const result = validateSpec(spec);
    console.log(JSON.stringify({ ok: result.ok, blockCount: result.blockCount, issues: result.issues }));
    process.exit(result.ok ? 0 : 1);
  }

  if (cmd === "ask" || cmd === "show") {
    const spec = await readSpecInput(flags.file ?? positional[0]);
    const ctx = detectContext(spec, flags);
    const specWs = typeof spec.workspace === "string" && spec.workspace.trim() ? spec.workspace : undefined;
    const workspace = slugifyWorkspace(flags.workspace ?? specWs ?? ctx.workspace);
    const tag = flags.tag ?? (typeof spec.tag === "string" && spec.tag.trim() ? spec.tag : undefined);
    let priority: ItemPriority | undefined;
    if (flags.priority !== undefined) {
      const cleaned = flags.priority.trim().toLowerCase();
      if (!VALID_PRIORITIES.has(cleaned as ItemPriority)) {
        throw new Error(`Invalid --priority "${flags.priority}". Expected p0, p1, p2, or p3.`);
      }
      priority = cleaned as ItemPriority;
    }
    const artifacts: ArtifactInput[] = flags.artifacts.map((raw) => {
      const resolved =
        /^https?:\/\//i.test(raw) || raw.startsWith("~") || isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
      return {
        path: resolved,
        ...(flags.blockId ? { blockId: flags.blockId } : {}),
        addedBy: ctx.provenance.harness || "cli",
      };
    });
    const prs: PrInput[] = flags.prs.map((raw) => ({
      url: raw.trim(),
      ...(flags.blockId ? { blockId: flags.blockId } : {}),
      addedBy: ctx.provenance.harness || "cli",
    }));

    await ensureDaemon();
    const res = await fetch(`${BASE_HTTP}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: cmd,
        spec,
        workspace,
        repoPath: ctx.repoPath,
        branch: ctx.branch,
        tag,
        ...(priority ? { priority } : {}),
        ...(artifacts.length > 0 ? { artifacts } : {}),
        ...(prs.length > 0 ? { prs } : {}),
        provenance: ctx.provenance,
        open: flags.open,
        silent: flags.silent,
      }),
    });
    if (!res.ok) {
      throw await apiError(res, "Create screen");
    }
    const created = (await res.json()) as {
      ok?: boolean;
      id: string;
      workspace?: string;
      url: string;
      reusedTab: boolean;
    };
    const resolvedWs = created.workspace ?? workspace;

    if (!flags.silent) {
      process.stderr.write("\x07");
    }
    console.error(
      `[maistro] ${cmd} -> ${created.url} (screen=${created.id}, workspace=${resolvedWs}, ${created.reusedTab ? "updated live tab" : "opened browser"})`,
    );

    if (cmd === "show") {
      console.log(
        JSON.stringify({
          ok: created.ok ?? true,
          id: created.id,
          workspace: resolvedWs,
          url: created.url,
          reusedTab: created.reusedTab,
        }),
      );
      return;
    }

    const answer = await waitForAnswer(created.id);
    console.log(JSON.stringify({ screenId: created.id, workspace: resolvedWs, ...answer }));
    return;
  }

  if (cmd === "workspaces") {
    await ensureDaemon();
    const res = await fetch(`${BASE_HTTP}/api/workspaces`);
    if (!res.ok) throw await apiError(res, "List workspaces");
    const data = (await res.json()) as WorkspaceSummary[] | { workspaces: WorkspaceSummary[] };
    const list = Array.isArray(data) ? data : data.workspaces ?? [];
    if (flags.json) {
      console.log(JSON.stringify(list));
      return;
    }
    printTable(
      ["WORKSPACE", "SCREENS", "PENDING", "UNDELIVERED", "LAST ACTIVE"],
      list.map((w) => [
        w.slug,
        String(w.screenCount),
        String(w.pendingCount),
        String(w.undeliveredCount),
        formatRelativeTime(w.lastActiveAt),
      ]),
    );
    return;
  }

  if (cmd === "history") {
    if (flags.status && !VALID_STATUSES.has(flags.status as ScreenStatus)) {
      throw new Error(
        `Invalid --status "${flags.status}". Expected one of: ${Array.from(VALID_STATUSES).join(", ")}.`,
      );
    }
    await ensureDaemon();
    const params = new URLSearchParams();
    if (flags.workspace) params.set("workspace", slugifyWorkspace(flags.workspace));
    if (flags.tag) params.set("tag", flags.tag);
    if (flags.status) params.set("status", flags.status);
    if (flags.undelivered) params.set("undelivered", "true");
    if (flags.archived) params.set("archived", "true");
    if (flags.limit) params.set("limit", String(flags.limit));
    const qs = params.toString();
    const res = await fetch(`${BASE_HTTP}/api/screens${qs ? `?${qs}` : ""}`);
    if (!res.ok) throw await apiError(res, "List screens");
    const data = (await res.json()) as ScreenRecord[] | { screens: ScreenRecord[] };
    const list = Array.isArray(data) ? data : data.screens ?? [];
    if (flags.json) {
      console.log(JSON.stringify(list));
      return;
    }
    printTable(
      ["ID", "WORKSPACE", "STATUS", "TAGS", "TITLE", "AGE"],
      list.map((s) => {
        const tagList = Array.isArray(s.tags) && s.tags.length > 0 ? s.tags : s.tag ? [s.tag] : [];
        const statusLabel = s.status === "pending" && s.hasWaiter ? "pending*" : s.status;
        return [
          s.id,
          s.workspace,
          statusLabel,
          tagList.length > 0 ? truncate(tagList.join(", "), 24) : "-",
          truncate(String(s.title || s.spec?.title || "(untitled)"), 44),
          formatRelativeTime(s.createdAt),
        ];
      }),
    );
    return;
  }

  if (cmd === "update") {
    const screenId = positional[0];
    if (!screenId) {
      throw new Error(
        "Usage: maistro update <screenId> [--title T] [--workspace W] [--status pending|answered|shown|superseded|dismissed] [--add-tag T] [--remove-tag T] [--note N] [--superseded-by ID] [--archive|--unarchive]",
      );
    }
    if (flags.archive && flags.unarchive) {
      throw new Error("Cannot combine --archive and --unarchive.");
    }
    const patch: ScreenUpdatePatch = {};
    if (flags.title !== undefined) patch.title = flags.title;
    if (flags.workspace !== undefined) patch.workspace = slugifyWorkspace(flags.workspace);
    if (flags.status !== undefined) {
      if (!VALID_STATUSES.has(flags.status as ScreenStatus)) {
        throw new Error(
          `Invalid --status "${flags.status}". Expected one of: ${Array.from(VALID_STATUSES).join(", ")}.`,
        );
      }
      patch.status = flags.status as ScreenStatus;
    }
    if (flags.addTags.length > 0) patch.addTags = flags.addTags;
    if (flags.removeTags.length > 0) patch.removeTags = flags.removeTags;
    if (flags.priority !== undefined) {
      const cleaned = flags.priority.trim().toLowerCase();
      if (!cleaned || cleaned === "clear" || cleaned === "none") {
        patch.priority = null;
      } else if (VALID_PRIORITIES.has(cleaned as ItemPriority)) {
        patch.priority = cleaned as ItemPriority;
      } else {
        throw new Error(`Invalid --priority "${flags.priority}". Expected p0, p1, p2, p3, or clear.`);
      }
    }
    if (flags.artifacts.length > 0) {
      patch.addArtifacts = flags.artifacts.map((raw) => {
        const resolved =
          /^https?:\/\//i.test(raw) || raw.startsWith("~") || isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
        return {
          path: resolved,
          ...(flags.blockId ? { blockId: flags.blockId } : {}),
          addedBy: "cli",
        };
      });
    }
    if (flags.removeArtifacts.length > 0) {
      patch.removeArtifactIds = flags.removeArtifacts;
    }
    if (flags.prs.length > 0) {
      patch.addPrs = flags.prs.map((raw) => ({
        url: raw.trim(),
        ...(flags.blockId ? { blockId: flags.blockId } : {}),
        addedBy: "cli",
      }));
    }
    if (flags.removePrs.length > 0) {
      patch.removePrIds = flags.removePrs;
    }
    if (flags.note !== undefined) patch.notes = flags.note;
    if (flags.supersededBy !== undefined) {
      patch.supersededBy = flags.supersededBy.trim() ? flags.supersededBy.trim() : null;
    }
    if (flags.archive) patch.archived = true;
    if (flags.unarchive) patch.archived = false;

    if (Object.keys(patch).length === 0) {
      throw new Error("No update fields provided. Specify at least one flag (e.g. --title, --workspace, --status, --add-tag, --note).");
    }

    await ensureDaemon();
    if (flags.artifacts.length > 0) {
      patch.addArtifacts = flags.artifacts.map((raw) => {
        const resolved =
          /^https?:\/\//i.test(raw) || raw.startsWith("~") || isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
        return {
          path: resolved,
          ...(flags.blockId ? { blockId: flags.blockId } : {}),
          addedBy: "agent",
        };
      });
    }
    if (flags.prs.length > 0) {
      patch.addPrs = flags.prs.map((raw) => ({
        url: raw.trim(),
        ...(flags.blockId ? { blockId: flags.blockId } : {}),
        addedBy: "agent",
      }));
    }

    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw await apiError(res, `Update screen ${screenId}`);
    const data = await res.json();
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "move") {
    if (positional.length === 0 || !flags.workspace) {
      throw new Error("Usage: maistro move <screenId...> --workspace <slug>");
    }
    const workspace = slugifyWorkspace(flags.workspace);
    await ensureDaemon();
    const res = await fetch(`${BASE_HTTP}/api/screens/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: positional, patch: { workspace } }),
    });
    if (!res.ok) throw await apiError(res, "Bulk move screens");
    const data = await res.json();
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "dismiss") {
    if (positional.length === 0) {
      throw new Error("Usage: maistro dismiss <screenId...>");
    }
    await ensureDaemon();
    const res = await fetch(`${BASE_HTTP}/api/screens/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: positional, patch: { status: "dismissed" } }),
    });
    if (!res.ok) throw await apiError(res, "Bulk dismiss screens");
    const data = await res.json();
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "file" || cmd === "waiting") {
    if (positional.length === 0) {
      throw new Error(`Usage: maistro ${cmd} <screenId...> [--note "<summary>"]`);
    }
    const targetStatus: ScreenStatus = cmd === "file" ? "filed" : "waiting";
    await ensureDaemon();
    const patch: ScreenUpdatePatch = { status: targetStatus };
    if (flags.note !== undefined) patch.notes = flags.note;
    if (flags.artifacts.length > 0) {
      patch.addArtifacts = flags.artifacts.map((raw) => ({
        path: /^https?:\/\//i.test(raw) || raw.startsWith("~") || isAbsolute(raw) ? raw : resolve(process.cwd(), raw),
        ...(flags.blockId ? { blockId: flags.blockId } : {}),
        addedBy: "cli",
      }));
    }
    const res = await fetch(`${BASE_HTTP}/api/screens/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: positional, patch }),
    });
    if (!res.ok) throw await apiError(res, `Mark ${targetStatus}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "artifact") {
    const sub = positional[0];
    const screenId = positional[1];
    const target = positional[2];
    if ((sub !== "add" && sub !== "remove") || !screenId || !target) {
      throw new Error(
        'Usage: maistro artifact add <screenId> <path> [--title "<label>"] [--block <itemId>]\n       maistro artifact remove <screenId> <artifactIdOrPath>',
      );
    }
    await ensureDaemon();
    const patch: ScreenUpdatePatch =
      sub === "add"
        ? {
            addArtifacts: [
              {
                path:
                  /^https?:\/\//i.test(target) || target.startsWith("~") || isAbsolute(target)
                    ? target
                    : resolve(process.cwd(), target),
                ...(flags.title ? { title: flags.title } : {}),
                ...(flags.blockId ? { blockId: flags.blockId } : {}),
                addedBy: "cli",
              },
            ],
          }
        : { removeArtifactIds: [target] };
    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw await apiError(res, `Artifact ${sub} on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "pr") {
    const sub = positional[0];
    const screenId = positional[1];
    const target = positional[2];
    if ((sub !== "add" && sub !== "remove") || !screenId || !target) {
      throw new Error(
        'Usage: maistro pr add <screenId> <prUrl> [--title "<label>"] [--block <itemId>] [--status open|draft|merged|closed]\n       maistro pr remove <screenId> <prIdOrUrl>',
      );
    }
    await ensureDaemon();
    const prStatus =
      flags.status === "open" || flags.status === "draft" || flags.status === "merged" || flags.status === "closed"
        ? (flags.status as PrStatus)
        : undefined;
    const patch: ScreenUpdatePatch =
      sub === "add"
        ? {
            addPrs: [
              {
                url: target.trim(),
                ...(flags.title ? { title: flags.title } : {}),
                ...(flags.blockId ? { blockId: flags.blockId } : {}),
                ...(prStatus ? { status: prStatus } : {}),
                addedBy: "cli",
              },
            ],
          }
        : { removePrIds: [target] };
    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw await apiError(res, `PR ${sub} on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "prune-stale") {
    await ensureDaemon();
    const payload: { workspace?: string; minAgeMs: number } = {
      minAgeMs: flags.minAgeMs ?? 0,
    };
    if (flags.workspace) {
      payload.workspace = slugifyWorkspace(flags.workspace);
    }
    const res = await fetch(`${BASE_HTTP}/api/screens/prune-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await apiError(res, "Prune stale pending screens");
    const data = (await res.json()) as {
      ok?: boolean;
      pruned?: number | string[];
      count?: number;
      ids?: string[];
    };
    if (flags.json) {
      console.log(JSON.stringify(data));
      return;
    }
    const ids = Array.isArray(data.ids)
      ? data.ids
      : Array.isArray(data.pruned)
        ? data.pruned
        : [];
    const count =
      typeof data.count === "number"
        ? data.count
        : typeof data.pruned === "number"
          ? data.pruned
          : ids.length;
    console.log(
      count === 0
        ? "No stale disconnected pending screens to prune."
        : `Pruned ${count} stale pending screen${count === 1 ? "" : "s"}${ids.length > 0 ? `: ${ids.join(", ")}` : "."}`,
    );
    return;
  }

  if (cmd === "reply") {
    const screenId = positional[0];
    const itemId = positional[1];
    const rawText = positional.slice(2).join(" ");
    if (!screenId || !itemId || !rawText) {
      throw new Error('Usage: maistro reply <screenId> <itemId> [--message-id <id>] "<text>"');
    }
    const text = rawText === "-" ? await new Response(Bun.stdin.stream()).text() : rawText;
    await ensureDaemon();
    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemId,
        text,
        ...(flags.messageId ? { messageId: flags.messageId } : {}),
        ...(flags.author ? { author: flags.author } : {}),
        streaming: false,
      }),
    });
    if (!res.ok) throw await apiError(res, `Reply on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "review" || cmd === "done") {
    const screenId = positional[0];
    const itemIds = positional.slice(1);
    if (!screenId) {
      throw new Error(`Usage: maistro ${cmd} <screenId> [itemId...] [--note "<summary>"]`);
    }
    await ensureDaemon();
    const now = Date.now();
    const patch: ScreenUpdatePatch = {};

    if (itemIds.length > 0) {
      const itemStates: Record<string, { state: "review" | "done"; updatedAt: number; summary?: string }> = {};
      for (const itemId of itemIds) {
        itemStates[itemId] = {
          state: cmd,
          updatedAt: now,
          ...(flags.note ? { summary: flags.note } : {}),
        };
      }
      patch.itemStates = itemStates;
    } else {
      const getRes = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`);
      if (!getRes.ok) throw await apiError(getRes, `Lookup screen ${screenId}`);
      const payload = (await getRes.json()) as ScreenRecord | { screen: ScreenRecord };
      const existing = "screen" in payload && payload.screen ? payload.screen : (payload as ScreenRecord);

      const itemStates: Record<string, { state: "review" | "done"; updatedAt: number; summary?: string }> = {};
      for (const [itemId, exec] of Object.entries(existing.itemStates ?? {})) {
        if (
          exec.state === "running" ||
          exec.state === "queued" ||
          (cmd === "done" && exec.state === "review")
        ) {
          itemStates[itemId] = {
            state: cmd,
            updatedAt: now,
            ...(flags.note ? { summary: flags.note } : exec.summary ? { summary: exec.summary } : {}),
          };
        }
      }
      if (Object.keys(itemStates).length > 0) {
        patch.itemStates = itemStates;
      }
      patch.status = cmd;
      if (flags.note?.trim()) {
        const prevNotes = existing.notes?.trim() ?? "";
        patch.notes = prevNotes ? `${prevNotes}\n\n${flags.note.trim()}` : flags.note.trim();
      }
    }

    if (flags.artifacts.length > 0) {
      patch.addArtifacts = flags.artifacts.map((raw) => {
        const resolved =
          /^https?:\/\//i.test(raw) || raw.startsWith("~") || isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
        return {
          path: resolved,
          ...(flags.blockId ? { blockId: flags.blockId } : {}),
          addedBy: "agent",
        };
      });
    }
    if (flags.prs.length > 0) {
      patch.addPrs = flags.prs.map((raw) => ({
        url: raw.trim(),
        ...(flags.blockId ? { blockId: flags.blockId } : {}),
        addedBy: "agent",
      }));
    }

    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw await apiError(res, `Mark ${cmd} on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "item-state") {
    const screenId = positional[0];
    const itemId = positional[1];
    const state = positional[2];
    const valid = new Set(["running", "queued", "review", "done", "failed", "deferred", "clear"]);
    if (!screenId || !itemId || !state || !valid.has(state)) {
      throw new Error(
        "Usage: maistro item-state <screenId> <itemId> <running|queued|review|done|failed|deferred|clear> [--note \"<summary>\"]",
      );
    }
    await ensureDaemon();
    const itemStates =
      state === "clear"
        ? { [itemId]: null }
        : {
            [itemId]: {
              state,
              updatedAt: Date.now(),
              ...(flags.note ? { summary: flags.note } : {}),
            },
          };
    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemStates }),
    });
    if (!res.ok) throw await apiError(res, `Update item state on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "get") {
    const screenId = positional[0];
    if (!screenId) throw new Error("Usage: maistro get <screenId> [--mark-delivered] [--json]");
    await ensureDaemon();
    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`);
    if (!res.ok) throw await apiError(res, `Get screen ${screenId}`);
    const data = (await res.json()) as Record<string, unknown>;
    if (flags.markDelivered) {
      const delRes = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}/delivered`, {
        method: "POST",
      });
      if (!delRes.ok) throw await apiError(delRes, `Mark delivered ${screenId}`);
      const delData = (await delRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (typeof delData.deliveredAt === "number") {
        if (data.screen && typeof data.screen === "object") {
          (data.screen as Record<string, unknown>).deliveredAt = delData.deliveredAt;
        } else {
          data.deliveredAt = delData.deliveredAt;
        }
      }
    }
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "wait") {
    const screenId = positional[0];
    if (!screenId) throw new Error("Usage: maistro wait <screenId>");
    await ensureDaemon();
    const checkRes = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}`);
    if (!checkRes.ok) throw await apiError(checkRes, `Lookup screen ${screenId}`);
    const payload = (await checkRes.json()) as ScreenRecord | { screen: ScreenRecord };
    const screen = "screen" in payload && payload.screen ? payload.screen : (payload as ScreenRecord);

    if (screen.status === "answered" && screen.response) {
      await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}/delivered`, {
        method: "POST",
      }).catch(() => {});
      console.log(JSON.stringify({ screenId: screen.id, workspace: screen.workspace, ...screen.response }));
      return;
    }

    const answer = await waitForAnswer(screenId);
    console.log(JSON.stringify({ screenId, workspace: screen.workspace, ...answer }));
    return;
  }

  if (cmd === "search") {
    const query = positional.join(" ").trim();
    if (!query) throw new Error("Usage: maistro search <query> [--workspace <slug>] [--limit N] [--json]");
    await ensureDaemon();
    const params = new URLSearchParams({ q: query });
    if (flags.workspace) params.set("workspace", slugifyWorkspace(flags.workspace));
    if (flags.limit) params.set("limit", String(flags.limit));
    const res = await fetch(`${BASE_HTTP}/api/decisions?${params.toString()}`);
    if (!res.ok) throw await apiError(res, "Search decisions");
    const data = (await res.json()) as DecisionEntry[] | { decisions: DecisionEntry[] };
    const list = Array.isArray(data) ? data : data.decisions ?? [];
    if (flags.json) {
      console.log(JSON.stringify(list));
      return;
    }
    printTable(
      ["SCREEN", "WORKSPACE", "KIND", "LABEL", "VALUE"],
      list.map((d) => [
        d.screenId,
        d.workspace,
        d.kind,
        truncate(d.label, 28),
        truncate(d.value, 48),
      ]),
    );
    return;
  }

  if (cmd === "archive" || cmd === "unarchive") {
    const screenId = positional[0];
    if (!screenId) throw new Error(`Usage: maistro ${cmd} <screenId>`);
    await ensureDaemon();
    const res = await fetch(`${BASE_HTTP}/api/screens/${encodeURIComponent(screenId)}/${cmd}`, {
      method: "POST",
    });
    if (!res.ok) throw await apiError(res, `${cmd} screen ${screenId}`);
    const data = await res.json();
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "export") {
    await ensureDaemon();
    const params = new URLSearchParams();
    if (flags.workspace) params.set("workspace", slugifyWorkspace(flags.workspace));
    const qs = params.toString();
    const res = await fetch(`${BASE_HTTP}/api/export${qs ? `?${qs}` : ""}`);
    if (!res.ok) throw await apiError(res, "Export decisions");
    process.stdout.write(await res.text());
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run "maistro --help" for usage.`);
}

main().catch((err) => {
  console.error(`[maistro error] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
