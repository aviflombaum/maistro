#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canRunGit, packaged, daemonBinary, resources } from "../src/runtime.ts";
import pkg from "../package.json";
import { classifyBlocks } from "../src/blocks.ts";
import {
  slugifyWorkspace,
  type ArtifactInput,
  type DecisionEntry,
  type DispatchJobRecord,
  type ItemPriority,
  type LinearIssueInput,
  type LinearIssueStateType,
  type PaletteBlock,
  type PrInput,
  type PrStatus,
  type ScreenProvenance,
  type ScreenRecord,
  type ScreenResponse,
  type ScreenStatus,
  type ScreenUpdatePatch,
  type WorkspaceSummary,
} from "../src/types.ts";
import { CONFIG_PATH, getDefaultPort, getSocketPath, getStateDir } from "../src/config.ts";
import { buildOpenUiArgs, findNativeAppPath } from "../src/open-ui.ts";
import { detectTerminalProvenance } from "../src/terminals/index.ts";
import { validateSpec } from "../src/validate.ts";

const VERSION = pkg.version;
const VALID_STATUSES = new Set<ScreenStatus>([
  "pending",
  "answered",
  "shown",
  "review",
  "waiting",
  "filed",
  "deferred",
  "done",
  "superseded",
  "dismissed",
]);
const VALID_PRIORITIES = new Set<ItemPriority>(["p0", "p1", "p2", "p3"]);
const PORT = getDefaultPort();
const BASE_HTTP = `http://127.0.0.1:${PORT}`;
const BASE_WS = `ws://127.0.0.1:${PORT}`;
const SOCKET_PATH = getSocketPath();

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
  linearIssues: string[];
  removeLinearIssues: string[];
  stateType?: string;
  parent?: string;
  force: boolean;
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
  promptRouting?: boolean;
  noPromptRouting: boolean;
  migrate?: boolean;
  omakase: boolean;
  follow: boolean;
  purge: boolean;
  next: boolean;
  screen?: string;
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
    linearIssues: [],
    removeLinearIssues: [],
    force: false,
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
    noPromptRouting: false,
    omakase: false,
    follow: false,
    purge: false,
    next: false,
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
    } else if (arg === "--prompt-routing") {
      flags.promptRouting = true;
    } else if (arg === "--no-prompt-routing") {
      flags.noPromptRouting = true;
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
    } else if (arg === "--migrate") {
      flags.migrate = true;
    } else if (arg === "--omakase" || arg === "--yes" || arg === "-y") {
      flags.omakase = true;
    } else if (arg === "--follow" || arg === "-f") {
      flags.follow = true;
    } else if (arg === "--purge") {
      flags.purge = true;
    } else if (arg === "--next") {
      flags.next = true;
    } else if (arg === "--force") {
      flags.force = true;
    } else if (arg === "--screen" || arg.startsWith("--screen=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.screen = value;
      i = nextIdx;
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
    } else if (arg === "--linear" || arg.startsWith("--linear=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.linearIssues.push(value);
      i = nextIdx;
    } else if (arg === "--remove-linear" || arg.startsWith("--remove-linear=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.removeLinearIssues.push(value);
      i = nextIdx;
    } else if (arg === "--state-type" || arg.startsWith("--state-type=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.stateType = value;
      i = nextIdx;
    } else if (arg === "--parent" || arg.startsWith("--parent=")) {
      const { value, nextIdx } = readValue(arg, i);
      flags.parent = value;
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
  let branch: string | undefined;
  const gitInfo = canRunGit() && spawnSync("git", ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (gitInfo && gitInfo.status === 0 && gitInfo.stdout) {
    const lines = gitInfo.stdout.trim().split(/\r?\n/);
    if (lines[0]?.trim()) repoPath = lines[0].trim();
    if (lines[1]?.trim()) branch = lines[1].trim();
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

  const terminalProv = detectTerminalProvenance(cwd);

  const sessionId =
    nonEmpty(flags?.session) ??
    nonEmpty(process.env.ANTIGRAVITY_CONVERSATION_ID) ??
    nonEmpty(process.env.CLAUDE_SESSION_ID) ??
    nonEmpty(process.env.CODEX_THREAD_ID) ??
    terminalProv?.cmuxSurfaceId ??
    (terminalProv?.terminal && terminalProv.terminalSurfaceId
      ? `${terminalProv.terminal}:${terminalProv.terminalSurfaceId}`
      : undefined);

  const provenance: ScreenProvenance = {
    cwd,
    ...(terminalProv ?? {}),
  };
  if (harness) provenance.harness = harness;
  if (model) provenance.model = model;
  if (effort) provenance.effort = effort;
  if (sessionId) provenance.sessionId = sessionId;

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

function resolveStableBunExecutable(): string {
  const candidates = [
    join(homedir(), ".local", "share", "mise", "shims", "bun"),
    join(homedir(), ".bun", "bin", "bun"),
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun",
  ];
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return process.execPath;
}

function buildLaunchdPlist(): string {
  const bunBin = packaged ? daemonBinary : resolveStableBunExecutable();
  const pathEnv = [
    join(homedir(), ".local", "bin"),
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
    <string>${xmlEscape(bunBin)}</string>
    ${packaged ? "" : `<string>${xmlEscape(DAEMON_PATH)}</string>`}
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
  // Only the owning app may reload a suspended service during a bundle swap.
  if (plist.includes("/Contents/MacOS/maistro-daemon")) return false;
  const installedPort = plist.match(/<key>MAISTRO_PORT<\/key>\s*<string>(\d+)<\/string>/)?.[1];
  if (Number(installedPort) !== PORT) return false;
  const domain = guiDomain();
  const target = `${domain}/${LAUNCHD_LABEL}`;
  const kick = spawnSync("/bin/launchctl", ["kickstart", "-k", target], { stdio: "ignore" });
  if (kick.status === 0) return true;
  const boot = spawnSync("/bin/launchctl", ["bootstrap", domain, LAUNCHD_PLIST], { stdio: "ignore" });
  return boot.status === 0;
}

interface DaemonStatusPayload {
  ok: boolean;
  version?: string;
  userName?: string;
  pid?: number;
  uptimeMs?: number;
  port?: number;
  url?: string;
  browserClients?: number;
  screenCount?: number;
  pendingCount?: number;
  undeliveredCount?: number;
  workspaceCount?: number;
  persisted?: boolean;
}

let warnedDaemonVersionMismatch = false;

function fetchDaemonRaw(path: string, init?: RequestInit): Promise<Response> {
  const url = `${BASE_HTTP}${path}`;
  if (SOCKET_PATH && existsSync(SOCKET_PATH)) {
    return fetch(url, { ...(init ?? {}), unix: SOCKET_PATH } as RequestInit).catch(() => fetch(url, init));
  }
  return fetch(url, init);
}

async function getStatus(): Promise<DaemonStatusPayload | null> {
  try {
    const res = await fetchDaemonRaw("/api/status", { signal: AbortSignal.timeout(600) });
    if (!res.ok) return null;
    const st = (await res.json()) as DaemonStatusPayload;
    if (st.version && st.version !== VERSION && !warnedDaemonVersionMismatch) {
      warnedDaemonVersionMismatch = true;
      process.stderr.write(
        `[maistro] Notice: running daemon is v${st.version} while CLI is v${VERSION} — run 'maistro upgrade' or 'maistro stop' to reload.\n`,
      );
    }
    return st;
  } catch {
    return null;
  }
}

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const method = init?.method?.toUpperCase();
  let effectiveInit = init;
  if (method === "PATCH" || (method === "POST" && path === "/api/screens/bulk")) {
    const headers = new Headers(init?.headers);
    if (!headers.has("X-Maistro-Actor")) {
      headers.set("X-Maistro-Actor", "agent");
    }
    effectiveInit = { ...init, headers };
  }
  try {
    return await fetchDaemonRaw(path, effectiveInit);
  } catch {
    await ensureDaemon();
    return await fetchDaemonRaw(path, effectiveInit);
  }
}

function resolveArtifactPath(raw: string): string {
  return /^https?:\/\//i.test(raw) || raw.startsWith("~") || isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
}

function resolveArtifactInputs(paths: string[], opts: { blockId?: string; title?: string; addedBy: string }): ArtifactInput[] {
  return paths.map((raw) => ({
    path: resolveArtifactPath(raw),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.blockId ? { blockId: opts.blockId } : {}),
    addedBy: opts.addedBy,
  }));
}

function resolvePrInputs(urls: string[], opts: { blockId?: string; title?: string; status?: PrStatus; addedBy: string }): PrInput[] {
  return urls.map((raw) => ({
    url: raw.trim(),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.blockId ? { blockId: opts.blockId } : {}),
    ...(opts.status ? { status: opts.status } : {}),
    addedBy: opts.addedBy,
  }));
}

const VALID_LINEAR_STATE_TYPES = new Set<LinearIssueStateType>([
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);

function parseLinearStateType(raw?: string): LinearIssueStateType | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!VALID_LINEAR_STATE_TYPES.has(cleaned as LinearIssueStateType)) {
    throw new Error(
      `Invalid --state-type "${raw}". Expected one of: backlog, unstarted, started, completed, canceled.`,
    );
  }
  return cleaned as LinearIssueStateType;
}

function resolveLinearInputs(
  raws: string[],
  opts: {
    blockId?: string;
    title?: string;
    state?: string;
    stateType?: LinearIssueStateType;
    parentIdentifier?: string;
    addedBy: string;
  },
): LinearIssueInput[] {
  return raws.map((raw) => {
    const trimmed = raw.trim();
    const isUrl = /^https?:\/\//i.test(trimmed);
    return {
      ...(isUrl ? { url: trimmed } : { identifier: trimmed.toUpperCase() }),
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.state ? { state: opts.state } : {}),
      ...(opts.stateType ? { stateType: opts.stateType } : {}),
      ...(opts.parentIdentifier ? { parentIdentifier: opts.parentIdentifier.trim().toUpperCase() } : {}),
      ...(opts.blockId ? { blockId: opts.blockId } : {}),
      addedBy: opts.addedBy,
    };
  });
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

  if (packaged || (existsSync(LAUNCHD_PLIST) && readFileSync(LAUNCHD_PLIST, "utf8").includes("/Contents/MacOS/maistro-daemon"))) {
    throw Error("Open mAIstro.app to start the bundled service.");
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

async function installLaunchd(migrate = false): Promise<void> {
  if (packaged) {
    const { installPackage } = await import("../src/packaged-service.ts");
    return installPackage(LAUNCHD_PLIST, buildLaunchdPlist(), migrate);
  }
  if (existsSync(LAUNCHD_PLIST) && readFileSync(LAUNCHD_PLIST, "utf8").includes("/Contents/MacOS/maistro-daemon")) {
    throw Error("The installed app manages this daemon. Unregister it before switching to a source install.");
  }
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

  let bootErr = "";
  let bootstrapped = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    const boot = spawnSync("/bin/launchctl", ["bootstrap", domain, LAUNCHD_PLIST], { encoding: "utf8" });
    if (boot.status === 0) {
      bootstrapped = true;
      break;
    }
    bootErr = (boot.stderr || boot.stdout || "").trim();
    // launchd returns status 5 (EIO) while asynchronous bootout teardown is still completing
    await Bun.sleep(250);
  }
  if (!bootstrapped) {
    throw new Error(`launchctl bootstrap failed: ${bootErr}`);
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

async function uninstallLaunchd(opts: { purge?: boolean } = {}): Promise<void> {
  if (process.platform === "darwin") {
    const target = `${guiDomain()}/${LAUNCHD_LABEL}`;
    spawnSync("/bin/launchctl", ["bootout", target], { stdio: "ignore" });
  }
  if (await getStatus()) {
    await fetch(`${BASE_HTTP}/api/stop`, { method: "POST" }).catch(() => {});
  }
  if (existsSync(LAUNCHD_PLIST)) {
    unlinkSync(LAUNCHD_PLIST);
  }
  if (process.platform === "darwin") {
    spawnSync("/usr/bin/osascript", ["-e", 'tell application "mAIstro" to quit'], { stdio: "ignore" });
  }
  const repoRoot = resolve(__dirname, "..");
  for (const dir of [".agents", ".claude", ".codex", ".gemini"]) {
    for (const skillName of ["maistro", "delegate-claude", "delegate-codex"]) {
      const candidate = join(homedir(), dir, "skills", skillName);
      try {
        const st = lstatSync(candidate, { throwIfNoEntry: false });
        if (!st?.isSymbolicLink()) continue;
        const linkTarget = resolve(dirname(candidate), readlinkSync(candidate));
        if (
          skillName === "maistro" ||
          linkTarget.startsWith(repoRoot) ||
          linkTarget.startsWith(join(homedir(), ".agents", "skills", "delegate-"))
        ) {
          unlinkSync(candidate);
        }
      } catch {}
    }
  }

  try {
    const { removePromptRoutingBlocks } = await import("../src/setup.ts");
    removePromptRoutingBlocks();
  } catch {}

  if (opts.purge) {
    const trashTargets = [
      findNativeAppPath(),
      CONFIG_PATH,
      STATE_DIR,
    ].filter((p): p is string => Boolean(p && existsSync(p)));
    if (trashTargets.length > 0 && existsSync("/usr/bin/trash")) {
      spawnSync("/usr/bin/trash", trashTargets, { stdio: "ignore" });
    }
    console.log("maistro uninstalled (LaunchAgent, skill links, app, config, and state moved to Trash).");
  } else {
    console.log("maistro uninstalled (LaunchAgent & skill symlinks removed; ledger preserved — pass --purge to move app/state/config to Trash).");
  }
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json|jsonc)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
  return fenced?.[1] ? fenced[1].trim() : trimmed;
}

async function readSpecInput(arg: string | undefined, cmdName: string): Promise<Record<string, unknown>> {
  let raw = "";
  if (!arg || arg === "-") {
    if (!arg && process.stdin.isTTY) {
      throw new Error(
        `No JSON spec file or stdin pipe provided to 'maistro ${cmdName}'. Pass a file path, pipe JSON via stdin, or pass '-' (Ctrl+D to end). Run 'maistro ${cmdName} --help' for an example.`,
      );
    }
    raw = await new Response(Bun.stdin.stream()).text();
  } else {
    raw = readFileSync(arg, "utf8");
  }
  const cleaned = stripJsonCodeFences(raw);
  if (!cleaned) {
    throw new Error("Empty JSON spec passed to maistro.");
  }
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `Invalid JSON spec (${err instanceof Error ? err.message : "parse error"}). Run 'maistro validate' to check your spec syntax.`,
    );
  }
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
            } else if (msg.type === "closed" && !settled) {
              settled = true;
              ws.close();
              resolve({ action: "closed", status: typeof msg.status === "string" ? msg.status : "closed" });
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

const SUBCOMMANDS = [
  "ask",
  "show",
  "validate",
  "claim",
  "jobs",
  "start",
  "review",
  "done",
  "file",
  "defer",
  "waiting",
  "artifact",
  "pr",
  "linear",
  "item-state",
  "reply",
  "workspaces",
  "history",
  "get",
  "wait",
  "update",
  "move",
  "dismiss",
  "prune-stale",
  "search",
  "archive",
  "unarchive",
  "export",
  "open",
  "setup",
  "upgrade",
  "doctor",
  "install",
  "uninstall",
  "logs",
  "completions",
  "status",
  "stop",
  "version",
];

function printCompletions(shell: string): void {
  const cmds = SUBCOMMANDS.join(" ");
  if (shell === "bash") {
    console.log(`_maistro_completions() {\n  local cur="\${COMP_WORDS[COMP_CWORD]}"\n  if [[ \${COMP_CWORD} -eq 1 ]]; then\n    COMPREPLY=( $(compgen -W "${cmds}" -- "$cur") )\n  fi\n}\ncomplete -F _maistro_completions maistro`);
    return;
  }
  if (shell === "fish") {
    for (const c of SUBCOMMANDS) {
      console.log(`complete -c maistro -f -n "__fish_use_subcommand" -a "${c}"`);
    }
    return;
  }
  console.log(`#compdef maistro\n_maistro() {\n  local -a subcmds\n  subcmds=(${SUBCOMMANDS.map((c) => `'${c}'`).join(" ")})\n  _arguments '1:command:compadd -a subcmds' '*::arg:_files'\n}\ncompdef _maistro maistro`);
}

function printCommandHelp(topic?: string): boolean {
  if (topic === "ask" || topic === "show") {
    console.log(`maistro ${topic} [file|-] [options]

${topic === "ask" ? "Push an interactive decision screen and wait over WebSocket for user response." : "Push a non-blocking visual status/context board and exit immediately."}

Options:
  --workspace, -w <slug>   Override workspace slug (defaults to git repo name)
  --tag <label>            Attach a filterable tag
  --priority, -p <p0..p3>  Explicit screen priority
  --artifact, -a <path>    Attach local file or URL deliverable (repeatable)
  --pr <prUrl>             Attach GitHub PR link (repeatable)
  --linear <urlOrKey>      Attach Linear issue URL or key e.g. ENG-870 (repeatable)
  --model <name>           Model provenance badge (e.g. "claude-opus-4-6")
  --effort <level>         Effort provenance badge (e.g. "high")
  --harness <name>         Agent harness name ("claude", "codex", "antigravity")
  --open                   Force-open / focus mAIstro.app (even if hidden via Cmd+W)
  --silent                 Suppress chime, notification banner, and auto-open

Example:
  maistro ${topic} --model "claude-sonnet-4-6" --effort "high" <<'EOF'
  {
    "title": "Storage Strategy",
    "blocks": [
      {
        "kind": "choice",
        "id": "store",
        "title": "Persistence Layer",
        "options": [
          { "value": "sqlite", "label": "SQLite (WAL)", "recommended": true },
          { "value": "postgres", "label": "Postgres" }
        ]
      }
    ]
  }
  EOF`);
    return true;
  }
  if (topic === "claim") {
    console.log(`maistro claim <jobId> [--json]
maistro claim --next [--screen <screenId>] [--workspace <slug>] [--json]

Atomically claim & acknowledge a durable dispatch job from the SQLite outbox over the Unix socket,
transitioning its items to In Progress ("running") and printing the full dispatch prompt to stdout.`);
    return true;
  }
  if (topic === "start") {
    console.log(`maistro start <screenId> [itemId...] [--note "<summary>"]

Mark a screen's tracked task items (or specific itemId(s)) as In Progress ("running").
Call this whenever the user approves work in terminal chat so mAIstro shows it in In Progress immediately.`);
    return true;
  }
  if (topic === "pr") {
    console.log(`maistro pr add <screenId> <prUrl> [--title "<label>"] [--block <itemId>] [--status open|draft|merged|closed]
maistro pr remove <screenId> <prIdOrUrl>

Attach or remove first-class GitHub PR links on a screen or specific task block.`);
    return true;
  }
  if (topic === "linear") {
    console.log(`maistro linear add <screenId> <urlOrKey> [--title "<label>"] [--status "<state>"] [--state-type backlog|unstarted|started|completed|canceled] [--parent <KEY>] [--block <itemId>]
maistro linear remove <screenId> <idOrKeyOrUrl>

Attach or remove first-class Linear issues and sub-issues on a screen or specific task block.`);
    return true;
  }
  return false;
}

function printHelp(): void {
  console.log(`maistro v${VERSION} — persistent zero-token WebSocket UI & decision ledger

Commands:
  maistro ask [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>] [--pr <url>] [--linear <urlOrKey>]
              [--model <name>] [--effort <level>] [--harness <name>] [--session <id>] [--open] [--silent]
      Push interactive screen, wait over WebSocket for Submit/Execute, print answer JSON
  maistro show [file|-] [--workspace <slug>] [--tag <label>] [--priority p0|p1|p2|p3] [--artifact <path>] [--pr <url>] [--linear <urlOrKey>]
               [--model <name>] [--effort <level>] [--harness <name>] [--session <id>] [--open] [--silent]
      Push non-blocking visual board and print screen metadata JSON
  maistro validate [file|-]
      Validate a palette JSON spec against the schema (exit 0 if valid, 1 with hints if invalid)
  maistro claim [<jobId>|--next] [--screen <screenId>] [--workspace <slug>] [--json]
      Atomically claim & acknowledge a durable dispatch job and print its full prompt cleanly to stdout
  maistro jobs [--screen <screenId>] [--workspace <slug>] [--status queued|leased|poked|running|completed] [--json]
      List durable dispatch outbox jobs recorded in SQLite
  maistro start <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
      Mark dispatched or chat-approved item(s) as In Progress ("running")
  maistro review <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...] [--force]
      Mark dispatched item(s) or whole screen as To Review (ready for review)
  maistro done <screenId> [itemId...] [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
      Mark dispatched item(s) or whole screen as Done (moves to Finished)
  maistro file <screenId...> [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
      Mark screen(s) as Filed (done for now / kept for reference)
  maistro defer <screenId...> [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
      Defer screen(s) to the backlog
  maistro waiting <screenId...> [--note "<summary>"] [--artifact <path>...] [--pr <url>...] [--linear <urlOrKey>...]
      Mark screen(s) as Waiting (delegated / blocked on someone else)
  maistro artifact add <screenId> <path> [--title "<label>"] [--block <itemId>]
  maistro artifact remove <screenId> <artifactIdOrPath>
      Attach or remove a linked local file or URL artifact on a screen
  maistro pr add <screenId> <prUrl> [--title "<label>"] [--block <itemId>] [--status open|draft|merged|closed]
  maistro pr remove <screenId> <prIdOrUrl>
      Attach or remove a linked GitHub PR on a screen or task item
  maistro linear add <screenId> <urlOrKey> [--title "<label>"] [--status "<state>"] [--state-type backlog|unstarted|started|completed|canceled] [--parent <KEY>] [--block <itemId>]
  maistro linear remove <screenId> <idOrKeyOrUrl>
      Attach or remove a linked Linear issue or sub-issue on a screen or task item
  maistro item-state <screenId> <itemId> <running|queued|review|done|failed|deferred|clear> [--note "<summary>"]
      Set or clear the execution stage of a single item block
  maistro reply <screenId> <itemId> [--message-id <id>] [--author <name>] "<text>"
      Post an agent reply into an item's inline Q&A thread
  maistro workspaces [--json]
      List workspaces with screen, pending, and undelivered counts
  maistro history [--workspace <slug>] [--tag <tag>]
                  [--status pending|answered|shown|review|waiting|filed|deferred|done|superseded|dismissed]
                  [--undelivered] [--archived] [--limit N] [--json]
      List recorded screens from the SQLite decision ledger (pending* = live waiter)
  maistro get <screenId> [--mark-delivered] [--json]
      Fetch a screen record and response (summary on TTY, full JSON with --json or when piped)
  maistro wait <screenId>
      Re-attach to a pending screen (or return immediately if already answered/closed)
  maistro update <screenId> [--title T] [--workspace W] [--status ...] [--priority p0..p3|clear]
                 [--artifact <path>...] [--remove-artifact <id|path>...] [--pr <url>...] [--remove-pr <id|url>...]
                 [--linear <urlOrKey>...] [--remove-linear <id|key|url>...]
                 [--add-tag T] [--remove-tag T] [--note N] [--superseded-by ID] [--archive|--unarchive]
      Update screen metadata, priority, artifacts, PRs, Linear issues, tags, status, notes, or archive state
  maistro move <screenId...> --workspace <slug>
      Bulk-move one or more screens to another workspace
  maistro dismiss <screenId...>
      Bulk-mark one or more screens as dismissed
  maistro prune-stale [--workspace <slug>] [--min-age-ms <N>] [--json]
      Dismiss disconnected pending screens with no active CLI waiter (default min-age-ms: 3000)
  maistro search <query> [--workspace <slug>] [--limit N] [--json]
      Search past choices, checklists, comments, and notes
  maistro archive <screenId> | unarchive <screenId>
      Archive or unarchive a screen
  maistro export [--workspace <slug>]
      Export Markdown decision log to stdout
  maistro open [workspace]
      Ensure daemon is running & open http://127.0.0.1:${PORT}/ (or /w/<workspace>)
  maistro setup [--omakase] [--dry-run] [--no-open] [--no-starter-skills] [--prompt-routing|--no-prompt-routing]
      Interactive Omakase/Configure setup wizard (daemon, mAIstro.app, skills, config)
  maistro upgrade
      Rebuild UI & mAIstro.app and reload the running daemon after pulling updates
  maistro doctor [--json] [--strict]
      Check macOS, cmux, daemon, LaunchAgent, mAIstro.app, config, and skill health
  maistro install | uninstall [--purge]
      Install or remove LaunchAgent & skill symlinks (--purge moves app, config & state to Trash)
  maistro logs [--limit N] [--follow|-f]
      Print or tail ~/.local/state/maistro/daemon.log
  maistro completions [zsh|bash|fish]
      Print shell completion script (e.g. eval "$(maistro completions zsh)")
  maistro status [--json] | stop | version
      Inspect daemon status, stop daemon, or print version`);
}

async function main() {
  const { cmd, positional, flags } = parseCliArgs(process.argv.slice(2));

  if (cmd === "help" || flags.help) {
    const topic = cmd === "help" ? positional[0] : cmd;
    if (!printCommandHelp(topic)) {
      printHelp();
    }
    return;
  }

  if (cmd === "version") {
    console.log(VERSION);
    return;
  }

  if (cmd === "completions") {
    printCompletions((positional[0] || "zsh").toLowerCase());
    return;
  }

  if (cmd === "logs") {
    if (!existsSync(DAEMON_LOG)) {
      console.log(`No daemon log yet at ${DAEMON_LOG}`);
      return;
    }
    const lineCount = flags.limit ?? 60;
    if (flags.follow) {
      const tail = spawn("/usr/bin/tail", ["-n", String(lineCount), "-f", DAEMON_LOG], {
        stdio: "inherit",
      });
      await new Promise<void>((res) => tail.on("exit", () => res()));
      return;
    }
    const allLines = readFileSync(DAEMON_LOG, "utf8").split(/\r?\n/);
    const slice = allLines.slice(-Math.max(1, lineCount + (allLines.at(-1) === "" ? 1 : 0)));
    console.log(slice.join("\n").trimEnd());
    return;
  }

  if (!packaged && ["setup", "upgrade", "uninstall"].includes(cmd) && !flags.dryRun &&
      existsSync(LAUNCHD_PLIST) && readFileSync(LAUNCHD_PLIST, "utf8").includes("/Contents/MacOS/maistro-daemon")) {
    throw Error("An installed app owns this service. Use the CLI inside the app bundle.");
  }

  if (packaged && ["unregister", "prepare-update", "uninstall"].includes(cmd)) {
    const { detachPackage } = await import("../src/packaged-service.ts");
    if (flags.purge) throw Error("Packaged uninstall preserves user data. Remove the app separately.");
    await detachPackage(LAUNCHD_PLIST, cmd === "prepare-update");
    return;
  }

  if (cmd === "setup") {
    const { runSetup } = await import("../src/setup.ts");
    await runSetup({
      repoRoot: resources,
      port: PORT,
      omakaseFlag: flags.omakase,
      dryRun: flags.dryRun,
      noOpen: flags.noOpen,
      noStarters: flags.noStarters,
      promptRouting: flags.promptRouting,
      noPromptRouting: flags.noPromptRouting,
      installDaemon: () => installLaunchd(flags.migrate),
      ensureDaemon,
    });
    return;
  }

  if (cmd === "upgrade") {
    if (packaged) {
      console.log("Choose Check for Updates… in mAIstro.app or run brew upgrade --cask maistro for a cask installation.");
      return;
    }
    console.log("Rebuilding the current checkout. Fetch source changes separately.");
    const repoRoot = resolve(__dirname, "..");
    console.log(`Upgrading mAIstro v${VERSION} in ${repoRoot}...`);
    const depsRes = spawnSync(process.execPath, ["install"], { cwd: repoRoot, stdio: "inherit" });
    if (depsRes.status !== 0) throw new Error("bun install failed during upgrade.");
    const uiRes = spawnSync(process.execPath, ["run", "build:ui"], { cwd: repoRoot, stdio: "inherit" });
    if (uiRes.status !== 0) throw new Error("bun run build:ui failed during upgrade.");
    if (process.platform === "darwin" && (findNativeAppPath() || Bun.which("swiftc"))) {
      const appRes = spawnSync(process.execPath, ["run", "install:app"], { cwd: repoRoot, stdio: "inherit" });
      if (appRes.status !== 0) {
        throw Error("Native mAIstro.app rebuild failed. Retry with bun run install:app.");
      }
    }
    if (existsSync(LAUNCHD_PLIST)) {
      await installLaunchd();
    } else if (await getStatus()) {
      await fetch(`${BASE_HTTP}/api/stop`, { method: "POST" }).catch(() => {});
      await Bun.sleep(200);
      await ensureDaemon();
    }
    const running = await getStatus();
    if (running && running.version !== VERSION) throw Error(`Daemon is still running v${running.version}`);
    console.log(`✓ Rebuilt mAIstro v${VERSION}. Daemon: ${running?.version ?? "offline"}`);
    return;
  }

  if (cmd === "doctor") {
    const { runDoctor } = await import("../src/setup.ts");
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
    await uninstallLaunchd({ purge: flags.purge });
    return;
  }

  if (cmd === "status") {
    const st = await getStatus();
    if (!flags.json && process.stdout.isTTY) {
      if (!st) {
        console.log(`mAIstro daemon: stopped (${BASE_HTTP})`);
      } else {
        console.log(
          `mAIstro daemon v${st.version ?? VERSION} · running on ${st.url ?? BASE_HTTP} (pid ${st.pid ?? "?"}, ${st.persisted ? "persistent" : "memory"})`,
        );
        console.log(
          `Screens: ${st.screenCount ?? 0} total · ${st.pendingCount ?? 0} pending · ${st.workspaceCount ?? 0} workspaces · ${st.browserClients ?? 0} UI client(s)`,
        );
      }
    } else {
      console.log(JSON.stringify(st ?? { ok: false, running: false, url: BASE_HTTP }));
    }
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
    const spec = await readSpecInput(flags.file ?? positional[0], "validate");
    const result = validateSpec(spec);
    console.log(JSON.stringify({ ok: result.ok, blockCount: result.blockCount, issues: result.issues }));
    process.exit(result.ok ? 0 : 1);
  }

  if (cmd === "ask" || cmd === "show") {
    const spec = await readSpecInput(flags.file ?? positional[0], cmd);
    if (spec.blocks !== undefined) {
      const validation = validateSpec(spec);
      if (!validation.ok) {
        const formatted = validation.issues.map((iss) => `  - ${iss.path}: ${iss.message}`).join("\n");
        throw new Error(`Invalid mAIstro spec (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}):\n${formatted}`);
      }
    }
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
    const addedBy = ctx.provenance.harness || "cli";
    const artifacts = resolveArtifactInputs(flags.artifacts, { blockId: flags.blockId, addedBy });
    const prs = resolvePrInputs(flags.prs, { blockId: flags.blockId, addedBy });
    const linearIssues = resolveLinearInputs(flags.linearIssues, {
      blockId: flags.blockId,
      stateType: parseLinearStateType(flags.stateType),
      parentIdentifier: flags.parent,
      addedBy,
    });

    const res = await apiFetch("/api/screens", {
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
        ...(linearIssues.length > 0 ? { linearIssues } : {}),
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
    const uiOutcome =
      flags.silent && !flags.open
        ? "queued silently"
        : created.reusedTab && !flags.open
          ? "updated live UI"
          : findNativeAppPath()
            ? "opened mAIstro.app"
            : "opened browser";
    console.error(`[maistro] ${cmd} -> ${created.url} (screen=${created.id}, workspace=${resolvedWs}, ${uiOutcome})`);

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
    const res = await apiFetch("/api/workspaces");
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
    const params = new URLSearchParams();
    if (flags.workspace) params.set("workspace", slugifyWorkspace(flags.workspace));
    if (flags.tag) params.set("tag", flags.tag);
    if (flags.status) params.set("status", flags.status);
    if (flags.undelivered) params.set("undelivered", "true");
    if (flags.archived) params.set("archived", "true");
    if (flags.limit) params.set("limit", String(flags.limit));
    const qs = params.toString();
    const res = await apiFetch(`/api/screens${qs ? `?${qs}` : ""}`);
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
      patch.addArtifacts = resolveArtifactInputs(flags.artifacts, { blockId: flags.blockId, addedBy: "agent" });
    }
    if (flags.removeArtifacts.length > 0) {
      patch.removeArtifactIds = flags.removeArtifacts;
    }
    if (flags.prs.length > 0) {
      patch.addPrs = resolvePrInputs(flags.prs, { blockId: flags.blockId, addedBy: "agent" });
    }
    if (flags.removePrs.length > 0) {
      patch.removePrIds = flags.removePrs;
    }
    if (flags.linearIssues.length > 0) {
      patch.addLinearIssues = resolveLinearInputs(flags.linearIssues, {
        blockId: flags.blockId,
        stateType: parseLinearStateType(flags.stateType),
        parentIdentifier: flags.parent,
        addedBy: "agent",
      });
    }
    if (flags.removeLinearIssues.length > 0) {
      patch.removeLinearIssueIds = flags.removeLinearIssues;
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

    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`, {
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
    const res = await apiFetch("/api/screens/bulk", {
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
    const res = await apiFetch("/api/screens/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: positional, patch: { status: "dismissed" } }),
    });
    if (!res.ok) throw await apiError(res, "Bulk dismiss screens");
    const data = await res.json();
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "file" || cmd === "waiting" || cmd === "defer") {
    if (positional.length === 0) {
      throw new Error(`Usage: maistro ${cmd} <screenId...> [--note "<summary>"]`);
    }
    const targetStatus: ScreenStatus =
      cmd === "file" ? "filed" : cmd === "defer" ? "deferred" : "waiting";
    const patch: ScreenUpdatePatch = { status: targetStatus };
    if (flags.note !== undefined) patch.notes = flags.note;
    if (flags.artifacts.length > 0) {
      patch.addArtifacts = resolveArtifactInputs(flags.artifacts, { blockId: flags.blockId, addedBy: "cli" });
    }
    if (flags.prs.length > 0) {
      patch.addPrs = resolvePrInputs(flags.prs, { blockId: flags.blockId, addedBy: "cli" });
    }
    if (flags.linearIssues.length > 0) {
      patch.addLinearIssues = resolveLinearInputs(flags.linearIssues, {
        blockId: flags.blockId,
        stateType: parseLinearStateType(flags.stateType),
        parentIdentifier: flags.parent,
        addedBy: "cli",
      });
    }
    const res = await apiFetch("/api/screens/bulk", {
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
    const patch: ScreenUpdatePatch =
      sub === "add"
        ? { addArtifacts: resolveArtifactInputs([target], { title: flags.title, blockId: flags.blockId, addedBy: "cli" }) }
        : { removeArtifactIds: [target] };
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`, {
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
    const prStatus =
      flags.status === "open" || flags.status === "draft" || flags.status === "merged" || flags.status === "closed"
        ? (flags.status as PrStatus)
        : undefined;
    const patch: ScreenUpdatePatch =
      sub === "add"
        ? { addPrs: resolvePrInputs([target], { title: flags.title, blockId: flags.blockId, status: prStatus, addedBy: "cli" }) }
        : { removePrIds: [target] };
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw await apiError(res, `PR ${sub} on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "linear") {
    const sub = positional[0];
    const screenId = positional[1];
    const target = positional[2];
    if ((sub !== "add" && sub !== "remove") || !screenId || !target) {
      throw new Error(
        'Usage: maistro linear add <screenId> <urlOrKey> [--title "<label>"] [--status "<state>"] [--state-type backlog|unstarted|started|completed|canceled] [--parent <KEY>] [--block <itemId>]\n       maistro linear remove <screenId> <idOrKeyOrUrl>',
      );
    }
    const stateType = parseLinearStateType(flags.stateType);
    const patch: ScreenUpdatePatch =
      sub === "add"
        ? {
            addLinearIssues: resolveLinearInputs([target], {
              title: flags.title,
              state: flags.status,
              stateType,
              parentIdentifier: flags.parent,
              blockId: flags.blockId,
              addedBy: "cli",
            }),
          }
        : { removeLinearIssueIds: [target] };
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw await apiError(res, `Linear ${sub} on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "prune-stale") {
    const payload: { workspace?: string; minAgeMs: number } = {
      minAgeMs: flags.minAgeMs ?? 3000,
    };
    if (flags.workspace) {
      payload.workspace = slugifyWorkspace(flags.workspace);
    }
    const res = await apiFetch("/api/screens/prune-stale", {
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
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}/reply`, {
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

  if (cmd === "claim") {
    const jobId = positional[0];
    const ctx = detectContext(undefined, flags);
    if (!jobId && !flags.next) {
      throw new Error(
        "Usage: maistro claim <jobId> [--json]\n       maistro claim --next [--screen <screenId>] [--workspace <slug>] [--json]",
      );
    }

    let job: DispatchJobRecord | null = null;
    if (jobId) {
      const res = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pid: process.ppid || process.pid,
          sessionId: ctx.provenance.sessionId,
        }),
      });
      if (!res.ok) throw await apiError(res, `Claim job ${jobId}`);
      const data = (await res.json()) as { job: DispatchJobRecord };
      job = data.job;
    } else {
      const res = await apiFetch("/api/jobs/claim-next", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(flags.screen ? { screenId: flags.screen } : {}),
          ...(flags.workspace ? { workspace: slugifyWorkspace(flags.workspace) } : {}),
          ...(!flags.screen &&
          !flags.workspace &&
          (ctx.provenance.terminalSurfaceId || ctx.provenance.cmuxSurfaceId)
            ? { surfaceId: ctx.provenance.terminalSurfaceId || ctx.provenance.cmuxSurfaceId }
            : {}),
          ...(!flags.screen && !flags.workspace && ctx.provenance.sessionId
            ? { sessionId: ctx.provenance.sessionId }
            : {}),
          pid: process.ppid || process.pid,
        }),
      });
      if (!res.ok) throw await apiError(res, "Claim next job");
      const data = (await res.json()) as { job: DispatchJobRecord | null };
      job = data.job;
    }

    if (!job) {
      if (flags.json) {
        console.log(JSON.stringify({ ok: true, job: null }));
      } else {
        console.log("No queued mAIstro dispatch jobs.");
      }
      return;
    }

    if (flags.json) {
      console.log(JSON.stringify({ ok: true, job }));
    } else {
      process.stdout.write(job.prompt.endsWith("\n") ? job.prompt : `${job.prompt}\n`);
    }
    return;
  }

  if (cmd === "jobs") {
    const params = new URLSearchParams();
    if (flags.screen || positional[0]) params.set("screenId", (flags.screen || positional[0])!);
    if (flags.workspace) params.set("workspace", slugifyWorkspace(flags.workspace));
    if (flags.status) params.set("status", flags.status);
    if (flags.limit) params.set("limit", String(flags.limit));
    const qs = params.toString();
    const res = await apiFetch(`/api/jobs${qs ? `?${qs}` : ""}`);
    if (!res.ok) throw await apiError(res, "List dispatch jobs");
    const data = (await res.json()) as { jobs: DispatchJobRecord[] };
    const list = data.jobs ?? [];
    if (flags.json) {
      console.log(JSON.stringify(list));
      return;
    }
    printTable(
      ["JOB ID", "SCREEN", "KIND", "STATUS", "VIA", "ATTEMPTS", "AGE"],
      list.map((j) => [
        j.id,
        j.screenId,
        j.kind,
        j.status,
        j.dispatchedVia || "-",
        String(j.attempts),
        formatRelativeTime(j.createdAt),
      ]),
    );
    return;
  }

  if (cmd === "start") {
    const screenId = positional[0];
    const itemIds = positional.slice(1);
    if (!screenId) {
      throw new Error('Usage: maistro start <screenId> [itemId...] [--note "<summary>"]');
    }
    const now = Date.now();
    const itemStates: Record<string, { state: "running"; updatedAt: number; summary?: string }> = {};

    if (itemIds.length > 0) {
      for (const itemId of itemIds) {
        itemStates[itemId] = {
          state: "running",
          updatedAt: now,
          ...(flags.note ? { summary: flags.note } : {}),
        };
      }
    } else {
      const getRes = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`);
      if (!getRes.ok) throw await apiError(getRes, `Lookup screen ${screenId}`);
      const payload = (await getRes.json()) as ScreenRecord | { screen: ScreenRecord };
      const existing = "screen" in payload && payload.screen ? payload.screen : (payload as ScreenRecord);
      const blocks = Array.isArray(existing.spec?.blocks) ? (existing.spec.blocks as PaletteBlock[]) : [];
      const { tracked } = classifyBlocks(blocks, existing.actionableOverrides);
      for (const b of tracked) {
        const prevState = existing.itemStates?.[b.id]?.state;
        if (prevState === "done" || prevState === "deferred") continue;
        itemStates[b.id] = {
          state: "running",
          updatedAt: now,
          ...(flags.note ? { summary: flags.note } : {}),
        };
      }
    }

    const patch: ScreenUpdatePatch = {};
    if (Object.keys(itemStates).length > 0) {
      patch.itemStates = itemStates;
    }
    if (flags.artifacts.length > 0) {
      patch.addArtifacts = resolveArtifactInputs(flags.artifacts, { blockId: flags.blockId, addedBy: "agent" });
    }
    if (flags.prs.length > 0) {
      patch.addPrs = resolvePrInputs(flags.prs, { blockId: flags.blockId, addedBy: "agent" });
    }
    if (flags.linearIssues.length > 0) {
      patch.addLinearIssues = resolveLinearInputs(flags.linearIssues, {
        blockId: flags.blockId,
        stateType: parseLinearStateType(flags.stateType),
        parentIdentifier: flags.parent,
        addedBy: "agent",
      });
    }
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw await apiError(res, `Mark start on ${screenId}`);
    console.log(JSON.stringify(await res.json()));
    return;
  }

  if (cmd === "review" || cmd === "done") {
    const screenId = positional[0];
    const itemIds = positional.slice(1);
    if (!screenId) {
      throw new Error(`Usage: maistro ${cmd} <screenId> [itemId...] [--note "<summary>"]`);
    }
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
      const getRes = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`);
      if (!getRes.ok) throw await apiError(getRes, `Lookup screen ${screenId}`);
      const payload = (await getRes.json()) as ScreenRecord | { screen: ScreenRecord };
      const existing = "screen" in payload && payload.screen ? payload.screen : (payload as ScreenRecord);

      if (cmd === "review" && !flags.force) {
        const blocks = Array.isArray(existing.spec?.blocks) ? (existing.spec.blocks as PaletteBlock[]) : [];
        const hasChoiceBlock = blocks.some((b) => b?.kind === "choice");
        const hasItemStates = Object.keys(existing.itemStates ?? {}).length > 0;
        const resp = existing.response as (ScreenResponse & { answers?: Record<string, unknown> }) | undefined;
        const hasAnswers =
          Object.keys(resp?.decisions ?? {}).length > 0 ||
          Object.keys(resp?.answers ?? {}).length > 0;
        if (hasChoiceBlock && !hasItemStates && !hasAnswers) {
          throw new Error(
            `Refusing to mark ${screenId} as review: it has unanswered choice blocks and no started work. Leave it open for the user to decide (or use \`maistro ask\`), or pass --force if intentional.`,
          );
        }
      }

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
      patch.addArtifacts = resolveArtifactInputs(flags.artifacts, { blockId: flags.blockId, addedBy: "agent" });
    }
    if (flags.prs.length > 0) {
      patch.addPrs = resolvePrInputs(flags.prs, { blockId: flags.blockId, addedBy: "agent" });
    }
    if (flags.linearIssues.length > 0) {
      patch.addLinearIssues = resolveLinearInputs(flags.linearIssues, {
        blockId: flags.blockId,
        stateType: parseLinearStateType(flags.stateType),
        parentIdentifier: flags.parent,
        addedBy: "agent",
      });
    }

    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`, {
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
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`, {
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
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`);
    if (!res.ok) throw await apiError(res, `Get screen ${screenId}`);
    const data = (await res.json()) as Record<string, unknown>;
    if (flags.markDelivered) {
      const delRes = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}/delivered`, {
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
    if (!flags.json && process.stdout.isTTY) {
      const s = (data.screen && typeof data.screen === "object" ? data.screen : data) as ScreenRecord;
      console.log(`${s.id} · [${s.status}] ${s.title} (workspace: ${s.workspace})`);
      if (s.response) {
        console.log(`Response: ${JSON.stringify(s.response, null, 2)}`);
      }
    } else {
      console.log(JSON.stringify(data));
    }
    return;
  }

  if (cmd === "wait") {
    const screenId = positional[0];
    if (!screenId) throw new Error("Usage: maistro wait <screenId>");
    const checkRes = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}`);
    if (!checkRes.ok) throw await apiError(checkRes, `Lookup screen ${screenId}`);
    const payload = (await checkRes.json()) as ScreenRecord | { screen: ScreenRecord };
    const screen = "screen" in payload && payload.screen ? payload.screen : (payload as ScreenRecord);

    if (screen.status === "answered" && screen.response) {
      await apiFetch(`/api/screens/${encodeURIComponent(screenId)}/delivered`, {
        method: "POST",
      }).catch(() => {});
      console.log(JSON.stringify({ screenId: screen.id, workspace: screen.workspace, ...screen.response }));
      return;
    }
    if (
      screen.archivedAt ||
      screen.status === "dismissed" ||
      screen.status === "superseded" ||
      screen.status === "done"
    ) {
      console.log(
        JSON.stringify({
          screenId: screen.id,
          workspace: screen.workspace,
          action: "closed",
          status: screen.archivedAt ? "archived" : screen.status,
        }),
      );
      return;
    }

    const answer = await waitForAnswer(screenId);
    console.log(JSON.stringify({ screenId, workspace: screen.workspace, ...answer }));
    return;
  }

  if (cmd === "search") {
    const query = positional.join(" ").trim();
    if (!query) throw new Error("Usage: maistro search <query> [--workspace <slug>] [--limit N] [--json]");
    const params = new URLSearchParams({ q: query });
    if (flags.workspace) params.set("workspace", slugifyWorkspace(flags.workspace));
    if (flags.limit) params.set("limit", String(flags.limit));
    const res = await apiFetch(`/api/decisions?${params.toString()}`);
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
    const res = await apiFetch(`/api/screens/${encodeURIComponent(screenId)}/${cmd}`, {
      method: "POST",
    });
    if (!res.ok) throw await apiError(res, `${cmd} screen ${screenId}`);
    const data = await res.json();
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "export") {
    const params = new URLSearchParams();
    if (flags.workspace) params.set("workspace", slugifyWorkspace(flags.workspace));
    const qs = params.toString();
    const res = await apiFetch(`/api/export${qs ? `?${qs}` : ""}`);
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
