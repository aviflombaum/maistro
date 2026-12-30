#!/usr/bin/env bun
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { ServerWebSocket } from "bun";
import {
  getConfigPath,
  getDefaultPort,
  getSocketPath,
  getStateDir,
  inspectConfigFile,
  loadConfig,
  saveConfig,
  type MaistroConfig,
} from "./config.ts";
import { buildOpenUiArgs, resolveNotificationOpenUrl } from "./open-ui.ts";
import { refreshOpenPrs } from "./github.ts";
import {
  captureSentryError,
  isTelemetryDisabledByEnv,
  sendUmamiEvent,
} from "./telemetry.ts";
import { PaletteStore } from "./store.ts";
import {
  dispatchTerminalPrompt,
  focusTerminalTarget,
  getTerminalDisplayName,
  isTerminalProvider,
  isTerminalProviderAvailable,
  pollAllLiveAgents,
  resolveScreenTerminalTarget,
} from "./terminals/index.ts";
import { withReply, type ReplyUpdate } from "./replies.ts";
import { classifyBlocks } from "./blocks.ts";
import {
  slugifyWorkspace,
  type ArtifactInput,
  type AttachmentRef,
  type DispatchJobRecord,
  type ItemPriority,
  type LinearIssueInput,
  type LiveAgentSession,
  type PaletteBlock,
  type PaletteSpec,
  type PrInput,
  type ScreenProvenance,
  type ScreenRecord,
  type ScreenResponse,
  type ScreenUpdatePatch,
  type StateBroadcast,
  type TerminalProvider,
  type ThreadMessage,
} from "./types.ts";

import { resources, buildId } from "./runtime.ts";
import pkg from "../package.json";

export const PALETTE_VERSION = pkg.version;
export const DEFAULT_PORT = getDefaultPort();
const STARTED_AT = Date.now();

// Cap canonical daemon.log on boot (>5 MB -> retain last 1 MB) so launchd append never grows unbounded.
if (process.env.MAISTRO_DB_FILE !== "none") {
  try {
    const logPath = join(getStateDir(), "daemon.log");
    if (existsSync(logPath)) {
      const st = statSync(logPath);
      const MAX_LOG_BYTES = 5 * 1024 * 1024;
      const KEEP_LOG_BYTES = 1 * 1024 * 1024;
      if (st.size > MAX_LOG_BYTES) {
        const tailBuf = readFileSync(logPath).subarray(st.size - KEEP_LOG_BYTES);
        writeFileSync(logPath, tailBuf);
      }
    }
  } catch {}
}
const ATTACHMENTS_DIR =
  process.env.MAISTRO_DB_FILE !== "none"
    ? join(getStateDir(), "attachments")
    : join(tmpdir(), `maistro-attachments-${DEFAULT_PORT}`);
const ALLOWED_IMAGE_MIMES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

function resolveBin(name: string, extraFallbacks: string[] = []): string | null {
  const fromPath = Bun.which(name);
  if (fromPath) return fromPath;
  const candidates = [
    join("/opt/homebrew/bin", name),
    join("/usr/local/bin", name),
    join(homedir(), ".local", "bin", name),
    ...extraFallbacks,
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function getTerminalNotifier(): string | null {
  return resolveBin("terminal-notifier");
}

function getCmuxBin(): string | null {
  if (process.env.MAISTRO_DEV === "1") return null;
  return resolveBin("cmux", ["/Applications/cmux.app/Contents/Resources/bin/cmux"]);
}

// Only idle Claude Code sessions wake up from `cmux agent message` hook delivery.
// Idle Codex, Antigravity, and other TUI agents require `cmux paste --submit`.
function supportsCmuxHookWake(harness?: string | null): boolean {
  return (harness || "").trim().toLowerCase() === "claude";
}

interface CmuxDispatchResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function buildOneLineClaimPoke(jobId: string, screenId: string, kind: "execute" | "question" | "artifact"): string {
  const label = kind === "question" ? "question" : kind === "artifact" ? "artifact request" : "dispatch";
  return `mAIstro ${label} [${screenId}]: run \`maistro claim ${jobId}\` now and follow its output.`;
}

async function dispatchToCmux(
  cmuxBin: string,
  opts: {
    harness?: string | null;
    target: string;
    workspaceId?: string;
    surfaceId?: string;
    prompt: string;
    force?: boolean;
  },
): Promise<CmuxDispatchResult> {
  const cmuxEnv = { ...process.env, CMUX_QUIET: "1" };
  const args = supportsCmuxHookWake(opts.harness)
    ? [cmuxBin, "agent", "message", opts.target, "--from", "maistro", "--", opts.prompt]
    : [
        cmuxBin,
        "paste",
        ...(opts.workspaceId ? ["--workspace", opts.workspaceId] : []),
        ...(opts.surfaceId ? ["--surface", opts.surfaceId] : []),
        ...(opts.force ? ["--force"] : []),
        "--submit",
        "-",
      ];

  try {
    const useStdin = !supportsCmuxHookWake(opts.harness);
    const proc = Bun.spawn(args, {
      stdin: useStdin ? "pipe" : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: cmuxEnv,
    });
    if (useStdin && proc.stdin) {
      proc.stdin.write(new TextEncoder().encode(opts.prompt));
      proc.stdin.end();
    }
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
    }, 5000);
    timer.unref?.();
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return { exitCode, stdout, stderr };
  } catch (err) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

function describeCmuxFailure(rawErr: string): { summary: string; warning: string } {
  if (/holds text|typing|draft|dialog|permission|question/i.test(rawErr)) {
    const summary = "Target cmux prompt has unsent text or an open dialog";
    return {
      summary,
      warning: `${summary} — queued safely without overwriting your terminal draft.`,
    };
  }
  const summary = `cmux dispatch unavailable (${rawErr})`;
  return {
    summary,
    warning: `${summary} — queued & copied prompt instead.`,
  };
}

function standaloneAgent() {
  const claude = resolveBin("claude");
  if (claude) return { author: "claude", bin: claude };
  const codex = resolveBin("codex");
  return codex ? { author: "codex", bin: codex } : null;
}
// Drain concurrently with stdout so a noisy agent cannot block on a full pipe.
async function diagnosticTail(stream: ReadableStream<Uint8Array>) {
  const limit = 8192;
  const decoder = new TextDecoder();
  let tail = "";
  let truncated = false;
  for await (const bytes of stream) {
    tail += decoder.decode(bytes, { stream: true });
    if (tail.length > limit) {
      tail = tail.slice(-limit);
      truncated = true;
    }
  }
  return (truncated ? "… " : "") + tail + decoder.decode();
}

const liveReplies = new Map<string, ReplyUpdate>();

function broadcastReply(update: ReplyUpdate) {
  const payload = JSON.stringify(update);
  for (const ws of browserSockets) {
    try { ws.send(payload); } catch {}
  }
}

async function runStandaloneQuestion(
  { author, bin }: NonNullable<ReturnType<typeof standaloneAgent>>,
  screen: ScreenRecord,
  itemId: string,
  question: string,
  replyId: string,
  attachments?: AttachmentRef[],
) {
  const block = Array.isArray(screen.spec.blocks)
    ? (screen.spec.blocks as PaletteBlock[]).find((b) => b.id === itemId)
    : undefined;
  const cwd = screen.repoPath || screen.provenance?.cwd || homedir();
  const safeCwd = existsSync(cwd) ? cwd : homedir();

  const { userName } = loadConfig();
  const contextParts: string[] = [
    `You are answering a quick inline question from ${userName} inside mAIstro.`,
    `Workspace: #${screen.workspace}${screen.branch ? ` (branch: ${screen.branch})` : ""}`,
    `Screen: ${screen.title}`,
    `Item: ${block?.title || itemId}`,
  ];
  if (block?.summary || block?.description) {
    contextParts.push(`Summary: ${String(block.summary || block.description)}`);
  }
  if ((block?.kind === "card" || block?.kind === "task") && block.file) {
    contextParts.push(`Referenced file: ${block.file}`);
  }
  if ((block?.kind === "card" || block?.kind === "task") && block.details) {
    contextParts.push(`Details:\n${block.details}`);
  }
  const prior = (screen.itemThreads?.[itemId] ?? []).filter((m) => m.id !== replyId && m.text.trim());
  if (prior.length > 0) {
    contextParts.push(
      `Previous Q&A in this thread:\n${prior.map((m) => `${m.role === "user" ? userName : "Agent"}: ${m.text}`).join("\n")}`,
    );
  }
  if (attachments && attachments.length > 0) {
    contextParts.push(
      `Attached image(s) (inspect with your image/file reading tool):\n${attachments.map((a) => `- ${a.path}`).join("\n")}`,
    );
  }
  contextParts.push(
    `\n${userName}'s question:\n${question}\n\nInstructions: Be concise, direct, and grounded in the repo/files in your working directory (read-only). Answer in crisp Markdown.`,
  );
  const fullPrompt = contextParts.join("\n");

  const cmd = author === "claude"
    ? [bin, "-p", fullPrompt, "--permission-mode", "plan", "--output-format", "text"]
    : [bin, "exec", "--sandbox", "read-only", fullPrompt];

  try {
    const proc = Bun.spawn(cmd, {
      cwd: safeCwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        PATH: `${join(homedir(), ".local", "bin")}:${join(homedir(), ".bun", "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
      },
    });

    const diagnostics = diagnosticTail(proc.stderr).catch(() => "");
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let accumulated = "";
    let lastBroadcast = 0;
    let lastCheckpoint = Date.now();
    const createdAt = store.getScreen(screen.id)?.itemThreads?.[itemId]?.find(m => m.id === replyId)?.createdAt ?? Date.now();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      accumulated += chunk;
      const now = Date.now();
      if (now - lastBroadcast > 120) {
        lastBroadcast = now;
        const update: ReplyUpdate = {
          type: "reply", screenId: screen.id, itemId,
          message: { id: replyId, role: "agent", text: accumulated, streaming: true, author, createdAt },
        };
        liveReplies.set(replyId, update);
        broadcastReply(update);
        if (now - lastCheckpoint >= 1000) {
          store.upsertThreadReply(screen.id, itemId, replyId, accumulated, true, author);
          lastCheckpoint = now;
        }
      }
    }

    const exitCode = await proc.exited;
    accumulated += decoder.decode();
    const errText = await diagnostics;
    liveReplies.delete(replyId);
    const finalText = accumulated.trim() || (exitCode !== 0 ? `Error (exit ${exitCode}): ${errText.trim() || "failed to get answer"}` : "(No response)");
    store.upsertThreadReply(screen.id, itemId, replyId, finalText, false, author);
    store.addNotification({
      kind: "reply",
      screenId: screen.id,
      workspace: screen.workspace,
      title: screen.title,
      message: `${author} replied on "${block?.title || itemId}"`,
      author,
    });
    broadcastState();
  } catch (err) {
    liveReplies.delete(replyId);
    store.upsertThreadReply(
      screen.id,
      itemId,
      replyId,
      `Failed to run Q&A: ${err instanceof Error ? err.message : String(err)}`,
      false,
      "system",
    );
    broadcastState();
  }
}
const SOUND_ASK = "/System/Library/Sounds/Glass.aiff";
const SOUND_SHOW = "/System/Library/Sounds/Pop.aiff";
const UI_DIST_DIR = resolve(join(resources, "dist", process.env.MAISTRO_DEV === "1" ? "dev-ui" : "ui"));

const FALLBACK_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>mAIstro v${PALETTE_VERSION}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0f1117; color: #e6edf3; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    main { max-width: 480px; padding: 24px 28px; border: 1px solid #2b313c; border-radius: 12px; background: #161b22; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; color: #9aa4b2; line-height: 1.5; }
    code { background: #21262d; padding: 2px 6px; border-radius: 5px; color: #79c0ff; }
  </style>
</head>
<body>
  <main>
    <h1>mAIstro UI not built yet</h1>
    <p>Run <code>bun run build:ui</code> in the mAIstro repo to build the browser app, then reload this page.</p>
  </main>
</body>
</html>`;

// Never die from terminal hangup or transient uncaught errors
process.on("SIGHUP", () => {});
process.on("uncaughtException", (err) => {
  console.error("[maistro daemon] uncaughtException:", err);
});
process.on("unhandledRejection", (err) => {
  console.error("[maistro daemon] unhandledRejection:", err);
});

const store = new PaletteStore(DEFAULT_PORT);

function spawnQuiet(cmd: string[]) {
  try {
    const proc = Bun.spawn(cmd, { stdio: ["ignore", "ignore", "ignore"] });
    proc.unref();
  } catch (err) {
    console.error(`[maistro daemon] spawn failed (${cmd[0]}):`, err);
  }
}

let pendingBrowserChime: { screenId: string; workspace: string; mode: "ask" | "show"; at: number } | null = null;

function notifyMac(record: ScreenRecord, url: string, playFallbackAudio: boolean) {
  if (process.env.MAISTRO_NO_OPEN === "1") return;
  const title =
    record.mode === "ask"
      ? `⚡ mAIstro · ${record.workspace}`
      : `mAIstro · ${record.workspace}`;
  const heading = String(record.title || record.spec.title || "Palette updated");
  const body = String(
    record.spec.subtitle ||
      record.spec.banner ||
      (record.mode === "ask" ? "Click to review & respond in browser." : "Live agent board updated."),
  );

  // Fallback macOS sound only if no browser tab connects to play the in-browser Web Audio chime
  if (store.getSoundEnabled() && playFallbackAudio) {
    const soundFile = record.mode === "ask" ? SOUND_ASK : SOUND_SHOW;
    const vol = record.mode === "ask" ? "0.45" : "0.3";
    if (existsSync(soundFile)) {
      spawnQuiet(["/usr/bin/afplay", "-v", vol, soundFile]);
    }
  }

  // Native macOS Notification Center banner (clickable to open the exact screen URL)
  const notifierBin = getTerminalNotifier();
  if (notifierBin) {
    spawnQuiet([
      notifierBin,
      "-title",
      title,
      "-subtitle",
      heading,
      "-message",
      body,
      "-open",
      resolveNotificationOpenUrl(url),
      "-group",
      `maistro-${record.workspace}`,
    ]);
  } else if (existsSync("/usr/bin/osascript")) {
    const escApple = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    spawnQuiet([
      "/usr/bin/osascript",
      "-e",
      `display notification "${escApple(body)}" with title "${escApple(title)}" subtitle "${escApple(heading)}"`,
    ]);
  }
}

interface WsData {
  role: "browser" | "cli";
  workspace: string;
  screenId?: string;
}

const browserSockets = new Set<ServerWebSocket<WsData>>();
const cliWaiters = new Map<string, Set<ServerWebSocket<WsData>>>();
const WAITER_ACK_TIMEOUT_MS = Math.max(100, Number(process.env.MAISTRO_WAITER_ACK_MS) || 5_000);

interface PendingWaiterAck {
  timer: ReturnType<typeof setTimeout>;
  itemIds: string[];
  response: ScreenResponse;
}
const pendingWaiterAcks = new Map<string, PendingWaiterAck>();

function findMatchingLiveAgent(
  screen: Pick<ScreenRecord, "provenance">,
  agents: LiveAgentSession[],
): LiveAgentSession | undefined {
  const sessId = screen.provenance?.sessionId?.trim();
  const surfId = screen.provenance?.terminalSurfaceId?.trim() || screen.provenance?.cmuxSurfaceId?.trim();
  return agents.find(
    (a) => (sessId && a.sessionId === sessId) || (surfId && a.surfaceId === surfId),
  );
}

function cancelPendingWaiterAck(screenId: string, promoteToRunning = false): boolean {
  if (promoteToRunning) {
    store.ackActiveJobsForScreen(screenId, "running");
  }
  const pending = pendingWaiterAcks.get(screenId);
  if (!pending) return false;
  clearTimeout(pending.timer);
  pendingWaiterAcks.delete(screenId);
  if (!promoteToRunning || pending.itemIds.length === 0) return false;

  const latest = store.getScreen(screenId);
  if (!latest || isTerminalForWaiter(latest)) return false;
  const now = Date.now();
  const nextStates: Record<string, { state: "running"; dispatched: "waiter"; updatedAt: number }> = {};
  for (const id of pending.itemIds) {
    const cur = latest.itemStates?.[id];
    if (cur?.state === "queued" && cur.dispatched === "waiter") {
      nextStates[id] = { state: "running", dispatched: "waiter", updatedAt: now };
    }
  }
  if (Object.keys(nextStates).length === 0) return false;
  store.updateScreen(screenId, { itemStates: nextStates });
  return true;
}

function reconcileWaiterAcksWithLiveAgents(agents: LiveAgentSession[]): boolean {
  let promotedAny = false;
  for (const screenId of Array.from(pendingWaiterAcks.keys())) {
    const screen = store.getScreen(screenId);
    if (!screen || isTerminalForWaiter(screen)) {
      cancelPendingWaiterAck(screenId, false);
      continue;
    }
    const match = findMatchingLiveAgent(screen, agents);
    if (match?.lifecycle === "running") {
      if (cancelPendingWaiterAck(screenId, true)) {
        promotedAny = true;
      }
    }
  }

  // Also reconcile durable SQLite leased jobs that survived a daemon restart
  const leasedJobs = store.listDispatchJobs({ statuses: ["leased"], limit: 50 });
  for (const job of leasedJobs) {
    const screen = store.getScreen(job.screenId);
    if (!screen || isTerminalForWaiter(screen)) {
      store.cancelJobsForScreen(job.screenId);
      continue;
    }
    const match = findMatchingLiveAgent(screen, agents);
    if (match?.lifecycle === "running") {
      store.claimDispatchJob(job.id, { sessionId: match.sessionId });
      promotedAny = true;
    }
  }
  return promotedAny;
}

const resolvedTerminalOverrides = new Map<string, Partial<ScreenProvenance>>();

function normalizeFsPath(p?: string): string {
  const trimmed = p?.trim() ?? "";
  if (!trimmed) return "";
  const stripped = trimmed.replace(/\/+$/, "");
  return stripped || "/";
}

function getEffectiveProvenance(screen: ScreenRecord): ScreenProvenance | undefined {
  const override = resolvedTerminalOverrides.get(screen.id);
  if (!override) return screen.provenance;
  return {
    ...(screen.provenance ?? {}),
    ...override,
  };
}

function rememberResolvedTerminalTarget(
  screen: ScreenRecord,
  agent: LiveAgentSession,
  job?: DispatchJobRecord,
): void {
  const provider: TerminalProvider = agent.provider ?? "cmux";
  const patch: Partial<ScreenProvenance> = {
    terminal: provider,
    terminalSurfaceId: agent.surfaceId,
    terminalWorkspaceId: agent.workspaceId,
    terminalTabId: undefined,
    terminalWorkspaceName: agent.workspaceName || screen.provenance?.terminalWorkspaceName,
    ...(provider === "cmux"
      ? {
          cmuxSurfaceId: agent.surfaceId,
          cmuxWorkspaceId: agent.workspaceId,
          cmuxWorkspaceName: agent.workspaceName || screen.provenance?.cmuxWorkspaceName,
        }
      : {}),
  };
  resolvedTerminalOverrides.set(screen.id, patch);
  if (job) {
    job.targetSurfaceId = agent.surfaceId;
    job.targetWorkspaceId = agent.workspaceId;
  }
}

function findFallbackLiveAgent(
  screen: ScreenRecord,
  liveAgents: LiveAgentSession[],
  preferredHarness?: string,
): LiveAgentSession | null {
  const effectiveProvenance = getEffectiveProvenance(screen);
  const targetCwd = normalizeFsPath(screen.repoPath || effectiveProvenance?.cwd);
  if (!targetCwd) return null;

  const harness = (preferredHarness || effectiveProvenance?.harness || "").trim().toLowerCase();
  const matches = liveAgents.filter((agent) => {
    if (!agent.surfaceId) return false;
    if (normalizeFsPath(agent.cwd) !== targetCwd) return false;
    if (harness && (agent.agent || "").trim().toLowerCase() !== harness) return false;
    return true;
  });

  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    const preferredProvider = effectiveProvenance?.terminal;
    if (preferredProvider) {
      const providerMatches = matches.filter((a) => (a.provider ?? "cmux") === preferredProvider);
      if (providerMatches.length === 1) return providerMatches[0]!;
    }
  }
  return null;
}

function attachWaiterStatus(screen: ScreenRecord): ScreenRecord {
  // A reconnect or unrelated state snapshot may precede the next SQLite checkpoint.
  for (const reply of liveReplies.values()) screen = withReply(screen, reply);
  let provenance = getEffectiveProvenance(screen);
  if (provenance) {
    const cmuxWsId = provenance.cmuxWorkspaceId;
    const resolvedCmuxName = cmuxWsId
      ? cachedWorkspaceNamesByProvider.get("cmux")?.get(cmuxWsId)
      : undefined;
    const termProvider = provenance.terminal;
    const termKey = provenance.terminalSurfaceId || provenance.terminalWorkspaceId;
    const resolvedTermName =
      termProvider && termKey
        ? cachedWorkspaceNamesByProvider.get(termProvider)?.get(termKey)
        : undefined;
    if (resolvedCmuxName && !provenance.cmuxWorkspaceName) {
      provenance = { ...provenance, cmuxWorkspaceName: resolvedCmuxName };
    }
    if (resolvedTermName && !provenance.terminalWorkspaceName) {
      provenance = { ...provenance, terminalWorkspaceName: resolvedTermName };
    }
  }
  return {
    ...screen,
    ...(provenance ? { provenance } : {}),
    hasWaiter: (cliWaiters.get(screen.id)?.size ?? 0) > 0,
  };
}

function getActiveWaiterIds(): Set<string> {
  const active = new Set<string>();
  for (const [id, set] of cliWaiters.entries()) {
    if (set.size > 0) active.add(id);
  }
  return active;
}

function isTerminalForWaiter(screen: Pick<ScreenRecord, "status" | "archivedAt">): boolean {
  return Boolean(
    screen.archivedAt ||
      screen.status === "dismissed" ||
      screen.status === "superseded" ||
      screen.status === "done",
  );
}

function closeWaitersForScreen(screenId: string, reasonStatus: string): void {
  const waiters = cliWaiters.get(screenId);
  if (!waiters || waiters.size === 0) return;
  cliWaiters.delete(screenId);
  const out = JSON.stringify({ type: "closed", screenId, status: reasonStatus });
  for (const cliWs of waiters) {
    try {
      cliWs.send(out);
      cliWs.close();
    } catch {}
  }
}

function closeWaitersIfTerminal(screen: ScreenRecord | null | undefined): void {
  if (!screen || !isTerminalForWaiter(screen)) return;
  cancelPendingWaiterAck(screen.id, false);
  store.cancelJobsForScreen(screen.id);
  closeWaitersForScreen(screen.id, screen.archivedAt ? "archived" : screen.status);
}

async function wakeJobViaCmux(
  job: DispatchJobRecord,
  opts: { forcePaste?: boolean } = {},
): Promise<{ dispatched: TerminalProvider | "queued"; target?: string; warning?: string }> {
  const screen = store.getScreen(job.screenId);
  if (!screen || isTerminalForWaiter(screen)) {
    store.updateDispatchJob(job.id, { status: "cancelled", leaseExpiresAt: null });
    return { dispatched: "queued" };
  }

  const effectiveProvenance = getEffectiveProvenance(screen);
  const terminalTarget = resolveScreenTerminalTarget(effectiveProvenance);
  const hasOverride = resolvedTerminalOverrides.has(screen.id);

  const markNonCmuxDispatched = (
    dispatchedProvider: TerminalProvider,
    dispatchedSurfaceId: string,
  ): { dispatched: TerminalProvider; target: string } => {
    store.updateDispatchJob(job.id, {
      status: "poked",
      dispatchedVia: dispatchedProvider,
      leaseExpiresAt: null,
      incrementAttempts: true,
      lastError: null,
    });
    if (job.itemIds.length > 0 && job.kind === "execute") {
      const now = Date.now();
      const itemStates: Record<
        string,
        { state: "running"; dispatched: TerminalProvider; updatedAt: number }
      > = {};
      for (const itemId of job.itemIds) {
        itemStates[itemId] = { state: "running", dispatched: dispatchedProvider, updatedAt: now };
      }
      store.updateScreen(job.screenId, { itemStates });
    }
    return { dispatched: dispatchedProvider, target: dispatchedSurfaceId };
  };

  const tryNonCmuxFallback = (
    liveAgents: LiveAgentSession[],
  ): { dispatched: TerminalProvider; target: string } | null => {
    const fallback = findFallbackLiveAgent(
      screen,
      liveAgents,
      job.targetHarness || effectiveProvenance?.harness,
    );
    if (!fallback || !fallback.surfaceId || !fallback.provider || fallback.provider === "cmux") {
      return null;
    }
    if (!isTerminalProviderAvailable(fallback.provider)) {
      return null;
    }
    const wakePayload = buildOneLineClaimPoke(job.id, job.screenId, job.kind);
    const fallbackRes = dispatchTerminalPrompt({
      provider: fallback.provider,
      workspaceId: fallback.workspaceId,
      surfaceId: fallback.surfaceId,
      harness: job.targetHarness || effectiveProvenance?.harness || fallback.agent,
      prompt: wakePayload,
    });
    if (!fallbackRes.ok) {
      return null;
    }
    rememberResolvedTerminalTarget(screen, fallback, job);
    return markNonCmuxDispatched(fallback.provider, fallback.surfaceId);
  };

  // Unified non-cmux terminal adapter dispatch path (Ghostty, Rex — atomic 1-line `maistro claim <jobId>` wake poke)
  if (terminalTarget && terminalTarget.provider !== "cmux") {
    const provider = terminalTarget.provider;
    const providerLabel = getTerminalDisplayName(provider);
    const surfaceId = hasOverride
      ? terminalTarget.surfaceId || job.targetSurfaceId
      : job.targetSurfaceId || terminalTarget.surfaceId;
    const workspaceId = hasOverride
      ? terminalTarget.workspaceId || job.targetWorkspaceId
      : job.targetWorkspaceId || terminalTarget.workspaceId;
    if (!surfaceId || !isTerminalProviderAvailable(provider)) {
      const liveAgents = await pollCmuxLiveAgents();
      const fallbackDispatched = tryNonCmuxFallback(liveAgents);
      if (fallbackDispatched) return fallbackDispatched;
      store.updateDispatchJob(job.id, {
        status: "queued",
        dispatchedVia: "queued",
        leaseExpiresAt: null,
      });
      return { dispatched: "queued", ...(surfaceId ? { target: surfaceId } : {}) };
    }

    const liveAgents = await pollCmuxLiveAgents();
    const liveOnSurface = liveAgents.find((a) => a.provider === provider && a.surfaceId === surfaceId);
    const knownSurfaces = cachedKnownSurfaceIdsByProvider.get(provider);
    if (!liveOnSurface && knownSurfaces?.has(surfaceId)) {
      const shellSummary = `Agent is no longer running in that ${providerLabel} pane`;
      store.updateDispatchJob(job.id, {
        status: "queued",
        dispatchedVia: "queued",
        leaseExpiresAt: null,
        incrementAttempts: true,
        lastError: shellSummary,
      });
      if (job.itemIds.length > 0 && job.kind === "execute") {
        const now = Date.now();
        const itemStates: Record<string, { state: "queued"; dispatched: "queued"; updatedAt: number; summary: string }> = {};
        for (const itemId of job.itemIds) {
          itemStates[itemId] = { state: "queued", dispatched: "queued", updatedAt: now, summary: shellSummary };
        }
        store.updateScreen(job.screenId, { itemStates });
      }
      return {
        dispatched: "queued",
        target: surfaceId,
        warning: `${shellSummary} — queued & copied prompt instead of pasting into shell.`,
      };
    }

    if (!liveOnSurface && !knownSurfaces?.has(surfaceId)) {
      const fallbackDispatched = tryNonCmuxFallback(liveAgents);
      if (fallbackDispatched) return fallbackDispatched;
    }

    const wakePayload = buildOneLineClaimPoke(job.id, job.screenId, job.kind);
    const res = dispatchTerminalPrompt({
      provider,
      workspaceId,
      surfaceId,
      harness: job.targetHarness || effectiveProvenance?.harness,
      prompt: wakePayload,
    });
    if (res.ok) {
      return markNonCmuxDispatched(provider, surfaceId);
    }

    if (/not found/i.test(res.error || "")) {
      const fallbackDispatched = tryNonCmuxFallback(liveAgents);
      if (fallbackDispatched) return fallbackDispatched;
    }

    const summary = `${providerLabel} dispatch unavailable (${res.error || "failed"})`;
    const warning = `${summary} — queued & copied prompt instead.`;
    store.updateDispatchJob(job.id, {
      status: "queued",
      dispatchedVia: "queued",
      leaseExpiresAt: null,
      incrementAttempts: true,
      lastError: summary,
    });
    if (job.itemIds.length > 0 && job.kind === "execute") {
      const now = Date.now();
      const itemStates: Record<string, { state: "queued"; dispatched: "queued"; updatedAt: number; summary: string }> = {};
      for (const itemId of job.itemIds) {
        itemStates[itemId] = { state: "queued", dispatched: "queued", updatedAt: now, summary };
      }
      store.updateScreen(job.screenId, { itemStates });
    }
    return { dispatched: "queued", target: surfaceId, warning };
  }

  const cmuxSurfaceId = job.targetSurfaceId || effectiveProvenance?.cmuxSurfaceId?.trim();
  const cmuxWorkspaceId = job.targetWorkspaceId || effectiveProvenance?.cmuxWorkspaceId?.trim();
  const cmuxTarget = cmuxSurfaceId || cmuxWorkspaceId;
  const cmuxBin = getCmuxBin();
  if (!cmuxTarget || !cmuxBin) {
    const liveAgents = await pollCmuxLiveAgents();
    const fallbackDispatched = tryNonCmuxFallback(liveAgents);
    if (fallbackDispatched) return fallbackDispatched;
    store.updateDispatchJob(job.id, {
      status: "queued",
      dispatchedVia: "queued",
      leaseExpiresAt: null,
    });
    return { dispatched: "queued" };
  }

  let effectiveHarness = job.targetHarness || screen.provenance?.harness || "";
  if (!supportsCmuxHookWake(effectiveHarness) && cmuxSurfaceId) {
    const liveAgents = await pollCmuxLiveAgents();
    const liveOnSurface = liveAgents.find((a) => a.surfaceId === cmuxSurfaceId);
    if (liveOnSurface) {
      effectiveHarness = liveOnSurface.agent || effectiveHarness;
    } else if (cachedKnownSurfaceIdsByProvider.get("cmux")?.has(cmuxSurfaceId)) {
      const shellSummary = "Agent is no longer running in that cmux pane";
      store.updateDispatchJob(job.id, {
        status: "queued",
        dispatchedVia: "queued",
        leaseExpiresAt: null,
        incrementAttempts: true,
        lastError: shellSummary,
      });
      if (job.itemIds.length > 0 && job.kind === "execute") {
        const now = Date.now();
        const itemStates: Record<string, { state: "queued"; dispatched: "queued"; updatedAt: number; summary: string }> = {};
        for (const itemId of job.itemIds) {
          itemStates[itemId] = { state: "queued", dispatched: "queued", updatedAt: now, summary: shellSummary };
        }
        store.updateScreen(job.screenId, { itemStates });
      }
      return {
        dispatched: "queued",
        target: cmuxTarget,
        warning: `${shellSummary} — queued & copied prompt instead of pasting into shell.`,
      };
    }
  }

  // Claude's non-PTY hook inbox safely accepts the full structured prompt directly;
  // PTY-pasted harnesses (Codex, Antigravity) get a 1-line atomic `maistro claim <jobId>` wake poke
  // (zero multi-line bracketed-paste / shell-newline / quote hazards!).
  const wakePayload = supportsCmuxHookWake(effectiveHarness)
    ? `${job.prompt}\n\n(Job ID: ${job.id} — or run \`maistro claim ${job.id}\` to inspect)`
    : buildOneLineClaimPoke(job.id, job.screenId, job.kind);

  const res = await dispatchToCmux(cmuxBin, {
    harness: effectiveHarness,
    target: cmuxTarget,
    workspaceId: cmuxWorkspaceId,
    surfaceId: cmuxSurfaceId,
    prompt: wakePayload,
    force: Boolean(opts.forcePaste),
  });

  if (res.exitCode === 0) {
    store.updateDispatchJob(job.id, {
      status: supportsCmuxHookWake(effectiveHarness) ? "running" : "poked",
      dispatchedVia: "cmux",
      leaseExpiresAt: null,
      incrementAttempts: true,
      lastError: null,
    });
    if (job.itemIds.length > 0 && job.kind === "execute") {
      const now = Date.now();
      const itemStates: Record<string, { state: "running"; dispatched: "cmux"; updatedAt: number }> = {};
      for (const itemId of job.itemIds) {
        itemStates[itemId] = { state: "running", dispatched: "cmux", updatedAt: now };
      }
      store.updateScreen(job.screenId, { itemStates });
    }
    return { dispatched: "cmux", target: cmuxTarget };
  }

  const rawErr = res.stderr.trim() || `cmux dispatch exited with ${res.exitCode}`;
  const { summary, warning } = describeCmuxFailure(rawErr);
  store.updateDispatchJob(job.id, {
    status: "queued",
    dispatchedVia: "queued",
    leaseExpiresAt: null,
    incrementAttempts: true,
    lastError: summary,
  });
  if (job.itemIds.length > 0 && job.kind === "execute") {
    const now = Date.now();
    const itemStates: Record<string, { state: "queued"; dispatched: "queued"; updatedAt: number; summary: string }> = {};
    for (const itemId of job.itemIds) {
      itemStates[itemId] = { state: "queued", dispatched: "queued", updatedAt: now, summary };
    }
    store.updateScreen(job.screenId, { itemStates });
  }
  return { dispatched: "queued", target: cmuxTarget, warning };
}

let sweepingExpiredJobs = false;
async function sweepExpiredDispatchLeases(): Promise<void> {
  if (sweepingExpiredJobs) return;
  const expired = store.listExpiredLeasedJobs(Date.now());
  if (expired.length === 0) return;
  sweepingExpiredJobs = true;
  try {
    let changed = false;
    const liveAgents = await pollCmuxLiveAgents();
    for (const job of expired) {
      const screen = store.getScreen(job.screenId);
      if (!screen || isTerminalForWaiter(screen)) {
        store.updateDispatchJob(job.id, { status: "cancelled", leaseExpiresAt: null });
        changed = true;
        continue;
      }
      cancelPendingWaiterAck(job.screenId, false);
      const match = findMatchingLiveAgent(screen, liveAgents);
      if (match?.lifecycle === "running") {
        store.claimDispatchJob(job.id, { sessionId: match.sessionId });
        changed = true;
        continue;
      }
      await wakeJobViaCmux(job, { forcePaste: false });
      changed = true;
    }
    if (changed) broadcastState();
  } finally {
    sweepingExpiredJobs = false;
  }
}

function mergeProvenance(
  rawProv: ScreenProvenance | undefined,
  spec: PaletteSpec,
): ScreenProvenance | undefined {
  const merged: ScreenProvenance =
    rawProv && typeof rawProv === "object" && !Array.isArray(rawProv) ? { ...rawProv } : {};
  if (!merged.model && typeof spec.model === "string" && spec.model.trim()) {
    merged.model = spec.model.trim();
  }
  if (!merged.effort && typeof spec.effort === "string" && spec.effort.trim()) {
    merged.effort = spec.effort.trim();
  }
  if (!merged.harness && typeof spec.harness === "string" && spec.harness.trim()) {
    merged.harness = spec.harness.trim();
  }
  const hasAny = Object.values(merged).some((v) => typeof v === "string" && v.trim().length > 0);
  return hasAny ? merged : undefined;
}

function formatExecutePrompt(screen: ScreenRecord, response: ScreenResponse): string {
  const blockTitles = new Map<string, string>();
  const blocksById = new Map<string, PaletteBlock>();
  if (Array.isArray(screen.spec.blocks)) {
    for (const block of screen.spec.blocks as PaletteBlock[]) {
      if (block && typeof block === "object" && typeof block.id === "string" && block.id) {
        blockTitles.set(block.id, block.title?.trim() || block.id);
        blocksById.set(block.id, block);
      }
    }
  }

  const lines: string[] = [
    `mAIstro action (${response.action ?? "execute_selected"}) on "${screen.title}" [${screen.id}]:`,
  ];

  if (response.research) {
    lines.push(`Research depth: ${response.research.depth}`);
    if (response.research.skills.length > 0) {
      lines.push(`Suggested skills to use: ${response.research.skills.map((s) => `/${s}`).join(", ")}`);
    }
    if (response.research.prompt.trim()) {
      lines.push(`Research prompt: ${response.research.prompt.trim()}`);
    }
  }

  if (response.review) {
    lines.push(`Cross-model review: ${response.review.reviewer} (lens: ${response.review.lens})`);
    if (response.review.skills.length > 0) {
      lines.push(`Skills to use: ${response.review.skills.map((s) => `/${s}`).join(", ")}`);
    }
    if (response.review.prompt.trim()) {
      lines.push(`Review prompt: ${response.review.prompt.trim()}`);
    }
  }

  const selected = response.selectedItems ?? [];
  if (selected.length > 0) {
    lines.push("Selected items:");
    for (const itemId of selected) {
      const title = blockTitles.get(itemId);
      const label = title && title !== itemId ? `${title} (${itemId})` : itemId;
      const comment = response.comments?.[itemId]?.trim();
      lines.push(comment ? `- ${label}: ${comment}` : `- ${label}`);

      const block = blocksById.get(itemId);
      if (block?.kind === "choice" && response.decisions?.[itemId]) {
        const picked = response.decisions[itemId];
        const vals = Array.isArray(picked) ? picked : [picked];
        const optLabels = vals.map(
          (v) => block.options.find((o) => o.value === v)?.label || String(v),
        );
        lines.push(`  Chosen: ${optLabels.join(", ")}`);
      }
      if (block?.kind === "checklist" && Array.isArray(response.checklists?.[itemId])) {
        const checkedIds = response.checklists[itemId]!;
        if (checkedIds.length > 0) {
          lines.push("  Checked tasks to execute:");
          for (const cid of checkedIds) {
            const cItem = block.items.find((it) => it.id === cid);
            lines.push(`    - ${cItem ? cItem.label : cid}`);
          }
        }
      }
      const itemImgs = response.attachments?.[itemId] ?? screen.itemAttachments?.[itemId] ?? [];
      if (itemImgs.length > 0) {
        lines.push(`  Attached image(s): ${itemImgs.map((a) => a.path).join(", ")}`);
      }
    }
  }

  const extraComments = Object.entries(response.comments ?? {}).filter(
    ([key, val]) => Boolean(val?.trim()) && !selected.includes(key),
  );
  if (extraComments.length > 0) {
    lines.push("Comments:");
    for (const [key, val] of extraComments) {
      const title = blockTitles.get(key);
      const label = title && title !== key ? `${title} (${key})` : key;
      lines.push(`- ${label}: ${val.trim()}`);
    }
  }

  if (response.note?.trim()) {
    lines.push(`Note: ${response.note.trim()}`);
  }

  const threadEntries = Object.entries(screen.itemThreads ?? {}).filter(
    ([itemId, msgs]) =>
      Array.isArray(msgs) &&
      msgs.length > 0 &&
      (selected.length === 0 || selected.includes(itemId)),
  );
  if (threadEntries.length > 0) {
    lines.push("Prior Q&A context:");
    for (const [itemId, msgs] of threadEntries) {
      const title = blockTitles.get(itemId);
      const label = title && title !== itemId ? `${title} (${itemId})` : itemId;
      const tail = msgs.slice(-4);
      for (const m of tail) {
        if (!m.text?.trim()) continue;
        const who = m.role === "user" ? "User" : m.author || "Agent";
        lines.push(`- [${label}] ${who}: ${m.text.trim().slice(0, 400)}`);
      }
    }
  }

  if (screen.artifacts && screen.artifacts.length > 0) {
    lines.push(
      `Linked artifacts:\n${screen.artifacts.map((a) => `- ${a.title ? `${a.title}: ` : ""}${a.path}`).join("\n")}`,
    );
  }

  if (screen.prs && screen.prs.length > 0) {
    const relevantPrs =
      selected.length > 0
        ? screen.prs.filter((p) => !p.blockId || selected.includes(p.blockId))
        : screen.prs;
    if (relevantPrs.length > 0) {
      lines.push(
        `Linked PRs:\n${relevantPrs
          .map((p) => {
            const label = p.number ? `#${p.number}${p.title ? ` ${p.title}` : ""}` : p.title || p.url;
            const status = p.status ? ` (${p.status})` : "";
            const scope = p.blockId ? ` [${blockTitles.get(p.blockId) || p.blockId}]` : "";
            return `- ${label}${status}${scope}: ${p.url}`;
          })
          .join("\n")}`,
      );
    }
  }

  const cfg = loadConfig();
  if (screen.linearIssues && screen.linearIssues.length > 0) {
    const relevantLinear =
      selected.length > 0
        ? screen.linearIssues.filter((l) => !l.blockId || selected.includes(l.blockId))
        : screen.linearIssues;
    if (relevantLinear.length > 0) {
      lines.push(
        `Linked Linear issues:\n${relevantLinear
          .map((l) => {
            const title = l.title ? ` — ${l.title}` : "";
            const state = l.state ? ` (${l.state})` : "";
            const parent = l.parentIdentifier ? ` [parent: ${l.parentIdentifier}]` : "";
            const scope = l.blockId ? ` [block: ${blockTitles.get(l.blockId) || l.blockId}]` : "";
            const resolvedUrl =
              l.url ||
              (cfg.linearWorkspace && l.identifier
                ? `https://linear.app/${cfg.linearWorkspace}/issue/${l.identifier}`
                : undefined);
            const url = resolvedUrl ? ` ${resolvedUrl}` : "";
            return `- ${l.identifier}${title}${state}${parent}${scope}${url}`;
          })
          .join("\n")}`,
      );
    }
  }

  const noteImgs = response.attachments?.["_note"] ?? screen.itemAttachments?.["_note"] ?? [];
  if (noteImgs.length > 0) {
    lines.push(`Attached note image(s): ${noteImgs.map((a) => a.path).join(", ")}`);
  }

  const itemArgs = selected.length > 0 ? ` ${selected.join(" ")}` : "";
  const useReviewStage = cfg.features.reviewStage;
  lines.push("");
  lines.push("When finished, update the stage in mAIstro (attach deliverables via --artifact <absPath>, PRs via --pr <prUrl>, or Linear issues via `maistro linear add <screenId> <urlOrKey> [--block <itemId>]`):");
  if (useReviewStage) {
    lines.push(`- Ready for review (default for code/plan changes): maistro review ${screen.id}${itemArgs} --note "<brief summary>" [--artifact <absPath>] [--pr <prUrl>] [--linear <urlOrKey>]`);
    lines.push(`- Fully done (no review needed): maistro done ${screen.id}${itemArgs} --note "<brief summary>" [--artifact <absPath>] [--pr <prUrl>] [--linear <urlOrKey>]`);
  } else {
    lines.push(`- Mark done: maistro done ${screen.id}${itemArgs} --note "<brief summary>" [--artifact <absPath>] [--pr <prUrl>] [--linear <urlOrKey>]`);
  }
  lines.push(`- Attach Linear issue/sub-issue anytime: maistro linear add ${screen.id} <urlOrKey> [--block <itemId>]`);
  if (selected.length > 0) {
    lines.push(`- Failed/blocked: maistro item-state ${screen.id} ${selected[0]} failed --note "<reason>"`);
  }

  return lines.join("\n");
}

function normalizeSubscription(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "*") return "*";
  return slugifyWorkspace(trimmed);
}

const UI_INDEX_PATH = join(UI_DIST_DIR, "index.html");

function computeUiBuildHash(): string {
  try {
    if (!existsSync(UI_INDEX_PATH)) return "unbuilt";
    const content = readFileSync(UI_INDEX_PATH, "utf8");
    return Bun.hash(content).toString(36);
  } catch {
    return "unbuilt";
  }
}

let currentUiBuildHash = computeUiBuildHash();
let cachedLiveAgents: LiveAgentSession[] = [];
let cachedWorkspaceNamesByProvider = new Map<TerminalProvider, Map<string, string>>();
let cachedKnownSurfaceIdsByProvider = new Map<TerminalProvider, Set<string>>();
let lastLiveAgentsSig = "";
const synthesizedAgentFirstSeen = new Map<string, number>();

let currentPoll: Promise<LiveAgentSession[]> | undefined;

function pollCmuxLiveAgents() {
  return currentPoll ??= readCmuxLiveAgents().finally(() => { currentPoll = undefined; });
}

async function readCmuxLiveAgents(): Promise<LiveAgentSession[]> {
  try {
    const res = await pollAllLiveAgents(synthesizedAgentFirstSeen);
    cachedWorkspaceNamesByProvider = res.workspaceNamesByProvider;
    cachedKnownSurfaceIdsByProvider = res.knownSurfaceIdsByProvider;
    cachedLiveAgents = res.agents;
    return res.agents;
  } catch {
    return cachedLiveAgents;
  }
}

function liveAgentsSignature(agents: LiveAgentSession[]): string {
  return JSON.stringify(
    agents.map((a) => [a.provider ?? "cmux", a.sessionId, a.workspaceId, a.workspaceName, a.selected, a.lifecycle]),
  );
}

async function refreshLiveAgentsAndBroadcast() {
  await pollCmuxLiveAgents();
  const promoted = reconcileWaiterAcksWithLiveAgents(cachedLiveAgents);
  const sig = liveAgentsSignature(cachedLiveAgents);
  if (sig !== lastLiveAgentsSig || promoted) {
    lastLiveAgentsSig = sig;
    broadcastState();
  }
}

let cmuxEventsProc: ReturnType<typeof Bun.spawn> | null = null;

function startCmuxEventStream(): void {
  const cmuxBin = getCmuxBin();
  if (!cmuxBin || cmuxEventsProc) return;
  try {
    const proc = Bun.spawn([cmuxBin, "events", "--reconnect", "--no-ack", "--no-heartbeat"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, CMUX_QUIET: "1" },
    });
    cmuxEventsProc = proc;
    proc.unref?.();
    let debounce: ReturnType<typeof setTimeout> | null = null;
    void (async () => {
      try {
        if (!proc.stdout || typeof proc.stdout === "number") return;
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          if (!chunk.trim()) continue;
          if (browserSockets.size === 0 && pendingWaiterAcks.size === 0) continue;
          if (debounce) clearTimeout(debounce);
          debounce = setTimeout(() => {
            debounce = null;
            void refreshLiveAgentsAndBroadcast();
          }, 180);
        }
      } catch {}
      cmuxEventsProc = null;
    })();
  } catch {
    cmuxEventsProc = null;
  }
}

// Always sweep durable SQLite leased jobs on boot & periodically so restarts never drop dispatches
void sweepExpiredDispatchLeases();
const leaseSweepTimer = setInterval(() => {
  void sweepExpiredDispatchLeases();
}, Math.min(2_000, Math.max(120, Math.floor(WAITER_ACK_TIMEOUT_MS / 2))));
leaseSweepTimer.unref?.();

if (process.env.MAISTRO_DISABLE_POLL !== "1") {
  void refreshLiveAgentsAndBroadcast();
  startCmuxEventStream();

  // React immediately when cmux agent hook session files update
  const cmuxTermDir = join(homedir(), ".cmuxterm");
  let cmuxWatchDebounce: ReturnType<typeof setTimeout> | null = null;
  try {
    if (existsSync(cmuxTermDir)) {
      const cmuxWatcher = watch(cmuxTermDir, (_event, filename) => {
        if (browserSockets.size === 0 && pendingWaiterAcks.size === 0) return;
        if (typeof filename === "string" && !filename.endsWith("-hook-sessions.json")) return;
        if (cmuxWatchDebounce) clearTimeout(cmuxWatchDebounce);
        cmuxWatchDebounce = setTimeout(() => {
          cmuxWatchDebounce = null;
          refreshLiveAgentsAndBroadcast();
        }, 250);
      });
      cmuxWatcher.unref?.();
    }
  } catch {}

  // Low-frequency fallback poll (15s when event stream is live, 3s if unavailable)
  const cmuxTimer = setInterval(() => {
    if (browserSockets.size === 0) return;
    refreshLiveAgentsAndBroadcast();
  }, cmuxEventsProc ? 15_000 : 3_000);
  cmuxTimer.unref?.();

  // Merge-means-done GitHub PR poller (2m when UI open, 10m idle)
  let lastPrPollAt = 0;
  const runPrSync = async () => {
    const now = Date.now();
    const minInterval = browserSockets.size > 0 ? 120_000 : 600_000;
    if (now - lastPrPollAt < minInterval) return;
    lastPrPollAt = now;
    try {
      const res = await refreshOpenPrs(store);
      if (res.updatedScreens.length > 0) {
        broadcastState();
      }
    } catch {}
  };
  setTimeout(() => {
    void runPrSync();
  }, 8_000).unref?.();
  const prTimer = setInterval(() => {
    void runPrSync();
  }, 120_000);
  prTimer.unref?.();
}

function broadcastReload(hash: string) {
  if (browserSockets.size === 0) return;
  const payload = JSON.stringify({ type: "reload", uiBuildHash: hash });
  for (const ws of browserSockets) {
    try {
      ws.send(payload);
    } catch {}
  }
}

// Watch dist/ui for rebuilds so open browser tabs hot-reload automatically
let reloadDebounce: ReturnType<typeof setTimeout> | null = null;
try {
  if (existsSync(UI_DIST_DIR)) {
    const watcher = watch(UI_DIST_DIR, () => {
      if (reloadDebounce) clearTimeout(reloadDebounce);
      reloadDebounce = setTimeout(() => {
        const nextHash = computeUiBuildHash();
        if (nextHash !== "unbuilt" && nextHash !== currentUiBuildHash) {
          currentUiBuildHash = nextHash;
          broadcastReload(nextHash);
        }
      }, 120);
    });
    watcher.unref?.();
  }
} catch {}

function buildStatePayload(
  focusId?: string,
  focusWorkspace?: string,
  chimeMode?: "ask" | "show",
): StateBroadcast {
  const cfg = loadConfig();
  const payload: StateBroadcast = {
    type: "state",
    version: PALETTE_VERSION,
    userName: cfg.userName,
    config: cfg,
    uiBuildHash: currentUiBuildHash,
    screens: store.listInboxScreens().map(attachWaiterStatus),
    workspaces: store.listWorkspaces(false),
    liveAgents: cachedLiveAgents,
    notifications: store.listNotifications(40),
    soundEnabled: store.getSoundEnabled(),
  };
  if (focusId) payload.focusId = focusId;
  if (focusWorkspace) payload.focusWorkspace = focusWorkspace;
  if (chimeMode) payload.chimeMode = chimeMode;
  return payload;
}

function broadcastState(focusId?: string, focusWorkspace?: string, chimeMode?: "ask" | "show") {
  if (browserSockets.size === 0) return;
  const snapshot = buildStatePayload();
  let basePayload: string | undefined;
  let focusedPayload: string | undefined;
  for (const ws of browserSockets) {
    const matches = Boolean(
      focusId && focusWorkspace && (ws.data.workspace === "*" || ws.data.workspace === focusWorkspace),
    );
    try {
      if (matches) {
        focusedPayload ??= JSON.stringify({ ...snapshot, focusId, focusWorkspace, chimeMode });
        ws.send(focusedPayload);
      } else {
        basePayload ??= JSON.stringify(snapshot);
        ws.send(basePayload);
      }
    } catch {}
  }
}

function serveStaticAsset(pathname: string): Response | null {
  if (pathname === "/index.html") return serveSpaIndex();
  if (pathname === "/" || pathname.startsWith("/api/") || pathname === "/ws") return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, "");
  if (!rel) return null;

  const candidate = resolve(UI_DIST_DIR, rel);
  if (candidate !== UI_DIST_DIR && !candidate.startsWith(UI_DIST_DIR + sep)) {
    return null;
  }

  try {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      const isHashedImmutable = /^(app|chunk|asset)\.[a-z0-9]{6,}\./i.test(basename(candidate));
      return new Response(Bun.file(candidate), {
        headers: {
          "Cache-Control": isHashedImmutable
            ? "public, max-age=31536000, immutable"
            : "no-store",
        },
      });
    }
  } catch {}

  return null;
}

function serveSpaIndex(): Response {
  const indexPath = join(UI_DIST_DIR, "index.html");
  return new Response(existsSync(indexPath) ? Bun.file(indexPath) : FALLBACK_HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "frame-ancestors 'none'",
    },
  });
}

function parseBoolParam(raw: string | null): boolean {
  return raw === "1" || raw === "true";
}

function parseLimitParam(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

const SKILLS_CACHE_TTL_MS = 20_000;
let cachedSkillsIndex: { key: string; expiresAt: number; items: Array<{ name: string; description: string; source: string }> } | null = null;

const SOCKET_PATH = getSocketPath();
let server: ReturnType<typeof Bun.serve<WsData>>;
let unixServer: ReturnType<typeof Bun.serve<WsData>> | null = null;

function cleanupUnixSocket(): void {
  if (!SOCKET_PATH) return;
  try {
    if (existsSync(SOCKET_PATH)) unlinkSync(SOCKET_PATH);
  } catch {}
}

let updatingUntil = 0;

async function handleFetch(
  req: Request,
  srv: ReturnType<typeof Bun.serve<WsData>>,
  isUnixSocket: boolean,
): Promise<Response | undefined> {
      // Browser actions and WebSocket upgrades over TCP must come from this exact UI.
      // Unix Domain Socket clients are kernel-restricted to the local user via 0600 permissions.
      const url = new URL(req.url);
      const { pathname } = url;
      const protectedRoute = pathname === "/ws" || pathname.startsWith("/api/");
      const host = req.headers.get("host");
      const origin = req.headers.get("origin");
      const site = req.headers.get("sec-fetch-site");
      if (
        !isUnixSocket &&
        ((host !== `127.0.0.1:${srv.port}` && host !== `localhost:${srv.port}`) ||
          (origin !== null && origin !== `http://${host}`) ||
          (protectedRoute && site !== null && site !== "same-origin" && site !== "none"))
      ) {
        return new Response("Forbidden", { status: 403 });
      }

      // Reserve a bounded handoff window before launchd unloads this binary.
      if (isUnixSocket && req.method === "POST" && pathname === "/api/prepare-update") {
        const counts = store.getCounts();
        if (counts.activeJobCount || counts.queuedJobCount) return new Response("Jobs pending", { status: 409 });
        updatingUntil = Date.now() + 15000;
        return Response.json({ pid: process.pid });
      }
      if (Date.now() < updatingUntil && req.method !== "GET") {
        return new Response("Updating, retry shortly", { status: 503 });
      }
      if (pathname === "/ws") {
        const role = url.searchParams.get("role") === "cli" ? "cli" : "browser";
        const workspace = normalizeSubscription(url.searchParams.get("workspace"));
        const screenId = url.searchParams.get("screenId") || undefined;
        if (srv.upgrade(req, { data: { role, workspace, screenId } })) return undefined;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }

      if (req.method === "GET" && pathname === "/api/status") {
        const counts = store.getCounts();
        const activePort = server?.port ?? DEFAULT_PORT;
        return Response.json({
          ok: true,
          version: PALETTE_VERSION,
          buildId,
          userName: loadConfig().userName,
          pid: process.pid,
          uptimeMs: Date.now() - STARTED_AT,
          port: activePort,
          url: `http://127.0.0.1:${activePort}`,
          ...(SOCKET_PATH ? { socketPath: SOCKET_PATH } : {}),
          browserClients: browserSockets.size,
          ...counts,
          persisted: store.persisted,
          sqlite: store.sqliteDiagnostics(),
        });
      }

      if (req.method === "GET" && pathname === "/api/config") {
        const config = loadConfig();
        const file = inspectConfigFile();
        return Response.json({
          ok: true,
          config,
          configPath: getConfigPath(),
          file,
          envOverrides: {
            ...(process.env.MAISTRO_PORT ? { port: Number(process.env.MAISTRO_PORT) } : {}),
            ...(isTelemetryDisabledByEnv() ? { telemetryDisabled: true } : {}),
          },
          terminals: {
            ghostty: isTerminalProviderAvailable("ghostty"),
            rex: isTerminalProviderAvailable("rex"),
            cmux: isTerminalProviderAvailable("cmux"),
          },
        });
      }

      if (req.method === "PATCH" && pathname === "/api/config") {
        let body: Record<string, unknown>;
        try {
          body = (await req.json()) as Record<string, unknown>;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const patch: MaistroConfig = {};
        if (typeof body.userName === "string") {
          patch.userName = body.userName.trim();
        }
        if (Array.isArray(body.extraSkillDirs)) {
          patch.extraSkillDirs = body.extraSkillDirs
            .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
            .map((d) => d.trim());
        }
        if (typeof body.port === "number" && Number.isInteger(body.port) && body.port > 0 && body.port <= 65535) {
          patch.port = Math.trunc(body.port);
        }
        if (typeof body.standaloneQA === "boolean") {
          patch.standaloneQA = body.standaloneQA;
        }
        if (typeof body.telemetry === "boolean") {
          patch.telemetry = body.telemetry;
        }
        if (body.openBehavior === "ask" || body.openBehavior === "always" || body.openBehavior === "manual") {
          patch.openBehavior = body.openBehavior;
        }
        if (typeof body.linearWorkspace === "string") {
          patch.linearWorkspace = body.linearWorkspace;
        } else if (body.linearWorkspace === null) {
          patch.linearWorkspace = "";
        }
        if (body.features && typeof body.features === "object" && !Array.isArray(body.features)) {
          const rf = body.features as Record<string, unknown>;
          const feat: MaistroConfig["features"] = {};
          for (const key of [
            "reviewStage",
            "aiReviewDrawer",
            "researchDrawer",
            "createSkillDrawer",
            "sweepDone",
            "liveAgents",
            "linear",
          ] as const) {
            if (typeof rf[key] === "boolean") feat[key] = rf[key];
          }
          patch.features = feat;
        }
        if (body.views && typeof body.views === "object" && !Array.isArray(body.views)) {
          const rv = body.views as Record<string, unknown>;
          const views: MaistroConfig["views"] = {};
          if (Array.isArray(rv.hidden)) {
            views.hidden = rv.hidden
              .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
              .map((v) => v.trim());
          }
          if (typeof rv.hideEmptySecondary === "boolean") {
            views.hideEmptySecondary = rv.hideEmptySecondary;
          }
          if (
            rv.defaultSort === "pending" ||
            rv.defaultSort === "priority" ||
            rv.defaultSort === "newest" ||
            rv.defaultSort === "oldest"
          ) {
            views.defaultSort = rv.defaultSort;
          }
          patch.views = views;
        }
        const prevTelemetry = loadConfig().telemetry;
        const updated = saveConfig(patch);
        if (patch.extraSkillDirs) {
          cachedSkillsIndex = null;
        }
        if (!prevTelemetry && updated.telemetry) {
          void sendTelemetryStartupPing();
        }
        broadcastState();
        return Response.json({
          ok: true,
          config: updated,
          configPath: getConfigPath(),
          requiresRestart: typeof patch.port === "number" && patch.port !== (server?.port ?? DEFAULT_PORT),
        });
      }

      if (req.method === "POST" && pathname === "/api/reload") {
        currentUiBuildHash = computeUiBuildHash();
        broadcastReload(currentUiBuildHash);
        return Response.json({ ok: true, uiBuildHash: currentUiBuildHash, notified: browserSockets.size });
      }

      if (req.method === "POST" && (pathname === "/api/stop" || pathname === "/api/shutdown")) {
        setTimeout(() => {
          try {
            cmuxEventsProc?.kill();
          } catch {}
          try {
            unixServer?.stop(true);
          } catch {}
          cleanupUnixSocket();
          try {
            server?.stop(true);
          } catch {}
          try {
            store.close();
          } catch {}
          process.exit(0);
        }, 50);
        return Response.json({ ok: true, stopping: true });
      }

      if (req.method === "GET" && pathname === "/api/jobs") {
        const screenId = url.searchParams.get("screenId") || undefined;
        const workspace = url.searchParams.get("workspace") || undefined;
        const surfaceId = url.searchParams.get("surfaceId") || undefined;
        const sessionId = url.searchParams.get("sessionId") || undefined;
        const statusParam = url.searchParams.get("status");
        const statuses = statusParam
          ? (statusParam.split(",").map((s) => s.trim()).filter(Boolean) as DispatchJobRecord["status"][])
          : undefined;
        const limit = parseLimitParam(url.searchParams.get("limit"));
        return Response.json({
          ok: true,
          jobs: store.listDispatchJobs({ screenId, workspace, statuses, surfaceId, sessionId, limit }),
        });
      }

      if (req.method === "POST" && pathname === "/api/jobs/claim-next") {
        let body: {
          screenId?: string;
          workspace?: string;
          surfaceId?: string;
          sessionId?: string;
          pid?: number;
        } = {};
        try {
          const text = await req.text();
          if (text.trim()) body = JSON.parse(text) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const job = store.claimNextDispatchJob({
          screenId: body.screenId?.trim() || undefined,
          workspace: body.workspace?.trim() || undefined,
          surfaceId: body.surfaceId?.trim() || undefined,
          sessionId: body.sessionId?.trim() || undefined,
          pid: typeof body.pid === "number" ? body.pid : undefined,
        });
        if (!job) {
          return Response.json({ ok: true, job: null });
        }
        cancelPendingWaiterAck(job.screenId, false);
        broadcastState();
        return Response.json({ ok: true, job });
      }

      const jobClaimMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/(claim|ack|complete)$/);
      if (req.method === "POST" && jobClaimMatch) {
        const jobId = decodeURIComponent(jobClaimMatch[1]!);
        const action = jobClaimMatch[2]!;
        let body: { pid?: number; sessionId?: string } = {};
        try {
          const text = await req.text();
          if (text.trim()) body = JSON.parse(text) as typeof body;
        } catch {}

        if (action === "complete") {
          const updated = store.updateDispatchJob(jobId, {
            status: "completed",
            leaseExpiresAt: null,
            completed: true,
          });
          if (!updated) return Response.json({ ok: false, error: "Job not found" }, { status: 404 });
          broadcastState();
          return Response.json({ ok: true, job: updated });
        }

        const claimed = store.claimDispatchJob(jobId, {
          pid: typeof body.pid === "number" ? body.pid : undefined,
          sessionId: body.sessionId?.trim() || undefined,
        });
        if (!claimed) {
          return Response.json({ ok: false, error: "Job not found" }, { status: 404 });
        }
        cancelPendingWaiterAck(claimed.screenId, false);
        broadcastState();
        return Response.json({ ok: true, job: claimed });
      }

      const jobGetMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
      if (req.method === "GET" && jobGetMatch) {
        const jobId = decodeURIComponent(jobGetMatch[1]!);
        const job = store.getDispatchJob(jobId);
        if (!job) return Response.json({ ok: false, error: "Job not found" }, { status: 404 });
        return Response.json({ ok: true, job });
      }

      if (req.method === "GET" && pathname === "/api/skills/suggest") {
        const q = (url.searchParams.get("q") || "").toLowerCase();
        const mode = (url.searchParams.get("mode") || "research").toLowerCase();
        const repoPath = url.searchParams.get("repoPath")?.trim();
        const home = homedir();

        interface SkillMeta {
          name: string;
          description: string;
          source: string;
        }

        const cfg = loadConfig();
        const cacheKey = `${repoPath || ""}|${cfg.extraSkillDirs.join(",")}`;
        let allSkills: SkillMeta[];

        if (cachedSkillsIndex && cachedSkillsIndex.key === cacheKey && cachedSkillsIndex.expiresAt > Date.now()) {
          allSkills = cachedSkillsIndex.items;
        } else {
          const scanDirs: Array<{ dir: string; source: string }> = [
            { dir: join(home, ".agents", "skills"), source: "agents" },
            { dir: join(home, ".claude", "skills"), source: "claude" },
            { dir: join(home, ".codex", "skills"), source: "codex" },
            { dir: join(home, ".gemini", "skills"), source: "gemini" },
          ];
          if (repoPath) {
            scanDirs.unshift({ dir: join(repoPath, ".agents", "skills"), source: "project" });
          }
          for (const extra of cfg.extraSkillDirs) {
            const resolvedExtra = resolve(extra.replace(/^~(?=$|\/)/, home));
            if (!existsSync(resolvedExtra)) continue;
            if (resolvedExtra.endsWith("/plugins")) {
              try {
                for (const entry of readdirSync(resolvedExtra, { withFileTypes: true })) {
                  if (!entry.isDirectory()) continue;
                  const skillsDir = join(resolvedExtra, entry.name, "skills");
                  if (existsSync(skillsDir)) {
                    scanDirs.push({ dir: skillsDir, source: entry.name });
                  }
                }
              } catch {}
            } else {
              scanDirs.push({ dir: resolvedExtra, source: basename(resolvedExtra) || "extra" });
            }
          }

          const skillsMap = new Map<string, SkillMeta>();
          for (const { dir, source } of scanDirs) {
            if (!existsSync(dir)) continue;
            try {
              for (const entry of readdirSync(dir, { withFileTypes: true })) {
                if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
                const skillFile = join(dir, entry.name, "SKILL.md");
                if (!existsSync(skillFile)) continue;
                const raw = readFileSync(skillFile, "utf8").slice(0, 1200);
                const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---/);
                let name = entry.name;
                let description = "";
                if (fmMatch?.[1]) {
                  const nMatch = fmMatch[1].match(/^name:\s*(.+)$/m);
                  if (nMatch?.[1]) name = nMatch[1].trim().replace(/^["']|["']$/g, "");
                  const dMatch = fmMatch[1].match(/^description:\s*(.+)$/m);
                  if (dMatch?.[1]) description = dMatch[1].trim().replace(/^["']|["']$/g, "");
                }
                if (!skillsMap.has(name)) {
                  skillsMap.set(name, { name, description, source });
                }
              }
            } catch {}
          }
          allSkills = Array.from(skillsMap.values());
          cachedSkillsIndex = {
            key: cacheKey,
            expiresAt: Date.now() + SKILLS_CACHE_TTL_MS,
            items: allSkills,
          };
        }
        const skillsMap = new Map<string, SkillMeta>(allSkills.map((s) => [s.name, s]));

        const stopWords = new Set([
          "the", "and", "for", "with", "that", "this", "from", "into", "your", "have",
          "will", "can", "are", "was", "not", "all", "any", "item", "using", "about",
        ]);
        const tokens = q
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 3 && !stopWords.has(t));

        const researchBoost = new Set([
          "ce-explain", "ce-pov", "ce-brainstorm", "ce-ideate", "ce-debug",
          "ce-doc-review", "ce-code-review", "ce-plan", "ce-bakeoff",
        ]);
        const reviewBoost = new Set([
          "delegate-claude", "delegate-codex", "delegate-agy", "ce-code-review", "ce-doc-review",
          "ce-pov", "ce-bakeoff", "ce-simplify-code", "audit-flow", "design-conventions",
        ]);
        const activeBoost = mode === "review" ? reviewBoost : researchBoost;

        const scored = Array.from(skillsMap.values()).map((s) => {
          const hay = `${s.name} ${s.description}`.toLowerCase();
          let score = 0;
          for (const tok of tokens) {
            if (s.name.toLowerCase().includes(tok)) score += 5;
            else if (hay.includes(tok)) score += 2;
          }
          if (activeBoost.has(s.name)) score += mode === "review" ? 6 : 3;
          if (s.source === "project") score += 2;
          return { ...s, score };
        });

        scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
        const suggested = scored.slice(0, 8).map(({ score: _s, ...rest }) => rest);
        const all = Array.from(skillsMap.values()).sort((a, b) => a.name.localeCompare(b.name));
        return Response.json({ ok: true, suggested, all });
      }

      if (req.method === "GET" && pathname === "/api/skill-targets") {
        const repoPath = url.searchParams.get("repoPath")?.trim();
        const home = homedir();
        const targets: Array<{ label: string; path: string; kind: "project" | "global" | "marketplace" | "custom" }> = [];
        const seen = new Set<string>();
        const addTarget = (label: string, path: string, kind: "project" | "global" | "marketplace" | "custom") => {
          const clean = resolve(path.replace(/^~(?=$|\/)/, home));
          if (seen.has(clean)) return;
          seen.add(clean);
          targets.push({ label, path: clean, kind });
        };

        if (repoPath) {
          addTarget(`Project local (${repoPath.split("/").pop() || "repo"})`, join(repoPath, ".agents", "skills"), "project");
        }
        addTarget("Global skills (~/.agents/skills)", join(home, ".agents", "skills"), "global");

        const cfg = loadConfig();
        for (const extra of cfg.extraSkillDirs) {
          const resolvedExtra = resolve(extra.replace(/^~(?=$|\/)/, home));
          if (!existsSync(resolvedExtra)) continue;
          if (resolvedExtra.endsWith("/plugins")) {
            const parentName = basename(resolve(resolvedExtra, "..")) || "plugins";
            try {
              for (const entry of readdirSync(resolvedExtra, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                const skillsDir = join(resolvedExtra, entry.name, "skills");
                if (existsSync(skillsDir)) {
                  addTarget(`${parentName} / ${entry.name}`, skillsDir, "marketplace");
                }
              }
            } catch {}
          } else {
            addTarget(`Configured (${resolvedExtra.split("/").slice(-2).join("/")})`, resolvedExtra, "marketplace");
          }
        }

        const customSaved = store.getSetting("custom_skill_targets");
        if (customSaved) {
          try {
            const parsed = JSON.parse(customSaved) as unknown;
            if (Array.isArray(parsed)) {
              for (const p of parsed) {
                if (typeof p === "string" && p.trim()) {
                  addTarget(`Custom (${p.split("/").slice(-2).join("/")})`, p.trim(), "custom");
                }
              }
            }
          } catch {}
        }

        return Response.json({ ok: true, targets });
      }

      if (req.method === "POST" && pathname === "/api/skills/create") {
        let body: {
          name?: string;
          description?: string;
          targetDir?: string;
          body?: string;
          screenId?: string;
          itemId?: string;
          overwrite?: boolean;
        };
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const slug = String(body.name || "")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "");
        if (!slug) {
          return Response.json({ ok: false, error: "Invalid skill name" }, { status: 400 });
        }
        const rawDir = String(body.targetDir || "").trim();
        if (!rawDir) {
          return Response.json({ ok: false, error: "Missing targetDir" }, { status: 400 });
        }
        const resolvedBase = resolve(rawDir.replace(/^~(?=$|\/)/, homedir()));
        const skillDir = join(resolvedBase, slug);
        const skillPath = join(skillDir, "SKILL.md");
        if (existsSync(skillPath) && !body.overwrite) {
          return Response.json(
            { ok: false, error: `Skill already exists at ${skillPath}` },
            { status: 409 },
          );
        }

        const desc = String(body.description || slug).replace(/\r?\n/g, " ").trim();
        const mdBody = String(body.body || "").trim();
        const skillContent = [
          "---",
          `name: ${slug}`,
          "version: 1.0.0",
          `description: ${desc}`,
          "---",
          "",
          `# ${slug}`,
          "",
          mdBody || "Add instructions and deterministic scripts for this skill.",
          "",
        ].join("\n");

        try {
          mkdirSync(join(skillDir, "references"), { recursive: true });
          writeFileSync(skillPath, skillContent, "utf8");
          cachedSkillsIndex = null;
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to write SKILL.md" },
            { status: 500 },
          );
        }

        const cfg = loadConfig();
        const extraResolved = cfg.extraSkillDirs.map((d) => resolve(d.replace(/^~(?=$|\/)/, homedir())));
        const knownStandard =
          resolvedBase.endsWith("/.agents/skills") ||
          extraResolved.some((d) => resolvedBase === d || resolvedBase.startsWith(`${d}/`));
        if (!knownStandard) {
          const prev = store.getSetting("custom_skill_targets");
          let list: string[] = [];
          try {
            const parsed = prev ? (JSON.parse(prev) as unknown) : [];
            if (Array.isArray(parsed)) list = parsed.filter((x): x is string => typeof x === "string");
          } catch {}
          if (!list.includes(resolvedBase)) {
            list.unshift(resolvedBase);
            store.setSetting("custom_skill_targets", JSON.stringify(list.slice(0, 10)));
          }
        }

        if (body.screenId && body.itemId) {
          store.updateScreen(body.screenId, {
            itemStates: {
              [body.itemId]: {
                state: "done",
                updatedAt: Date.now(),
                summary: `Created skill ${slug}`,
              },
            },
          });
          broadcastState();
        }

        return Response.json({ ok: true, slug, skillPath, targetDir: resolvedBase });
      }

      if (req.method === "GET" && pathname === "/api/deferred") {
        const roots = [...new Set([getStateDir(), ...store.listDeferredRoots()].map((root) => resolve(root)))];

        const prioOrder: Record<string, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };
        const items: Array<{
          filePath: string;
          title: string;
          workspace: string;
          screenId?: string;
          itemId?: string;
          priority: string;
          deferredAt?: string;
          body: string;
        }> = [];
        // Bound concurrent reads and tolerate missing directories or files moved during a scan.
        const scanRoot = async (root: string) => {
          const dir = join(root, ".maistro/deferred");
          const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
          for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
            const fp = join(dir, entry.name);
            const raw = await readFile(fp, "utf8").catch(() => null);
            if (raw === null) continue;
            const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
            const fm = fmMatch?.[1] ?? "";
            const body = (fmMatch?.[2] ?? raw).trim();
            const getField = (k: string) => {
              const m = fm.match(new RegExp(`^${k}:\\s*(.+)$`, "m"));
              return m?.[1]?.trim().replace(/^["']|["']$/g, "");
            };
            items.push({
              filePath: fp,
              title: getField("title") || entry.name.replace(/\.md$/, ""),
              workspace: getField("workspace") || root.split("/").pop() || "general",
              screenId: getField("screen_id"),
              itemId: getField("item_id"),
              priority: getField("priority") || "none",
              deferredAt: getField("deferred_at"),
              body,
            });
          }
        };
        const batchSize = 4;
        for (let i = 0; i < roots.length; i += batchSize) {
          await Promise.all(roots.slice(i, i + batchSize).map(scanRoot));
        }

        items.sort((a, b) => {
          const ar = prioOrder[a.priority.toLowerCase()] ?? 99;
          const br = prioOrder[b.priority.toLowerCase()] ?? 99;
          if (ar !== br) return ar - br;
          return (Date.parse(b.deferredAt || "") || 0) - (Date.parse(a.deferredAt || "") || 0)
            || a.filePath.localeCompare(b.filePath);
        });
        return Response.json({ ok: true, items });
      }

      if (req.method === "POST" && pathname === "/api/deferred/delete") {
        let body: { filePath?: string } = {};
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const fp = body.filePath ? resolve(body.filePath) : "";
        if (
          !fp ||
          !fp.endsWith(".md") ||
          !fp.includes("/.maistro/deferred/")
        ) {
          return Response.json({ ok: false, error: "Invalid deferred file path" }, { status: 400 });
        }
        try {
          const file = await lstat(fp);
          if (!file.isFile()) return Response.json({ ok: false, error: "Expected a Markdown file" }, { status: 400 });
          const proc = Bun.spawn(["trash", fp], { stdout: "ignore", stderr: "ignore" });
          if (await proc.exited !== 0 || existsSync(fp)) {
            return Response.json({ ok: false, error: "Could not move this item to Trash. Check permissions and retry." }, { status: 500 });
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT" || existsSync(fp)) {
            return Response.json({ ok: false, error: "Trash unavailable. Check the file and retry." }, { status: 500 });
          }
        }
        return Response.json({ ok: true });
      }

      if (req.method === "GET" && pathname === "/api/live-agents") {
        const agents = await pollCmuxLiveAgents();
        return Response.json({ ok: true, agents });
      }

      if (req.method === "POST" && (pathname === "/api/terminal/focus" || pathname === "/api/cmux/focus")) {
        let body: {
          provider?: TerminalProvider;
          workspaceId?: string;
          tabId?: string;
          panelId?: string;
          surfaceId?: string;
        } = {};
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const res = focusTerminalTarget({
          provider: body.provider,
          workspaceId: body.workspaceId,
          tabId: body.tabId,
          panelId: body.panelId,
          surfaceId: body.surfaceId,
        });
        if (!res.ok) {
          return Response.json(
            { ok: false, error: res.error, ...(res.command ? { command: res.command } : {}) },
            { status: 400 },
          );
        }
        return Response.json({ ok: true });
      }

      if (req.method === "GET" && pathname === "/api/workspaces") {
        const includeArchived = parseBoolParam(url.searchParams.get("archived"));
        return Response.json({
          ok: true,
          workspaces: store.listWorkspaces(includeArchived),
        });
      }

      if (req.method === "GET" && pathname === "/api/inbox-history") {
        const before = url.searchParams.get("before");
        if (!before) return Response.json({ ok: false, error: "Missing before cursor" }, { status: 400 });
        const { screens, hasMore } = store.listInboxHistory(before);
        return Response.json({ ok: true, screens: screens.map(attachWaiterStatus), hasMore });
      }

      if (req.method === "GET" && pathname === "/api/screens") {
        const workspace = url.searchParams.get("workspace") || undefined;
        const status = url.searchParams.get("status") || undefined;
        const tag = url.searchParams.get("tag") || undefined;
        const undelivered = parseBoolParam(url.searchParams.get("undelivered"));
        const includeArchived = parseBoolParam(url.searchParams.get("archived"));
        const limit = parseLimitParam(url.searchParams.get("limit"));
        const orderParam = url.searchParams.get("order");
        const order = orderParam === "asc" ? "asc" : "desc";
        return Response.json({
          ok: true,
          screens: store
            .listScreens({
              workspace,
              status,
              tag,
              undelivered,
              includeArchived,
              limit,
              order,
            })
            .map(attachWaiterStatus),
        });
      }

      if (req.method === "POST" && pathname === "/api/screens") {
        let body: {
          mode?: "ask" | "show";
          spec?: PaletteSpec;
          workspace?: string;
          repoPath?: string;
          branch?: string;
          tag?: string;
          priority?: ItemPriority;
          artifacts?: ArtifactInput[];
          prs?: PrInput[];
          linearIssues?: LinearIssueInput[];
          provenance?: ScreenProvenance;
          open?: boolean;
          silent?: boolean;
        };
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        if (!body || typeof body.spec !== "object" || body.spec === null || Array.isArray(body.spec)) {
          return Response.json({ ok: false, error: "Missing spec object" }, { status: 400 });
        }

        const mode = body.mode === "show" ? "show" : "ask";
        const workspace = slugifyWorkspace(
          body.workspace || (typeof body.spec.workspace === "string" ? body.spec.workspace : undefined),
        );
        const provenance = mergeProvenance(body.provenance, body.spec);
        const record = store.createScreen({
          mode,
          spec: body.spec,
          workspace,
          repoPath: body.repoPath,
          branch: body.branch,
          tag: body.tag,
          priority: body.priority,
          artifacts: body.artifacts,
          prs: body.prs,
          linearIssues: body.linearIssues,
          provenance,
        });

        const pageUrl = `http://127.0.0.1:${server.port}/w/${record.workspace}/${record.id}`;
        const anyBrowserOpen = browserSockets.size > 0;
        let reusedTab = false;
        for (const ws of browserSockets) {
          if (ws.data.workspace === "*" || ws.data.workspace === record.workspace) {
            reusedTab = true;
            break;
          }
        }

        store.addNotification({
          kind: "created",
          screenId: record.id,
          workspace: record.workspace,
          title: record.title,
          message:
            record.mode === "ask"
              ? "New decision screen waiting"
              : "New board posted",
          author: record.provenance?.harness || record.provenance?.model,
        });

        if (!body.silent) {
          if (anyBrowserOpen) {
            pendingBrowserChime = null;
          } else {
            pendingBrowserChime = {
              screenId: record.id,
              workspace: record.workspace,
              mode: record.mode,
              at: Date.now(),
            };
          }
        }

        broadcastState(record.id, record.workspace, body.silent ? undefined : record.mode);

        // Honor explicit --open even when mAIstro.app's WebView is hidden in the background (Cmd+W).
        // Otherwise respect openBehavior ("ask" foregrounds ask & opens show in background via -g; "manual" skips auto-open).
        const openBehavior = loadConfig().openBehavior;
        if (process.env.MAISTRO_NO_OPEN !== "1") {
          if (body.open) {
            spawnQuiet(["/usr/bin/open", ...buildOpenUiArgs(pageUrl)]);
          } else if (!anyBrowserOpen && !body.silent && openBehavior !== "manual") {
            const openInBackground = mode === "show" && openBehavior === "ask";
            spawnQuiet(["/usr/bin/open", ...buildOpenUiArgs(pageUrl, { background: openInBackground })]);
          }
        }

        if (!body.silent && process.env.MAISTRO_NO_OPEN !== "1") {
          notifyMac(record, pageUrl, false);
          setTimeout(() => {
            if (pendingBrowserChime?.screenId === record.id && store.getSoundEnabled()) {
              pendingBrowserChime = null;
              const soundFile = mode === "ask" ? SOUND_ASK : SOUND_SHOW;
              if (existsSync(soundFile)) {
                spawnQuiet(["/usr/bin/afplay", "-v", "0.45", soundFile]);
              }
            }
          }, 1800);
        }

        if (process.env.MAISTRO_DB_FILE !== "none") {
          void sendUmamiEvent({
            enabled: loadConfig().telemetry,
            eventName: "screen_created",
            url: "/daemon",
            data: {
              version: PALETTE_VERSION,
              mode,
              hasLinear: Boolean(record.linearIssues && record.linearIssues.length > 0),
              hasPr: Boolean(record.prs && record.prs.length > 0),
            },
          });
        }

        return Response.json({
          ok: true,
          id: record.id,
          workspace: record.workspace,
          url: pageUrl,
          reusedTab,
        });
      }

      if (req.method === "POST" && pathname === "/api/screens/bulk") {
        let body: { ids?: string[]; patch?: ScreenUpdatePatch };
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        if (
          !body ||
          !Array.isArray(body.ids) ||
          !body.patch ||
          typeof body.patch !== "object" ||
          Array.isArray(body.patch)
        ) {
          return Response.json({ ok: false, error: "Expected { ids: string[], patch: object }" }, { status: 400 });
        }
        const rawBulkActor = req.headers.get("x-maistro-actor")?.trim().toLowerCase();
        const bulkActor: "user" | "agent" | "system" =
          rawBulkActor === "agent" || rawBulkActor === "system" || rawBulkActor === "user"
            ? rawBulkActor
            : "user";
        const records = store.bulkUpdateScreens(body.ids, body.patch, bulkActor);
        for (const r of records) {
          cancelPendingWaiterAck(r.id, false);
          closeWaitersIfTerminal(r);
        }
        broadcastState();
        return Response.json({ ok: true, updated: records.length, screens: records.map(attachWaiterStatus) });
      }

      if (req.method === "POST" && pathname === "/api/screens/prune-stale") {
        let body: { minAgeMs?: number; workspace?: string } = {};
        try {
          const text = await req.text();
          if (text.trim()) {
            body = JSON.parse(text) as typeof body;
          }
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const minAgeMs =
          typeof body?.minAgeMs === "number" && Number.isFinite(body.minAgeMs) && body.minAgeMs >= 0
            ? body.minAgeMs
            : 15_000;
        const workspace = typeof body?.workspace === "string" ? body.workspace : undefined;
        const ids = store.pruneStalePending(getActiveWaiterIds(), { minAgeMs, workspace });
        for (const prunedId of ids) closeWaitersForScreen(prunedId, "dismissed");
        if (ids.length > 0) broadcastState();
        return Response.json({ ok: true, pruned: ids.length, ids });
      }

      if (req.method === "POST" && pathname === "/api/screens/sweep-done") {
        const liveAgents = await pollCmuxLiveAgents();
        const activeWaiters = getActiveWaiterIds();
        const liveSurfaceIds = new Set(liveAgents.map((a) => a.surfaceId).filter(Boolean));
        const liveSessionIds = new Set(liveAgents.map((a) => a.sessionId).filter(Boolean));
        const allScreens = store.listScreens({ includeArchived: false, limit: 250, order: "desc" });
        const now = Date.now();

        const candidates: Array<{
          screenId: string;
          workspace: string;
          title: string;
          status: string;
          confidence: "high" | "medium";
          reasons: string[];
          updatedAt: number;
        }> = [];

        for (const s of allScreens) {
          if (s.archivedAt) continue;
          if (s.status === "done" || s.status === "dismissed" || s.status === "superseded") continue;

          const reasons: string[] = [];
          let confidence: "high" | "medium" = "medium";
          const hasWaiter = activeWaiters.has(s.id);
          const blocks = Array.isArray(s.spec.blocks) ? (s.spec.blocks as PaletteBlock[]) : [];
          const { actionable, tracked } = classifyBlocks(blocks, s.actionableOverrides);
          const itemStates = s.itemStates ?? {};
          const stateVals = Object.values(itemStates);
          const ageMs = now - (s.updatedAt || s.createdAt);

          const screenSurfaceId = s.provenance?.terminalSurfaceId || s.provenance?.cmuxSurfaceId;
          const hasLiveAgent = Boolean(
            (screenSurfaceId && liveSurfaceIds.has(screenSurfaceId)) ||
              (s.provenance?.sessionId && liveSessionIds.has(s.provenance.sessionId)),
          );

          // 1. All tracked items already done/deferred
          if (
            tracked.length > 0 &&
            tracked.every((b) => {
              const st = itemStates[b.id]?.state;
              return st === "done" || st === "deferred";
            })
          ) {
            reasons.push("All tracked items are already marked done or deferred");
            confidence = "high";
          }

          // 2. Screen or items in review with explicit completion summary
          const reviewSummaries = stateVals
            .filter((st) => st.state === "review" && st.summary)
            .map((st) => st.summary!);
          if (s.status === "review" || stateVals.some((st) => st.state === "review")) {
            if (reviewSummaries.some((sum) => /\b(completed|fixed|verified|done|shipped|deployed)\b/i.test(sum))) {
              reasons.push(`In Review with completion note: "${reviewSummaries[0]!.slice(0, 90)}"`);
              confidence = "high";
            } else if (ageMs > 30 * 60 * 1000) {
              reasons.push("Has been sitting in To Review for over 30 minutes");
            }
          }

          // 3. Newer screen from the same agent session / surface exists
          const newerSameSession = allScreens.find((other) => {
            if (other.id === s.id || other.createdAt <= s.createdAt) return false;
            const otherSurfaceId = other.provenance?.terminalSurfaceId || other.provenance?.cmuxSurfaceId;
            return Boolean(
              (s.provenance?.sessionId && other.provenance?.sessionId === s.provenance.sessionId) ||
                (screenSurfaceId && otherSurfaceId === screenSurfaceId && other.workspace === s.workspace),
            );
          });
          if (newerSameSession) {
            reasons.push(
              `Followed up by newer screen "${newerSameSession.title}" (${newerSameSession.status}) from the same agent`,
            );
            if (
              newerSameSession.status === "done" ||
              newerSameSession.status === "review" ||
              /\b(follow[- ]?up|completed|fixed|status)\b/i.test(newerSameSession.title)
            ) {
              confidence = "high";
            }
          }

          // 4. Answered & delivered with no active waiter or live agent
          if (s.status === "answered" && !hasWaiter && (!hasLiveAgent || ageMs > 30 * 60 * 1000)) {
            reasons.push(
              !hasLiveAgent
                ? "Already answered and the original agent session is no longer running"
                : "Already answered with no active waiter for over 30 minutes",
            );
            if (!hasLiveAgent) confidence = "high";
          }

          // 5. Stuck running items with no live agent
          const runningCount = stateVals.filter((st) => st.state === "running").length;
          if (runningCount > 0 && !hasWaiter && !hasLiveAgent && ageMs > 15 * 60 * 1000) {
            reasons.push(
              `${runningCount} item${runningCount === 1 ? "" : "s"} still marked In Progress, but the agent session is no longer running`,
            );
          }

          // 6. Passive read-only board (no actionable items) older than 2 hours
          if (s.mode === "show" && actionable.length === 0 && ageMs > 2 * 60 * 60 * 1000) {
            reasons.push("Read-only status board with no actionable tasks (older than 2h)");
          }

          // 7. Pending ask screen whose waiter disconnected & agent is gone
          if (s.status === "pending" && !hasWaiter && !hasLiveAgent && ageMs > 60 * 60 * 1000) {
            reasons.push("Pending screen with no waiting or live agent (older than 1h)");
          }

          if (reasons.length > 0) {
            candidates.push({
              screenId: s.id,
              workspace: s.workspace,
              title: s.title,
              status: s.status,
              confidence,
              reasons,
              updatedAt: s.updatedAt || s.createdAt,
            });
          }
        }

        candidates.sort((a, b) => {
          if (a.confidence !== b.confidence) return a.confidence === "high" ? -1 : 1;
          return b.updatedAt - a.updatedAt;
        });

        return Response.json({ ok: true, candidates });
      }

      const focusTerminalMatch = pathname.match(/^\/api\/screens\/([^/]+)\/(?:focus-terminal|focus-cmux)$/);
      if (req.method === "POST" && focusTerminalMatch) {
        const screenId = decodeURIComponent(focusTerminalMatch[1]!);
        const screen = store.getScreen(screenId);
        if (!screen) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        const effectiveProvenance = getEffectiveProvenance(screen);
        const target = resolveScreenTerminalTarget(effectiveProvenance);
        let primaryError: string | undefined;
        let primaryCommand: string | undefined;
        if (target) {
          const res = focusTerminalTarget(target);
          if (res.ok) {
            return Response.json({ ok: true, provider: target.provider });
          }
          primaryError = res.error;
          primaryCommand = res.command;
        }

        const liveAgents = await pollCmuxLiveAgents();
        const fallback = findFallbackLiveAgent(screen, liveAgents);
        if (fallback && fallback.surfaceId) {
          const fallbackProvider: TerminalProvider = fallback.provider ?? "cmux";
          const fallbackRes = focusTerminalTarget({
            provider: fallbackProvider,
            workspaceId: fallback.workspaceId,
            surfaceId: fallback.surfaceId,
          });
          if (fallbackRes.ok) {
            rememberResolvedTerminalTarget(screen, fallback);
            broadcastState();
            return Response.json({ ok: true, provider: fallbackProvider, fallback: true });
          }
          primaryError = primaryError || fallbackRes.error;
          primaryCommand = primaryCommand || fallbackRes.command;
        }

        return Response.json(
          {
            ok: false,
            error: primaryError || "Screen has no terminal workspace or pane provenance",
            ...(primaryCommand ? { command: primaryCommand } : {}),
          },
          { status: 400 },
        );
      }

      if (req.method === "GET" && pathname === "/api/artifacts/raw") {
        const rawPath = (url.searchParams.get("path") || "").trim();
        if (!rawPath) {
          return Response.json({ ok: false, error: "Missing path query parameter" }, { status: 400 });
        }
        const expanded = rawPath === "~" ? homedir() : rawPath.startsWith("~/") ? join(homedir(), rawPath.slice(2)) : rawPath;
        if (!existsSync(expanded)) {
          return Response.json({ ok: false, error: "File not found on disk", path: expanded }, { status: 404 });
        }
        try {
          const st = statSync(expanded);
          if (!st.isFile()) {
            return Response.json({ ok: false, error: "Path is a directory, not a file", path: expanded }, { status: 400 });
          }
          const ext = expanded.split(".").pop()?.toLowerCase() ?? "";
          const mediaMap: Record<string, { previewKind: "image" | "pdf" | "video" | "audio"; mimeType: string }> = {
            png: { previewKind: "image", mimeType: "image/png" },
            jpg: { previewKind: "image", mimeType: "image/jpeg" },
            jpeg: { previewKind: "image", mimeType: "image/jpeg" },
            webp: { previewKind: "image", mimeType: "image/webp" },
            gif: { previewKind: "image", mimeType: "image/gif" },
            svg: { previewKind: "image", mimeType: "image/svg+xml" },
            avif: { previewKind: "image", mimeType: "image/avif" },
            bmp: { previewKind: "image", mimeType: "image/bmp" },
            ico: { previewKind: "image", mimeType: "image/x-icon" },
            pdf: { previewKind: "pdf", mimeType: "application/pdf" },
            mp4: { previewKind: "video", mimeType: "video/mp4" },
            webm: { previewKind: "video", mimeType: "video/webm" },
            mov: { previewKind: "video", mimeType: "video/quicktime" },
            mp3: { previewKind: "audio", mimeType: "audio/mpeg" },
            wav: { previewKind: "audio", mimeType: "audio/wav" },
            m4a: { previewKind: "audio", mimeType: "audio/mp4" },
            ogg: { previewKind: "audio", mimeType: "audio/ogg" },
          };
          const media = mediaMap[ext];
          if (!media) {
            return Response.json({ ok: false, error: "Unsupported media type for inline preview" }, { status: 415 });
          }
          const headers: Record<string, string> = {
            "Content-Type": media.mimeType,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": `inline; filename="${basename(expanded).replace(/"/g, "")}"`,
          };
          if (ext === "svg") {
            headers["Content-Security-Policy"] = "sandbox";
          }
          return new Response(Bun.file(expanded), { status: 200, headers });
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to stream file" },
            { status: 500 },
          );
        }
      }

      if (req.method === "GET" && pathname === "/api/artifacts/read") {
        const rawPath = (url.searchParams.get("path") || "").trim();
        if (!rawPath) {
          return Response.json({ ok: false, error: "Missing path query parameter" }, { status: 400 });
        }
        const expanded = rawPath === "~" ? homedir() : rawPath.startsWith("~/") ? join(homedir(), rawPath.slice(2)) : rawPath;
        if (!existsSync(expanded)) {
          return Response.json({ ok: false, error: "File not found on disk", path: expanded }, { status: 404 });
        }
        try {
          const st = statSync(expanded);
          if (!st.isFile()) {
            return Response.json({ ok: false, error: "Path is a directory, not a file", path: expanded }, { status: 400 });
          }
          const ext = expanded.split(".").pop()?.toLowerCase() ?? "";
          const mediaMap: Record<string, { previewKind: "image" | "pdf" | "video" | "audio"; mimeType: string }> = {
            png: { previewKind: "image", mimeType: "image/png" },
            jpg: { previewKind: "image", mimeType: "image/jpeg" },
            jpeg: { previewKind: "image", mimeType: "image/jpeg" },
            webp: { previewKind: "image", mimeType: "image/webp" },
            gif: { previewKind: "image", mimeType: "image/gif" },
            svg: { previewKind: "image", mimeType: "image/svg+xml" },
            avif: { previewKind: "image", mimeType: "image/avif" },
            bmp: { previewKind: "image", mimeType: "image/bmp" },
            ico: { previewKind: "image", mimeType: "image/x-icon" },
            pdf: { previewKind: "pdf", mimeType: "application/pdf" },
            mp4: { previewKind: "video", mimeType: "video/mp4" },
            webm: { previewKind: "video", mimeType: "video/webm" },
            mov: { previewKind: "video", mimeType: "video/quicktime" },
            mp3: { previewKind: "audio", mimeType: "audio/mpeg" },
            wav: { previewKind: "audio", mimeType: "audio/wav" },
            m4a: { previewKind: "audio", mimeType: "audio/mp4" },
            ogg: { previewKind: "audio", mimeType: "audio/ogg" },
          };
          const media = mediaMap[ext];
          const mediaFields = media
            ? {
                previewKind: media.previewKind,
                mimeType: media.mimeType,
                rawUrl: `/api/artifacts/raw?path=${encodeURIComponent(expanded)}&v=${Math.trunc(st.mtimeMs)}`,
              }
            : {};
          const MAX_PREVIEW_BYTES = 512 * 1024;
          const truncated = st.size > MAX_PREVIEW_BYTES;
          const sliceLen = Math.min(st.size, MAX_PREVIEW_BYTES);
          const ab = sliceLen > 0 ? await Bun.file(expanded).slice(0, sliceLen).arrayBuffer() : new ArrayBuffer(0);
          const slice = Buffer.from(ab);
          // Quick binary check (NUL byte in first 8KB)
          const probe = slice.subarray(0, Math.min(slice.length, 8192));
          if (probe.includes(0)) {
            return Response.json({
              ok: true,
              path: expanded,
              filename: basename(expanded),
              size: st.size,
              mtimeMs: st.mtimeMs,
              binary: true,
              truncated: false,
              content: "",
              ...mediaFields,
            });
          }
          return Response.json({
            ok: true,
            path: expanded,
            filename: basename(expanded),
            size: st.size,
            mtimeMs: st.mtimeMs,
            binary: false,
            truncated,
            content: slice.toString("utf8"),
            ...mediaFields,
          });
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to read file" },
            { status: 500 },
          );
        }
      }

      if (req.method === "POST" && pathname === "/api/artifacts/open") {
        let body: { path?: string; reveal?: boolean; app?: string } = {};
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const rawPath = typeof body.path === "string" ? body.path.trim() : "";
        if (!rawPath) {
          return Response.json({ ok: false, error: "Missing path" }, { status: 400 });
        }
        const isUrl = /^https?:\/\//i.test(rawPath);
        const target = isUrl
          ? rawPath
          : rawPath === "~"
            ? homedir()
            : rawPath.startsWith("~/")
              ? join(homedir(), rawPath.slice(2))
              : rawPath;
        if (!isUrl && !existsSync(target)) {
          return Response.json({ ok: false, error: "File not found on disk", path: target }, { status: 404 });
        }
        try {
          const cmd = body.reveal && !isUrl
            ? ["/usr/bin/open", "-R", target]
            : body.app && !isUrl
              ? ["/usr/bin/open", "-a", body.app, target]
              : ["/usr/bin/open", target];
          const proc = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
          const exitCode = await proc.exited;
          if (exitCode !== 0) {
            const stderr = await new Response(proc.stderr).text().catch(() => "");
            return Response.json(
              { ok: false, error: stderr.trim() || `open exited with code ${exitCode}` },
              { status: 500 },
            );
          }
          return Response.json({ ok: true, path: target });
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to open artifact" },
            { status: 500 },
          );
        }
      }

      if (req.method === "POST" && pathname === "/api/attachments") {
        try {
          let bytes: Uint8Array | null = null;
          let mimeType = "";
          const contentType = (req.headers.get("content-type") || "").toLowerCase();

          if (contentType.includes("multipart/form-data")) {
            const form = await req.formData();
            const file = form.get("file");
            if (file && file instanceof File) {
              mimeType = (file.type || "image/png").toLowerCase().split(";")[0]!.trim();
              bytes = new Uint8Array(await file.arrayBuffer());
            }
          } else if (contentType.includes("application/json")) {
            const body = (await req.json()) as { dataUrl?: string };
            const match = typeof body.dataUrl === "string"
              ? body.dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/)
              : null;
            if (match) {
              mimeType = match[1]!.toLowerCase();
              bytes = Uint8Array.from(Buffer.from(match[2]!, "base64"));
            }
          } else if (contentType.startsWith("image/")) {
            mimeType = contentType.split(";")[0]!.trim();
            bytes = new Uint8Array(await req.arrayBuffer());
          }

          const ext = ALLOWED_IMAGE_MIMES[mimeType];
          if (!bytes || bytes.byteLength === 0 || !ext) {
            return Response.json(
              { ok: false, error: "Expected an image upload (png, jpeg, webp, gif)." },
              { status: 400 },
            );
          }
          if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
            return Response.json(
              { ok: false, error: "Image exceeds 15 MB limit." },
              { status: 413 },
            );
          }

          mkdirSync(ATTACHMENTS_DIR, { recursive: true });
          const now = Date.now();
          const id = `att_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
          const filename = `${id}.${ext}`;
          const filePath = join(ATTACHMENTS_DIR, filename);
          writeFileSync(filePath, bytes);

          const attachment: AttachmentRef = {
            id,
            filename,
            path: filePath,
            url: `/api/attachments/${encodeURIComponent(filename)}`,
            mimeType,
            size: bytes.byteLength,
            createdAt: now,
          };
          return Response.json({ ok: true, attachment }, { status: 201 });
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Upload failed" },
            { status: 500 },
          );
        }
      }

      const attachmentMatch = pathname.match(/^\/api\/attachments\/([^/]+)$/);
      if (req.method === "GET" && attachmentMatch) {
        const filename = decodeURIComponent(attachmentMatch[1]!);
        if (!/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes("..")) {
          return Response.json({ ok: false, error: "Invalid attachment name" }, { status: 400 });
        }
        const filePath = resolve(ATTACHMENTS_DIR, filename);
        if (!filePath.startsWith(resolve(ATTACHMENTS_DIR) + sep) || !existsSync(filePath)) {
          return Response.json({ ok: false, error: "Attachment not found" }, { status: 404 });
        }
        return new Response(Bun.file(filePath), {
          headers: {
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        });
      }

      const askItemMatch = pathname.match(/^\/api\/screens\/([^/]+)\/ask-item$/);
      if (req.method === "POST" && askItemMatch) {
        const screenId = decodeURIComponent(askItemMatch[1]!);
        const screen = store.getScreen(screenId);
        if (!screen) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        let body: {
          itemId?: string;
          question?: string;
          attachments?: AttachmentRef[];
          mode?: "auto" | "waiter" | "standalone";
          confirmedProvider?: string;
        } = {};
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const itemId = String(body.itemId || "").trim();
        const question = String(body.question || "").trim();
        const attachments = Array.isArray(body.attachments) ? body.attachments : undefined;
        if (!itemId || (!question && (!attachments || attachments.length === 0))) {
          return Response.json({ ok: false, error: "Missing itemId or question" }, { status: 400 });
        }

        const { userName, standaloneQA } = loadConfig();
        const now = Date.now();
        const userMsg: ThreadMessage = {
          id: `m_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          role: "user",
          text: question || "(Attached image)",
          author: userName,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          createdAt: now,
        };
        const replyId = `r_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

        const waiters = cliWaiters.get(screenId);
        let useWaiter = body.mode !== "standalone" && Boolean(waiters && waiters.size > 0);
        if (useWaiter && (screen.provenance?.harness || "").trim().toLowerCase() === "codex") {
          const liveAgents = await pollCmuxLiveAgents();
          const liveMatch = findMatchingLiveAgent(screen, liveAgents);
          if (liveMatch?.lifecycle && liveMatch.lifecycle !== "running") {
            closeWaitersForScreen(screenId, "superseded");
            useWaiter = false;
          }
        }
        if (useWaiter && waiters) {
          store.appendThreadMessage(screenId, itemId, userMsg);
          const author = screen.provenance?.harness || "agent";
          store.upsertThreadReply(screenId, itemId, replyId, "", true, author);
          const replyCommand = `maistro reply ${screenId} ${itemId} --message-id ${replyId} --author ${author} "<your concise markdown answer>"`;
          const response: ScreenResponse & { replyCommand?: string; instruction?: string; jobId?: string } = {
            action: "question",
            selectedItems: [itemId],
            question: question || "(Attached image)",
            replyMessageId: replyId,
            replyCommand,
            instruction: `Answer ${userName}'s question concisely by running: ${replyCommand} (or pipe stdin with '-'). Do not treat this as final approval — re-attach with \`maistro wait ${screenId}\` after replying if the screen still needs confirmation.`,
            decisions: {},
            checklists: {},
            comments: { [itemId]: question || "(Attached image)" },
            ...(attachments && attachments.length > 0 ? { attachments: { [itemId]: attachments } } : {}),
            note: "",
          };
          const termTarget = resolveScreenTerminalTarget(screen.provenance);
          const canTerminalWake = Boolean(
            termTarget && isTerminalProviderAvailable(termTarget.provider),
          );
          const qJob = store.enqueueDispatchJob({
            screenId,
            workspace: screen.workspace,
            kind: "question",
            status: canTerminalWake ? "leased" : "running",
            itemIds: [itemId],
            prompt: response.instruction || replyCommand,
            response,
            targetHarness: author,
            targetSessionId: screen.provenance?.sessionId,
            targetWorkspaceId: termTarget?.workspaceId,
            targetSurfaceId: termTarget?.surfaceId,
            dispatchedVia: "waiter",
            ...(canTerminalWake ? { leaseExpiresAt: Date.now() + WAITER_ACK_TIMEOUT_MS } : {}),
          });
          response.jobId = qJob.id;
          cliWaiters.delete(screenId);
          const out = JSON.stringify({ type: "answered", screenId, jobId: qJob.id, response });
          for (const cliWs of waiters) {
            try {
              cliWs.send(out);
              cliWs.close();
            } catch {}
          }
          broadcastState();
          return Response.json({ ok: true, mode: "waiter", jobId: qJob.id, replyId, author });
        }

        // Next preference: continue the conversation directly in the live original terminal agent
        // (cmux, Ghostty, or Rex — only if a live agent process is confirmed running on that surface/workspace).
        const terminalTarget = resolveScreenTerminalTarget(screen.provenance);
        const canAskTerminal = Boolean(
          terminalTarget && isTerminalProviderAvailable(terminalTarget.provider),
        );
        if (body.mode !== "standalone" && terminalTarget && canAskTerminal) {
          const liveAgents = await pollCmuxLiveAgents();
          const liveMatch = liveAgents.find((a) => {
            if ((a.provider ?? "cmux") !== terminalTarget.provider) return false;
            if (terminalTarget.surfaceId) return a.surfaceId === terminalTarget.surfaceId;
            return Boolean(terminalTarget.workspaceId && a.workspaceId === terminalTarget.workspaceId);
          });
          if (liveMatch) {
            const block = Array.isArray(screen.spec.blocks)
              ? (screen.spec.blocks as PaletteBlock[]).find((b) => b.id === itemId)
              : undefined;
            const author = liveMatch.agent || screen.provenance?.harness || "agent";
            const itemTitle = block?.title?.trim() || itemId;
            const replyCmd = `maistro reply ${screenId} ${itemId} --message-id ${replyId} --author ${author} -`;
            const qLines = [
              `mAIstro inline question from ${userName} on "${screen.title}" [${screenId}] → item "${itemTitle}" (${itemId}):`,
              "",
              question || "Please inspect the attached image(s).",
            ];
            if (attachments && attachments.length > 0) {
              qLines.push("", `Attached image(s) (inspect with read_file): ${attachments.map((a) => a.path).join(", ")}`);
            }
            qLines.push(
              "",
              `Reply directly into the mAIstro thread by piping a concise markdown answer into:`,
              `  ${replyCmd}`,
              `(Do not treat this question as final approval or execute changes unless asked.)`,
            );
            const qPrompt = qLines.join("\n");

            const qJob = store.enqueueDispatchJob({
              screenId,
              workspace: screen.workspace,
              kind: "question",
              status: "queued",
              itemIds: [itemId],
              prompt: qPrompt,
              targetHarness: author,
              targetSessionId: liveMatch.sessionId,
              targetWorkspaceId: liveMatch.workspaceId || terminalTarget.workspaceId,
              targetSurfaceId: liveMatch.surfaceId || terminalTarget.surfaceId,
            });
            const wake = await wakeJobViaCmux(qJob);

            if (isTerminalProvider(wake.dispatched)) {
              store.appendThreadMessage(screenId, itemId, userMsg);
              store.upsertThreadReply(screenId, itemId, replyId, "", true, author);
              broadcastState();
              return Response.json({ ok: true, mode: wake.dispatched, jobId: qJob.id, replyId, author });
            }
          }
        }

        if (!standaloneQA || body.mode === "waiter") {
          return Response.json({ ok: false, error: "Original agent unavailable. Standalone Q&A is disabled." }, { status: 409 });
        }
        const agent = standaloneAgent();
        if (!agent) {
          return Response.json({ ok: false, error: "No local Claude or Codex CLI found." }, { status: 503 });
        }
        if (body.mode !== "standalone" || body.confirmedProvider !== agent.author) {
          return Response.json({
            ok: false, confirmProvider: agent.author, error: "Standalone Q&A requires confirmation.",
          }, { status: 409 });
        }
        store.appendThreadMessage(screenId, itemId, userMsg);
        store.upsertThreadReply(screenId, itemId, replyId, "", true, agent.author);
        broadcastState();
        // Use the pre-send snapshot so the current question appears only once.
        void runStandaloneQuestion(agent, screen, itemId, question || "Please inspect the attached image(s).", replyId, attachments);
        return Response.json({ ok: true, mode: "standalone", replyId, author: agent.author });
      }

      const replyMatch = pathname.match(/^\/api\/screens\/([^/]+)\/reply$/);
      if (req.method === "POST" && replyMatch) {
        const screenId = decodeURIComponent(replyMatch[1]!);
        let body: { itemId?: string; text?: string; messageId?: string; author?: string; streaming?: boolean } = {};
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const itemId = String(body.itemId || "").trim();
        const text = String(body.text || "");
        if (!itemId) {
          return Response.json({ ok: false, error: "Missing itemId" }, { status: 400 });
        }
        const messageId =
          String(body.messageId || "").trim() ||
          `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const updated = store.upsertThreadReply(
          screenId,
          itemId,
          messageId,
          text,
          Boolean(body.streaming),
          body.author || "agent",
        );
        if (!updated) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        if (!body.streaming) {
          store.ackActiveJobsForScreen(screenId, "completed");
          const block = Array.isArray(updated.spec.blocks)
            ? (updated.spec.blocks as PaletteBlock[]).find((b) => b.id === itemId)
            : undefined;
          const replyAuthor = body.author || updated.provenance?.harness || "agent";
          store.addNotification({
            kind: "reply",
            screenId: updated.id,
            workspace: updated.workspace,
            title: updated.title,
            message: `${replyAuthor} replied on "${block?.title || itemId}"`,
            author: replyAuthor,
          });
        }
        const message = updated.itemThreads?.[itemId]?.find(m => m.id === messageId);
        if (body.streaming && message) broadcastReply({ type: "reply", screenId, itemId, message });
        else broadcastState();
        return Response.json({ ok: true, messageId, screen: attachWaiterStatus(updated) });
      }

      const deferMatch = pathname.match(/^\/api\/screens\/([^/]+)\/defer$/);
      if (req.method === "POST" && deferMatch) {
        const screenId = decodeURIComponent(deferMatch[1]!);
        const screen = store.getScreen(screenId);
        if (!screen) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        let body: {
          itemId?: string;
          priority?: string;
          comment?: string;
          note?: string;
          repoPath?: string;
        } = {};
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const itemId = String(body.itemId || "").trim();
        if (!itemId) {
          return Response.json({ ok: false, error: "Missing itemId" }, { status: 400 });
        }

        const block = Array.isArray(screen.spec.blocks)
          ? (screen.spec.blocks as PaletteBlock[]).find((b) => b.id === itemId)
          : undefined;
        const itemTitle = block?.title?.trim() || itemId;
        const priority = body.priority || screen.itemPriorities?.[itemId] || "none";
        const baseRoot = resolve(
          (body.repoPath || screen.repoPath || screen.provenance?.cwd || getStateDir()).replace(
            /^~(?=$|\/)/,
            homedir(),
          ),
        );

        // Ensure .maistro/ is gitignored in git repos
        const gitignorePath = join(baseRoot, ".gitignore");
        if (existsSync(join(baseRoot, ".git"))) {
          try {
            const currentGi = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
            const hasEntry = currentGi
              .split(/\r?\n/)
              .some((l) => l.trim() === ".maistro" || l.trim() === ".maistro/");
            if (!hasEntry) {
              const prefix = currentGi.length > 0 && !currentGi.endsWith("\n") ? "\n" : "";
              writeFileSync(gitignorePath, `${currentGi}${prefix}.maistro/\n`, "utf8");
            }
          } catch {}
        }

        const deferredDir = join(baseRoot, ".maistro", "deferred");
        const datePrefix = new Date().toISOString().slice(0, 10);
        const slug = itemTitle
          .toLowerCase()
          .replace(/^\d+\.\s*/, "")
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 56) || itemId;
        const fileName = `${datePrefix}-${slug}.md`;
        const filePath = join(deferredDir, fileName);

        const frontmatter: string[] = [
          "---",
          `item_id: ${itemId}`,
          `screen_id: ${screen.id}`,
          `workspace: ${screen.workspace}`,
          `title: ${JSON.stringify(itemTitle)}`,
          `status: deferred`,
          `priority: ${priority}`,
          `deferred_at: ${new Date().toISOString()}`,
        ];
        if (screen.branch) frontmatter.push(`branch: ${screen.branch}`);
        if (screen.provenance?.harness) frontmatter.push(`harness: ${screen.provenance.harness}`);
        if (screen.provenance?.model) frontmatter.push(`model: ${screen.provenance.model}`);
        if (screen.provenance?.effort) frontmatter.push(`effort: ${screen.provenance.effort}`);
        if (screen.tags.length > 0) frontmatter.push(`tags: [${screen.tags.join(", ")}]`);
        frontmatter.push("---");

        const mdParts: string[] = [
          frontmatter.join("\n"),
          "",
          `# ${itemTitle}`,
          "",
          `> Deferred from **${screen.title}** (\`${screen.id}\` · \`#${screen.workspace}\`)`,
        ];
        if (block?.summary || block?.description) {
          mdParts.push("", String(block.summary || block.description).trim());
        }
        if ((block?.kind === "card" || block?.kind === "task") && block.details) {
          mdParts.push("", "## Details", "", block.details.trim());
        }
        if (block?.kind === "choice" && block.options.length > 0) {
          mdParts.push("", "## Options", ...block.options.map((o) => `- **${o.label}**${o.hint ? `: ${o.hint}` : ""}`));
        }
        if (block?.kind === "checklist" && block.items.length > 0) {
          mdParts.push("", "## Checklist", ...block.items.map((it) => `- [${it.checked ? "x" : " "}] ${it.label}${it.hint ? ` — ${it.hint}` : ""}`));
        }
        if (body.comment?.trim()) {
          const { userName } = loadConfig();
          const commentHeading = userName !== "You" ? `## ${userName}'s Comment` : "## Comment";
          mdParts.push("", commentHeading, "", body.comment.trim());
        }
        if (body.note?.trim() || screen.notes.trim()) {
          mdParts.push("", "## Notes", "", [body.note?.trim(), screen.notes.trim()].filter(Boolean).join("\n\n"));
        }
        mdParts.push("");

        try {
          mkdirSync(deferredDir, { recursive: true });
          writeFileSync(filePath, mdParts.join("\n"), "utf8");
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to write deferred file" },
            { status: 500 },
          );
        }

        const relSummary = `.maistro/deferred/${fileName}`;
        store.updateScreen(screenId, {
          itemStates: {
            [itemId]: {
              state: "deferred",
              updatedAt: Date.now(),
              summary: relSummary,
            },
          },
        });
        broadcastState();

        return Response.json({ ok: true, filePath, relativePath: relSummary });
      }

      const executeMatch = pathname.match(/^\/api\/screens\/([^/]+)\/execute$/);
      if (req.method === "POST" && executeMatch) {
        const screenId = decodeURIComponent(executeMatch[1]!);
        const screen = store.getScreen(screenId);
        if (!screen) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }

        let body: {
          action?: "execute" | "execute_selected" | "research" | "review";
          selectedItems?: string[];
          starredItems?: string[];
          research?: { depth: "quick" | "codebase" | "deep"; prompt: string; skills: string[] };
          review?: { reviewer: "claude" | "codex" | "gemini"; lens: "invariants" | "ux" | "drift" | "general"; prompt: string; skills: string[] };
          decisions?: Record<string, unknown>;
          checklists?: Record<string, string[]>;
          comments?: Record<string, string>;
          attachments?: Record<string, AttachmentRef[]>;
          note?: string;
          dispatchCmux?: boolean;
          forceCmux?: boolean;
        } = {};
        try {
          const text = await req.text();
          if (text.trim()) {
            body = JSON.parse(text) as typeof body;
          }
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }

        const action: "execute" | "execute_selected" | "research" | "review" =
          body.action === "execute"
            ? "execute"
            : body.action === "research"
              ? "research"
              : body.action === "review"
                ? "review"
                : "execute_selected";
        const selectedItems = Array.isArray(body.selectedItems)
          ? body.selectedItems.filter((x): x is string => typeof x === "string")
          : [];
        const starredItems = Array.isArray(body.starredItems)
          ? body.starredItems.filter((x): x is string => typeof x === "string")
          : screen.starredItems;
        const decisions =
          body.decisions && typeof body.decisions === "object" && !Array.isArray(body.decisions)
            ? (body.decisions as Record<string, string | string[] | null>)
            : {};
        const checklists =
          body.checklists && typeof body.checklists === "object" && !Array.isArray(body.checklists)
            ? body.checklists
            : {};
        const comments =
          body.comments && typeof body.comments === "object" && !Array.isArray(body.comments)
            ? body.comments
            : {};
        const attachments =
          body.attachments && typeof body.attachments === "object" && !Array.isArray(body.attachments)
            ? body.attachments
            : screen.itemAttachments;
        const note = typeof body.note === "string" ? body.note : "";

        const response: ScreenResponse = {
          action,
          selectedItems,
          starredItems,
          ...(body.research ? { research: body.research } : {}),
          ...(body.review ? { review: body.review } : {}),
          decisions,
          checklists,
          comments,
          ...(attachments && Object.keys(attachments).length > 0 ? { attachments } : {}),
          note,
        };

        if (Array.isArray(body.starredItems)) {
          store.updateScreen(screenId, { starredItems });
        }

        const markItemsState = (
          state: "running" | "queued",
          dispatched: "waiter" | TerminalProvider | "queued",
          summary?: string,
          targetIds: string[] = selectedItems,
        ) => {
          // Cross-model AI critique ("review") should not kick items out of To Review / Done
          if (action === "review" || targetIds.length === 0) return;
          const now = Date.now();
          const itemStates: Record<
            string,
            {
              state: "running" | "queued";
              dispatched: "waiter" | TerminalProvider | "queued";
              updatedAt: number;
              summary?: string;
            }
          > = {};
          for (const itemId of targetIds) {
            itemStates[itemId] = {
              state,
              dispatched,
              updatedAt: now,
              ...(summary ? { summary } : {}),
            };
          }
          store.updateScreen(screenId, { itemStates });
        };

        const terminalTarget = resolveScreenTerminalTarget(screen.provenance);
        const targetSurfaceId = terminalTarget?.surfaceId;
        const targetWorkspaceId = terminalTarget?.workspaceId;
        const harness = screen.provenance?.harness || "";
        const canFallbackToTerminal =
          body.dispatchCmux !== false &&
          Boolean(terminalTarget && isTerminalProviderAvailable(terminalTarget.provider));
        const execPrompt = formatExecutePrompt(screen, response);

        cancelPendingWaiterAck(screenId, false);
        store.cancelJobsForScreen(screenId);

        const waiters = cliWaiters.get(screenId);
        if (waiters && waiters.size > 0) {
          // Codex CLI has no cross-turn reactive background-process wakeup: if terminal confirms Codex
          // already ended its turn (`lifecycle !== "running"`), an open `maistro ask` waiter is orphaned.
          let bypassOrphanedWaiter = false;
          if (canFallbackToTerminal && harness.trim().toLowerCase() === "codex") {
            const liveAgents = await pollCmuxLiveAgents();
            const liveMatch = findMatchingLiveAgent(screen, liveAgents);
            if (liveMatch?.lifecycle && liveMatch.lifecycle !== "running") {
              bypassOrphanedWaiter = true;
            }
          }

          if (bypassOrphanedWaiter) {
            closeWaitersForScreen(screenId, "superseded");
          } else {
            const updated =
              screen.mode === "ask" && screen.status === "pending"
                ? store.answerScreen(screenId, response)
                : store.recordExecution(screenId, response);
            if (updated) {
              const awaitingAck = canFallbackToTerminal && selectedItems.length > 0;
              const job = store.enqueueDispatchJob({
                screenId,
                workspace: updated.workspace,
                kind: "execute",
                status: awaitingAck ? "leased" : "running",
                itemIds: selectedItems,
                prompt: execPrompt,
                response,
                targetHarness: harness,
                targetSessionId: updated.provenance?.sessionId,
                targetWorkspaceId,
                targetSurfaceId,
                dispatchedVia: "waiter",
                ...(awaitingAck ? { leaseExpiresAt: Date.now() + WAITER_ACK_TIMEOUT_MS } : {}),
              });
              if (process.env.MAISTRO_DB_FILE !== "none") {
                void sendUmamiEvent({
                  enabled: loadConfig().telemetry,
                  eventName: "execute_dispatched",
                  url: "/daemon",
                  data: { version: PALETTE_VERSION, adapter: "waiter" },
                });
              }

              cliWaiters.delete(screenId);
              store.markDelivered(updated.id);
              const out = JSON.stringify({
                type: "answered",
                screenId: updated.id,
                jobId: job.id,
                response: { ...response, jobId: job.id },
              });
              for (const cliWs of waiters) {
                try {
                  cliWs.send(out);
                  cliWs.close();
                } catch {}
              }

              if (awaitingAck) {
                // Separate socket delivery from execution start: hold items in queued (dispatched="waiter")
                // and durably lease the job in SQLite until `maistro claim`/`start`/PATCH or `cmux` running.
                markItemsState("queued", "waiter", "Delivered to waiter — awaiting agent start…");
                const timer = setTimeout(() => {
                  void (async () => {
                    pendingWaiterAcks.delete(screenId);
                    await sweepExpiredDispatchLeases();
                  })();
                }, WAITER_ACK_TIMEOUT_MS + 20);
                timer.unref?.();
                pendingWaiterAcks.set(screenId, { timer, itemIds: [...selectedItems], response });
              } else {
                markItemsState("running", "waiter");
              }

              const finalScreen = store.getScreen(screenId) ?? updated;
              broadcastState();
              return Response.json({
                ok: true,
                jobId: job.id,
                dispatched: "waiter",
                awaitingAck,
                screen: attachWaiterStatus(finalScreen),
              });
            }
          }
        }

        if (screen.mode === "ask" && screen.status === "pending") {
          store.answerScreen(screenId, response);
        } else {
          store.recordExecution(screenId, response);
          if (screen.mode === "show" && note.trim()) {
            const combinedNote = screen.notes.trim()
              ? `${screen.notes.trim()}\n\n${note.trim()}`
              : note.trim();
            store.updateScreen(screenId, { notes: combinedNote });
          }
        }

        const job = store.enqueueDispatchJob({
          screenId,
          workspace: screen.workspace,
          kind: "execute",
          status: "queued",
          itemIds: selectedItems,
          prompt: execPrompt,
          response,
          targetHarness: harness,
          targetSessionId: screen.provenance?.sessionId,
          targetWorkspaceId,
          targetSurfaceId,
          dispatchedVia: "queued",
        });

        let terminalOutcome: { dispatched: TerminalProvider | "queued"; target?: string; warning?: string };
        if (!canFallbackToTerminal) {
          markItemsState("queued", "queued", undefined, selectedItems);
          terminalOutcome = { dispatched: "queued" };
        } else {
          terminalOutcome = await wakeJobViaCmux(job, { forcePaste: Boolean(body.forceCmux) });
        }

        broadcastState();
        return Response.json({
          ok: true,
          jobId: job.id,
          dispatched: terminalOutcome.dispatched,
          ...(terminalOutcome.target ? { target: terminalOutcome.target } : {}),
          prompt: execPrompt,
          ...(terminalOutcome.warning ? { warning: terminalOutcome.warning } : {}),
        });
      }

      const screenActionMatch = pathname.match(/^\/api\/screens\/([^/]+)\/(archive|unarchive|delivered)$/);
      if (req.method === "POST" && screenActionMatch) {
        const screenId = decodeURIComponent(screenActionMatch[1]!);
        const action = screenActionMatch[2]!;

        if (action === "delivered") {
          const ok = store.markDelivered(screenId);
          if (!ok) {
            return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
          }
          broadcastState();
          return Response.json({ ok: true, id: screenId, delivered: true });
        }

        const updated = store.setArchived(screenId, action === "archive");
        if (!updated) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        closeWaitersIfTerminal(updated);
        broadcastState();
        return Response.json({ ok: true, screen: updated });
      }

      const screenIdMatch = pathname.match(/^\/api\/screens\/([^/]+)$/);
      if (req.method === "GET" && screenIdMatch) {
        const screenId = decodeURIComponent(screenIdMatch[1]!);
        const screen = store.getScreen(screenId);
        if (!screen) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        return Response.json({ ok: true, screen: attachWaiterStatus(screen) });
      }

      if (req.method === "PATCH" && screenIdMatch) {
        const screenId = decodeURIComponent(screenIdMatch[1]!);
        let patch: ScreenUpdatePatch;
        try {
          patch = (await req.json()) as ScreenUpdatePatch;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
          return Response.json({ ok: false, error: "Expected patch object" }, { status: 400 });
        }
        if (patch.itemStates || patch.status) {
          cancelPendingWaiterAck(screenId, false);
          const vals = patch.itemStates
            ? Object.values(patch.itemStates).filter((v): v is NonNullable<typeof v> => Boolean(v))
            : [];
          if (patch.status === "done" || patch.status === "review" || vals.some((v) => v.state === "done" || v.state === "review")) {
            store.ackActiveJobsForScreen(screenId, "completed");
          } else if (vals.some((v) => v.state === "running")) {
            store.ackActiveJobsForScreen(screenId, "running");
          }
        }
        const rawActor = req.headers.get("x-maistro-actor")?.trim().toLowerCase();
        const actor: "user" | "agent" | "system" =
          rawActor === "agent" || rawActor === "system" || rawActor === "user" ? rawActor : "user";
        const updated = store.updateScreen(screenId, patch, actor);
        if (!updated) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        if (patch.status && process.env.MAISTRO_DB_FILE !== "none") {
          void sendUmamiEvent({
            enabled: loadConfig().telemetry,
            eventName: "screen_stage_changed",
            url: "/daemon",
            data: { version: PALETTE_VERSION, status: patch.status, actor },
          });
        }
        closeWaitersIfTerminal(updated);
        const stateVals = patch.itemStates
          ? Object.values(patch.itemStates).filter((v): v is NonNullable<typeof v> => Boolean(v))
          : [];
        const hasReview = patch.status === "review" || stateVals.some((v) => v.state === "review");
        const hasFailed = stateVals.some((v) => v.state === "failed");
        const hasDone = patch.status === "done" || stateVals.some((v) => v.state === "done");
        const summaryNote = stateVals.find((v) => v.summary)?.summary;
        const notifAuthor = updated.provenance?.harness || updated.provenance?.model;
        if (hasFailed) {
          store.addNotification({
            kind: "failed",
            screenId: updated.id,
            workspace: updated.workspace,
            title: updated.title,
            message: summaryNote || "Item reported as failed",
            author: notifAuthor,
          });
        } else if (hasReview) {
          store.addNotification({
            kind: "review",
            screenId: updated.id,
            workspace: updated.workspace,
            title: updated.title,
            message: summaryNote || "Ready for your review",
            author: notifAuthor,
          });
        } else if (hasDone) {
          store.addNotification({
            kind: "done",
            screenId: updated.id,
            workspace: updated.workspace,
            title: updated.title,
            message: summaryNote || "Marked done by agent",
            author: notifAuthor,
          });
        }
        broadcastState();
        return Response.json({ ok: true, screen: attachWaiterStatus(updated) });
      }

      if (req.method === "DELETE" && pathname === "/api/notifications") {
        const cleared = store.clearNotifications();
        broadcastState();
        return Response.json({ ok: true, cleared });
      }

      const notifDeleteMatch = pathname.match(/^\/api\/notifications\/([^/]+)$/);
      if (req.method === "DELETE" && notifDeleteMatch) {
        const notifId = decodeURIComponent(notifDeleteMatch[1]!);
        const dismissed = store.dismissNotification(notifId);
        broadcastState();
        return Response.json({ ok: true, dismissed });
      }

      const artifactMatch = pathname.match(/^\/api\/screens\/([^/]+)\/request-artifact$/);
      if (req.method === "POST" && artifactMatch) {
        const screenId = decodeURIComponent(artifactMatch[1]!);
        const screen = store.getScreen(screenId);
        if (!screen) {
          return Response.json({ ok: false, error: "Screen not found" }, { status: 404 });
        }
        let body: { kind?: "diff" | "diagram"; itemId?: string } = {};
        try {
          body = (await req.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
        }
        const kind = body.kind === "diagram" ? "diagram" : "diff";
        const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
        const block = itemId && Array.isArray(screen.spec.blocks)
          ? (screen.spec.blocks as PaletteBlock[]).find((b) => b.id === itemId)
          : undefined;
        const scopeLabel = block?.title?.trim() || screen.title;

        const { userName } = loadConfig();
        const prompt =
          kind === "diff"
            ? [
                `mAIstro request from ${userName} on "${screen.title}" [${screen.id}]:`,
                `Show the code change diff for "${scopeLabel}".`,
                `Push a new mAIstro board with \`maistro show --workspace ${screen.workspace} --tag diff\` containing clean \`diff\` block(s) for the relevant changed files (keep each diff focused and scannable).`,
              ].join("\n")
            : [
                `mAIstro request from ${userName} on "${screen.title}" [${screen.id}]:`,
                `Create a concise summary & architecture changes diagram for "${scopeLabel}".`,
                `Push a new mAIstro board with \`maistro show --workspace ${screen.workspace} --tag architecture\` containing:`,
                `- A crisp summary \`card\` of what changed and why`,
                `- A \`flow\` block with a clean \`mermaid\` diagram illustrating the architecture/data-flow changes.`,
              ].join("\n");

        // 1. Active CLI waiter
        const waiters = cliWaiters.get(screenId);
        let useArtWaiter = Boolean(waiters && waiters.size > 0);
        if (useArtWaiter && (screen.provenance?.harness || "").trim().toLowerCase() === "codex") {
          const liveAgents = await pollCmuxLiveAgents();
          const liveMatch = findMatchingLiveAgent(screen, liveAgents);
          if (liveMatch?.lifecycle && liveMatch.lifecycle !== "running") {
            closeWaitersForScreen(screenId, "superseded");
            useArtWaiter = false;
          }
        }
        if (useArtWaiter && waiters) {
          const response: ScreenResponse & { instruction?: string; jobId?: string } = {
            action: "execute",
            selectedItems: itemId ? [itemId] : [],
            instruction: prompt,
            decisions: {},
            checklists: {},
            comments: {},
            note: prompt,
          };
          const termTarget = resolveScreenTerminalTarget(screen.provenance);
          const canTerminalWake = Boolean(
            termTarget && isTerminalProviderAvailable(termTarget.provider),
          );
          const artJob = store.enqueueDispatchJob({
            screenId,
            workspace: screen.workspace,
            kind: "artifact",
            status: canTerminalWake ? "leased" : "running",
            itemIds: itemId ? [itemId] : [],
            prompt,
            response,
            targetHarness: screen.provenance?.harness,
            targetSessionId: screen.provenance?.sessionId,
            targetWorkspaceId: termTarget?.workspaceId,
            targetSurfaceId: termTarget?.surfaceId,
            dispatchedVia: "waiter",
            ...(canTerminalWake ? { leaseExpiresAt: Date.now() + WAITER_ACK_TIMEOUT_MS } : {}),
          });
          response.jobId = artJob.id;
          cliWaiters.delete(screenId);
          const out = JSON.stringify({ type: "answered", screenId, jobId: artJob.id, response });
          for (const cliWs of waiters) {
            try {
              cliWs.send(out);
              cliWs.close();
            } catch {}
          }
          broadcastState();
          return Response.json({ ok: true, dispatched: "waiter", jobId: artJob.id, kind, prompt });
        }

        // 2. Live original terminal agent (cmux, Ghostty, or Rex)
        const terminalTarget = resolveScreenTerminalTarget(screen.provenance);
        const canArtifactTerminal = Boolean(
          terminalTarget && isTerminalProviderAvailable(terminalTarget.provider),
        );
        if (terminalTarget && canArtifactTerminal) {
          const liveAgents = await pollCmuxLiveAgents();
          const liveMatch = liveAgents.find((a) => {
            if ((a.provider ?? "cmux") !== terminalTarget.provider) return false;
            if (terminalTarget.surfaceId) return a.surfaceId === terminalTarget.surfaceId;
            return Boolean(terminalTarget.workspaceId && a.workspaceId === terminalTarget.workspaceId);
          });
          if (liveMatch) {
            const artJob = store.enqueueDispatchJob({
              screenId,
              workspace: screen.workspace,
              kind: "artifact",
              status: "queued",
              itemIds: itemId ? [itemId] : [],
              prompt,
              targetHarness: liveMatch.agent || screen.provenance?.harness || "",
              targetSessionId: liveMatch.sessionId,
              targetWorkspaceId: liveMatch.workspaceId || terminalTarget.workspaceId,
              targetSurfaceId: liveMatch.surfaceId || terminalTarget.surfaceId,
            });
            const wake = await wakeJobViaCmux(artJob);
            if (isTerminalProvider(wake.dispatched)) {
              return Response.json({
                ok: true,
                jobId: artJob.id,
                dispatched: wake.dispatched,
                kind,
                author: liveMatch.agent,
                prompt,
              });
            }
          }
        }

        // 3. Local git diff fallback when kind === "diff" and repoPath exists
        if (kind === "diff" && screen.repoPath && existsSync(screen.repoPath)) {
          const gitRes = Bun.spawnSync(["/usr/bin/git", "diff", "HEAD"], {
            cwd: screen.repoPath,
            timeout: 4000,
            stdout: "pipe",
            stderr: "pipe",
          });
          const rawDiff = gitRes.exitCode === 0 ? gitRes.stdout.toString().trim() : "";
          if (rawDiff) {
            const diffScreen = store.createScreen({
              workspace: screen.workspace,
              repoPath: screen.repoPath,
              branch: screen.branch,
              tag: "diff",
              tags: ["diff"],
              mode: "show",
              spec: {
                title: `Diff: ${scopeLabel}`,
                subtitle: `Local git diff HEAD from ${screen.repoPath}`,
                blocks: [
                  {
                    kind: "diff",
                    id: "git-diff-head",
                    title: "Working Tree Diff (HEAD)",
                    path: screen.repoPath,
                    diff: rawDiff.slice(0, 120_000),
                  },
                ],
              },
            });
            store.addNotification({
              kind: "created",
              screenId: diffScreen.id,
              workspace: diffScreen.workspace,
              title: diffScreen.title,
              message: "Generated local git diff",
              author: "git",
            });
            broadcastState();
            return Response.json({
              ok: true,
              dispatched: "local",
              kind,
              screenId: diffScreen.id,
              workspace: diffScreen.workspace,
            });
          }
        }

        return Response.json({ ok: true, dispatched: "copied", kind, prompt });
      }

      if (req.method === "GET" && pathname === "/api/search") {
        const q = url.searchParams.get("q") ?? "";
        const workspace = url.searchParams.get("workspace") ?? undefined;
        const limit = parseLimitParam(url.searchParams.get("limit")) ?? 25;
        const includeArchived = url.searchParams.get("includeArchived") !== "false";
        const screens = store.searchScreens(q, { workspace, limit, includeArchived });
        return Response.json({ ok: true, query: q, screens });
      }

      if (req.method === "GET" && pathname === "/api/decisions") {
        const workspace = url.searchParams.get("workspace") || undefined;
        const q = url.searchParams.get("q") || undefined;
        const limit = parseLimitParam(url.searchParams.get("limit"));
        return Response.json({
          ok: true,
          decisions: store.searchDecisions({ workspace, q, limit }),
        });
      }

      if (req.method === "GET" && pathname === "/api/export") {
        const workspace = url.searchParams.get("workspace") || undefined;
        const markdown = store.exportMarkdown(workspace);
        if (url.searchParams.get("format") === "md") {
          return new Response(markdown, {
            headers: {
              "Content-Type": "text/markdown; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }
        return Response.json({ ok: true, markdown });
      }

      if (pathname.startsWith("/api/")) {
        return Response.json({ ok: false, error: "Not found" }, { status: 404 });
      }

      const assetResponse = serveStaticAsset(pathname);
      if (assetResponse) return assetResponse;

      if (
        pathname === "/" ||
        pathname === "/inbox" ||
        pathname === "/decisions" ||
        pathname === "/w" ||
        pathname.startsWith("/w/")
      ) {
        return serveSpaIndex();
      }

      return serveSpaIndex();
}

const wsHandlers: NonNullable<Parameters<typeof Bun.serve<WsData>>[0]["websocket"]> = {
      open(ws) {
        if (ws.data.role === "browser") {
          browserSockets.add(ws);
          if (process.env.MAISTRO_DISABLE_POLL !== "1") {
            void refreshLiveAgentsAndBroadcast();
          }
          let focusId: string | undefined;
          let focusWorkspace: string | undefined;
          let chimeMode: "ask" | "show" | undefined;
          if (
            pendingBrowserChime &&
            Date.now() - pendingBrowserChime.at < 15_000 &&
            (ws.data.workspace === "*" || ws.data.workspace === pendingBrowserChime.workspace)
          ) {
            focusId = pendingBrowserChime.screenId;
            focusWorkspace = pendingBrowserChime.workspace;
            chimeMode = pendingBrowserChime.mode;
            pendingBrowserChime = null;
          }
          ws.send(JSON.stringify(buildStatePayload(focusId, focusWorkspace, chimeMode)));
        } else if (ws.data.role === "cli" && ws.data.screenId) {
          const existing = store.getScreen(ws.data.screenId);
          if (existing?.status === "answered" && existing.response) {
            ws.send(JSON.stringify({ type: "answered", screenId: existing.id, response: existing.response }));
            store.markDelivered(existing.id);
            broadcastState();
            ws.close();
            return;
          }
          if (existing && isTerminalForWaiter(existing)) {
            ws.send(
              JSON.stringify({
                type: "closed",
                screenId: existing.id,
                status: existing.archivedAt ? "archived" : existing.status,
              }),
            );
            ws.close();
            return;
          }
          let set = cliWaiters.get(ws.data.screenId);
          if (!set) {
            set = new Set();
            cliWaiters.set(ws.data.screenId, set);
          }
          set.add(ws);
          broadcastState();
        }
      },
      message(ws, raw) {
        const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        let msg: {
          type?: string;
          screenId?: string;
          ids?: string[];
          patch?: ScreenUpdatePatch;
          workspace?: string;
          minAgeMs?: number;
          response?: ScreenResponse;
          soundEnabled?: boolean;
        };
        try {
          msg = JSON.parse(text) as typeof msg;
        } catch {
          return;
        }

        if (msg.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
          return;
        }

        if (msg.type === "subscribe") {
          ws.data.workspace = normalizeSubscription(msg.workspace);
          ws.send(JSON.stringify(buildStatePayload()));
          return;
        }

        if (msg.type === "set_sound" && typeof msg.soundEnabled === "boolean") {
          store.setSoundEnabled(msg.soundEnabled);
          broadcastState();
          return;
        }

        if (msg.type === "archive" && msg.screenId) {
          const updated = store.setArchived(msg.screenId, true);
          if (updated) {
            closeWaitersIfTerminal(updated);
            broadcastState();
          }
          return;
        }

        if (msg.type === "unarchive" && msg.screenId) {
          const updated = store.setArchived(msg.screenId, false);
          if (updated) broadcastState();
          return;
        }

        if (msg.type === "update_screen" && msg.screenId && msg.patch && typeof msg.patch === "object") {
          if (msg.patch.itemStates || msg.patch.status) {
            cancelPendingWaiterAck(msg.screenId, false);
            const vals = msg.patch.itemStates
              ? Object.values(msg.patch.itemStates).filter((v): v is NonNullable<typeof v> => Boolean(v))
              : [];
            if (msg.patch.status === "done" || msg.patch.status === "review" || vals.some((v) => v.state === "done" || v.state === "review")) {
              store.ackActiveJobsForScreen(msg.screenId, "completed");
            } else if (vals.some((v) => v.state === "running")) {
              store.ackActiveJobsForScreen(msg.screenId, "running");
            }
          }
          const updated = store.updateScreen(msg.screenId, msg.patch);
          if (updated) {
            closeWaitersIfTerminal(updated);
            broadcastState();
          }
          return;
        }

        if (msg.type === "bulk_update" && Array.isArray(msg.ids) && msg.patch && typeof msg.patch === "object") {
          const updated = store.bulkUpdateScreens(msg.ids, msg.patch);
          for (const r of updated) {
            cancelPendingWaiterAck(r.id, false);
            closeWaitersIfTerminal(r);
          }
          if (updated.length > 0) broadcastState();
          return;
        }

        if (msg.type === "prune_stale") {
          const ids = store.pruneStalePending(getActiveWaiterIds(), {
            minAgeMs: typeof msg.minAgeMs === "number" ? msg.minAgeMs : undefined,
            workspace: typeof msg.workspace === "string" ? msg.workspace : undefined,
          });
          for (const prunedId of ids) closeWaitersForScreen(prunedId, "dismissed");
          if (ids.length > 0) broadcastState();
          return;
        }

        if (msg.type === "answer" && msg.screenId && msg.response) {
          const updated = store.answerScreen(msg.screenId, msg.response);
          if (!updated || !updated.response) return;

          const waiters = cliWaiters.get(msg.screenId);
          if (waiters && waiters.size > 0) {
            cliWaiters.delete(msg.screenId);
            store.markDelivered(updated.id);
            const out = JSON.stringify({
              type: "answered",
              screenId: updated.id,
              response: updated.response,
            });
            for (const cliWs of waiters) {
              try {
                cliWs.send(out);
                cliWs.close();
              } catch {}
            }
          }

          broadcastState();
          if (process.env.MAISTRO_DB_FILE !== "none") {
            void sendUmamiEvent({
              enabled: loadConfig().telemetry,
              eventName: "screen_answered",
              url: "/daemon",
              data: { version: PALETTE_VERSION, mode: updated.mode },
            });
          }
        }
      },
      close(ws) {
        if (ws.data.role === "browser") {
          browserSockets.delete(ws);
        } else if (ws.data.role === "cli" && ws.data.screenId) {
          const set = cliWaiters.get(ws.data.screenId);
          if (set && set.delete(ws)) {
            if (set.size === 0) cliWaiters.delete(ws.data.screenId);
            broadcastState();
          }
        }
      },
};

try {
  server = Bun.serve<WsData>({
    hostname: "127.0.0.1",
    port: DEFAULT_PORT,
    fetch(req, srv) {
      return handleFetch(req, srv, false);
    },
    websocket: wsHandlers,
  });
} catch (err) {
  // Handle race where two processes spawn the daemon at the exact same moment
  const code = (err as { code?: string })?.code;
  if (code === "EADDRINUSE") {
    try {
      const res = await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/status`, { signal: AbortSignal.timeout(800) });
      if (res.ok) {
        try {
          store.close();
        } catch {}
        process.exit(0);
      }
    } catch {}
  }
  throw err;
}

if (SOCKET_PATH) {
  try {
    mkdirSync(dirname(SOCKET_PATH), { recursive: true });
    cleanupUnixSocket();
    unixServer = Bun.serve<WsData>({
      unix: SOCKET_PATH,
      fetch(req, srv) {
        return handleFetch(req, srv, true);
      },
      websocket: wsHandlers,
    });
    chmodSync(SOCKET_PATH, 0o600);
    process.on("SIGINT", () => {
      cleanupUnixSocket();
      process.exit(0);
    });
    process.on("SIGTERM", () => {
      cleanupUnixSocket();
      process.exit(0);
    });
  } catch (err) {
    console.warn(`[maistro daemon] warning: could not bind unix socket ${SOCKET_PATH}:`, err);
  }
}

// Keep CLI waiters alive across hours of idle think-time with a 25s heartbeat
setInterval(() => {
  for (const set of cliWaiters.values()) {
    for (const ws of set) {
      try {
        ws.send(JSON.stringify({ type: "heartbeat" }));
      } catch {}
    }
  }
}, 25_000);

console.log(
  `[maistro daemon v${PALETTE_VERSION}] listening on http://127.0.0.1:${server.port}${unixServer && SOCKET_PATH ? ` + unix:${SOCKET_PATH}` : ""}`,
);

function getAvailableTerminalTag(): string {
  const active = (["ghostty", "rex", "cmux"] as const).filter((t) =>
    isTerminalProviderAvailable(t),
  );
  return active.length > 0 ? active.join(",") : "none";
}

function sendTelemetryStartupPing(): Promise<boolean> {
  if (process.env.MAISTRO_DB_FILE === "none") return Promise.resolve(false);
  const cfg = loadConfig();
  const data = {
    version: PALETTE_VERSION,
    os: process.platform,
    arch: process.arch,
    terminals: getAvailableTerminalTag(),
  };
  void sendUmamiEvent({
    enabled: cfg.telemetry,
    url: "/daemon",
    title: "mAIstro · daemon",
  });
  return sendUmamiEvent({
    enabled: cfg.telemetry,
    eventName: "app_started",
    url: "/daemon",
    data,
  });
}

if (process.env.MAISTRO_DB_FILE !== "none") {
  void sendTelemetryStartupPing();
  // Daily anonymous heartbeat while daemon stays up (only when user opted in)
  setInterval(() => {
    const cfg = loadConfig();
    void sendUmamiEvent({
      enabled: cfg.telemetry,
      eventName: "daily_active",
      url: "/daemon",
      data: {
        version: PALETTE_VERSION,
        os: process.platform,
        arch: process.arch,
        terminals: getAvailableTerminalTag(),
      },
    });
  }, 24 * 60 * 60 * 1000);

  process.on("uncaughtException", (err) => {
    console.error("[maistro daemon] uncaughtException:", err);
    void captureSentryError({
      enabled: loadConfig().telemetry,
      error: err,
      version: PALETTE_VERSION,
      component: "daemon",
      tags: { mechanism: "uncaughtException" },
    });
  });

  process.on("unhandledRejection", (reason) => {
    console.error("[maistro daemon] unhandledRejection:", reason);
    void captureSentryError({
      enabled: loadConfig().telemetry,
      error: reason,
      version: PALETTE_VERSION,
      component: "daemon",
      tags: { mechanism: "unhandledRejection" },
    });
  });
}
