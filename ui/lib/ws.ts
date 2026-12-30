import type { ReplyUpdate } from "../../src/replies.ts";
import type {
  AttachmentRef,
  ScreenResponse,
  ScreenUpdatePatch,
  StateBroadcast,
} from "../../src/types.ts";

export type WsConnectionStatus = "connecting" | "connected" | "disconnected";

export interface ScreenDraft {
  decisions: Record<string, string | string[] | null>;
  checklists: Record<string, string[]>;
  comments: Record<string, string>;
  note: string;
  updatedAt: number;
}

const DRAFT_PREFIX = "maistro:draft:";
const MAX_DRAFTS = 100;
const MAX_DRAFT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
let draftGcDone = false;

function pruneStoredDrafts(): void {
  try {
    const now = Date.now();
    const entries: Array<{ key: string; updatedAt: number }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(DRAFT_PREFIX)) continue;
      let updatedAt = 0;
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "{}") as { updatedAt?: number };
        updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
      } catch {}
      if (updatedAt > 0 && now - updatedAt > MAX_DRAFT_AGE_MS) {
        entries.push({ key, updatedAt: -1 });
      } else {
        entries.push({ key, updatedAt });
      }
    }
    const expired = entries.filter((e) => e.updatedAt === -1);
    for (const e of expired) localStorage.removeItem(e.key);
    const active = entries.filter((e) => e.updatedAt >= 0).sort((a, b) => b.updatedAt - a.updatedAt);
    for (const e of active.slice(MAX_DRAFTS)) {
      localStorage.removeItem(e.key);
    }
  } catch {}
}

export function loadDraft(screenId: string): ScreenDraft | null {
  try {
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${screenId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScreenDraft>;
    return {
      decisions: parsed.decisions && typeof parsed.decisions === "object" ? parsed.decisions : {},
      checklists: parsed.checklists && typeof parsed.checklists === "object" ? parsed.checklists : {},
      comments: parsed.comments && typeof parsed.comments === "object" ? parsed.comments : {},
      note: typeof parsed.note === "string" ? parsed.note : "",
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveDraft(screenId: string, draft: Omit<ScreenDraft, "updatedAt">): void {
  try {
    if (!draftGcDone) {
      draftGcDone = true;
      pruneStoredDrafts();
    }
    const payload: ScreenDraft = { ...draft, updatedAt: Date.now() };
    localStorage.setItem(`${DRAFT_PREFIX}${screenId}`, JSON.stringify(payload));
  } catch {
    // Evict oldest drafts once on quota failure and retry
    pruneStoredDrafts();
    try {
      const payload: ScreenDraft = { ...draft, updatedAt: Date.now() };
      localStorage.setItem(`${DRAFT_PREFIX}${screenId}`, JSON.stringify(payload));
    } catch {}
  }
}

export function clearDraft(screenId: string): void {
  try {
    localStorage.removeItem(`${DRAFT_PREFIX}${screenId}`);
  } catch {
    // Ignore
  }
}

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playChime(mode: "ask" | "show"): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (mode === "ask") {
      // Pleasant 2-note ascending chord (E5 -> B5)
      const notes = [659.25, 987.77];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.085);

        gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
        gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.085 + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.34);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.085);
        osc.stop(now + idx * 0.085 + 0.36);
      });
    } else {
      // Subtle soft pop for show
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.06);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.06, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.16);
    }
  } catch {
    // Ignore autoplay blocks
  }
}

export interface ExecuteScreenPayload {
  action: "execute_selected" | "execute" | "submit" | "research" | "review";
  selectedItems: string[];
  starredItems: string[];
  research?: { depth: "quick" | "codebase" | "deep"; prompt: string; skills: string[] };
  review?: { reviewer: "claude" | "codex" | "gemini"; lens: "invariants" | "ux" | "drift" | "general"; prompt: string; skills: string[] };
  decisions: Record<string, string | string[] | null>;
  checklists: Record<string, string[]>;
  comments: Record<string, string>;
  attachments?: Record<string, AttachmentRef[]>;
  note: string;
  dispatchCmux?: boolean;
  forceCmux?: boolean;
}

export type TerminalProviderId = "cmux" | "ghostty" | "rex";

export interface ExecuteScreenResult {
  ok: boolean;
  dispatched?: "waiter" | TerminalProviderId | "queued";
  awaitingAck?: boolean;
  delivered?: boolean;
  dispatchedCmux?: boolean;
  target?: string;
  prompt?: string;
  warning?: string;
  error?: string;
}

export interface ArtifactReadResult {
  ok: boolean;
  path?: string;
  filename?: string;
  size?: number;
  mtimeMs?: number;
  binary?: boolean;
  truncated?: boolean;
  content?: string;
  previewKind?: "image" | "pdf" | "video" | "audio";
  mimeType?: string;
  rawUrl?: string;
  error?: string;
}

export async function readArtifact(path: string): Promise<ArtifactReadResult> {
  try {
    const res = await fetch(`/api/artifacts/read?path=${encodeURIComponent(path)}`);
    return (await res.json()) as ArtifactReadResult;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function openArtifact(
  path: string,
  opts: { reveal?: boolean; app?: string } = {},
): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const res = await fetch("/api/artifacts/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, ...opts }),
    });
    return (await res.json()) as { ok: boolean; path?: string; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function pruneStale(
  workspace?: string,
  minAgeMs = 3000,
): Promise<{ ok: boolean; pruned?: number; error?: string }> {
  try {
    const res = await fetch("/api/screens/prune-stale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        minAgeMs,
        ...(workspace ? { workspace } : {}),
      }),
    });
    return (await res.json()) as { ok: boolean; pruned?: number; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function focusTerminalTarget(
  workspaceId: string,
  surfaceId?: string,
  provider: TerminalProviderId = "cmux",
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch("/api/terminal/focus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider,
        workspaceId,
        ...(surfaceId ? { surfaceId, panelId: surfaceId } : {}),
      }),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export const focusCmuxTarget = focusTerminalTarget;

export async function focusScreenTerminal(
  screenId: string,
): Promise<{ ok: boolean; provider?: TerminalProviderId; error?: string; command?: string }> {
  try {
    const res = await fetch(`/api/screens/${encodeURIComponent(screenId)}/focus-terminal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    return (await res.json()) as { ok: boolean; provider?: TerminalProviderId; error?: string; command?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export const focusCmux = focusScreenTerminal;

export async function executeScreen(
  screenId: string,
  payload: ExecuteScreenPayload,
): Promise<ExecuteScreenResult> {
  try {
    const res = await fetch(`/api/screens/${encodeURIComponent(screenId)}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return (await res.json()) as ExecuteScreenResult;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export interface SuggestedSkill {
  name: string;
  description: string;
  source: string;
}

export async function fetchSkillSuggestions(
  query: string,
  repoPath?: string,
  mode: "research" | "review" = "research",
): Promise<{ ok: boolean; suggested?: SuggestedSkill[]; all?: SuggestedSkill[]; error?: string }> {
  try {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (repoPath) params.set("repoPath", repoPath);
    params.set("mode", mode);
    const res = await fetch(`/api/skills/suggest?${params.toString()}`);
    return (await res.json()) as { ok: boolean; suggested?: SuggestedSkill[]; all?: SuggestedSkill[]; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export interface SkillTarget {
  label: string;
  path: string;
  kind: "project" | "global" | "marketplace" | "custom";
}

export async function fetchSkillTargets(
  repoPath?: string,
): Promise<{ ok: boolean; targets?: SkillTarget[]; error?: string }> {
  try {
    const qs = repoPath ? `?repoPath=${encodeURIComponent(repoPath)}` : "";
    const res = await fetch(`/api/skill-targets${qs}`);
    return (await res.json()) as { ok: boolean; targets?: SkillTarget[]; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function createSkill(payload: {
  name: string;
  description: string;
  targetDir: string;
  body: string;
  screenId?: string;
  itemId?: string;
}): Promise<{ ok: boolean; slug?: string; skillPath?: string; error?: string }> {
  try {
    const res = await fetch("/api/skills/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return (await res.json()) as { ok: boolean; slug?: string; skillPath?: string; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export interface DeferredItem {
  filePath: string;
  title: string;
  workspace: string;
  screenId?: string;
  itemId?: string;
  priority: string;
  deferredAt?: string;
  body: string;
}

export async function fetchDeferredItems(): Promise<{ ok: boolean; items?: DeferredItem[]; error?: string }> {
  try {
    const res = await fetch("/api/deferred");
    return (await res.json()) as { ok: boolean; items?: DeferredItem[]; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function deleteDeferredItem(filePath: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch("/api/deferred/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePath }),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function uploadAttachment(
  file: File,
): Promise<{ ok: boolean; attachment?: AttachmentRef; error?: string }> {
  try {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch("/api/attachments", {
      method: "POST",
      body: form,
    });
    return (await res.json()) as { ok: boolean; attachment?: AttachmentRef; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Upload failed" };
  }
}

export interface SweepCandidate {
  screenId: string;
  workspace: string;
  title: string;
  status: string;
  confidence: "high" | "medium";
  reasons: string[];
  updatedAt: number;
}

export async function fetchSweepDoneCandidates(): Promise<{
  ok: boolean;
  candidates?: SweepCandidate[];
  error?: string;
}> {
  try {
    const res = await fetch("/api/screens/sweep-done", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    return (await res.json()) as {
      ok: boolean;
      candidates?: SweepCandidate[];
      error?: string;
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function requestScreenArtifact(
  screenId: string,
  kind: "diff" | "diagram",
  itemId?: string,
): Promise<{
  ok: boolean;
  dispatched?: "waiter" | TerminalProviderId | "local" | "copied";
  kind?: "diff" | "diagram";
  author?: string;
  screenId?: string;
  workspace?: string;
  prompt?: string;
  error?: string;
}> {
  try {
    const res = await fetch(`/api/screens/${encodeURIComponent(screenId)}/request-artifact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, ...(itemId ? { itemId } : {}) }),
    });
    return (await res.json()) as {
      ok: boolean;
      dispatched?: "waiter" | TerminalProviderId | "local" | "copied";
      kind?: "diff" | "diagram";
      author?: string;
      screenId?: string;
      workspace?: string;
      prompt?: string;
      error?: string;
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function dismissNotification(id: string): Promise<{ ok: boolean }> {
  try {
    const res = await fetch(`/api/notifications/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return (await res.json()) as { ok: boolean };
  } catch {
    return { ok: false };
  }
}

export async function clearAllNotifications(): Promise<{ ok: boolean }> {
  try {
    const res = await fetch("/api/notifications", {
      method: "DELETE",
    });
    return (await res.json()) as { ok: boolean };
  } catch {
    return { ok: false };
  }
}

export async function askItemQuestion(
  screenId: string,
  payload: {
    itemId: string;
    question: string;
    attachments?: AttachmentRef[];
    mode?: "auto" | "waiter" | "standalone";
  },
): Promise<{
  ok: boolean;
  mode?: "waiter" | TerminalProviderId | "standalone";
  replyId?: string;
  author?: string;
  error?: string;
}> {
  try {
    const res = await fetch(`/api/screens/${encodeURIComponent(screenId)}/ask-item`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await res.json() as { ok: boolean; confirmProvider?: string };
    const provider = result.confirmProvider;
    if (res.status !== 409 || (provider !== "claude" && provider !== "codex")) return result;
    const name = provider === "claude" ? "Claude" : "Codex";
    if (!window.confirm(
      `Your original agent is unavailable. Send this question to a new ${name} session?\n\n` +
      `${name} receives your question, name, workspace, item details, thread history and attachment paths. ` +
      "It can read project files and attachments. That content may leave your Mac.\n\nCancel to keep your draft."
    )) return { ok: false, error: "Question canceled. Draft kept." };
    const confirmed = await fetch(`/api/screens/${encodeURIComponent(screenId)}/ask-item`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, mode: "standalone", confirmedProvider: provider }),
    });
    return await confirmed.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function deferItem(
  screenId: string,
  payload: { itemId: string; priority?: string; comment?: string; note?: string },
): Promise<{ ok: boolean; filePath?: string; relativePath?: string; error?: string }> {
  try {
    const res = await fetch(`/api/screens/${encodeURIComponent(screenId)}/defer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return (await res.json()) as { ok: boolean; filePath?: string; relativePath?: string; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export interface PaletteWsCallbacks {
  onReply: (update: ReplyUpdate) => void;
  onState: (state: StateBroadcast) => void;
  onStatus: (status: WsConnectionStatus) => void;
}

export interface ConfigResponse {
  ok: boolean;
  config?: import("../../src/types.ts").UiConfigSnapshot;
  configPath?: string;
  file?: { exists: boolean; valid: boolean; error?: string };
  envOverrides?: { port?: number; telemetryDisabled?: boolean };
  terminals?: { ghostty: boolean; rex: boolean; cmux: boolean };
  requiresRestart?: boolean;
  error?: string;
}

export async function fetchConfig(): Promise<ConfigResponse> {
  try {
    const res = await fetch("/api/config");
    return (await res.json()) as ConfigResponse;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export async function updateConfig(
  patch: Partial<{
    userName: string;
    extraSkillDirs: string[];
    port: number;
    standaloneQA: boolean;
    telemetry: boolean;
    openBehavior: "ask" | "always" | "manual";
    linearWorkspace: string | null;
    features: Partial<import("../../src/types.ts").UiConfigSnapshot["features"]>;
    views: Partial<import("../../src/types.ts").UiConfigSnapshot["views"]>;
  }>,
): Promise<ConfigResponse> {
  try {
    const res = await fetch("/api/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    return (await res.json()) as ConfigResponse;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export class PaletteWsClient {
  private ws: WebSocket | null = null;
  private workspace = "*";
  private callbacks: PaletteWsCallbacks;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private attempts = 0;
  private closed = false;
  private knownUiBuildHash: string | null = null;

  constructor(callbacks: PaletteWsCallbacks, initialWorkspace = "*") {
    this.callbacks = callbacks;
    this.workspace = initialWorkspace || "*";
  }

  connect(): void {
    this.closed = false;
    this.openSocket();
  }

  disconnect(): void {
    this.closed = true;
    this.clearTimers();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatus("disconnected");
  }

  subscribe(workspace: string): void {
    const next = workspace || "*";
    if (this.workspace === next && this.ws?.readyState === WebSocket.OPEN) return;
    this.workspace = next;
    this.send({ type: "subscribe", workspace: this.workspace });
  }

  sendAnswer(screenId: string, response: ScreenResponse): boolean {
    return this.send({ type: "answer", screenId, response });
  }

  setSound(enabled: boolean): void {
    this.send({ type: "set_sound", soundEnabled: enabled });
  }

  updateScreen(screenId: string, patch: ScreenUpdatePatch): boolean {
    return this.send({ type: "update_screen", screenId, patch });
  }

  bulkUpdate(ids: string[], patch: ScreenUpdatePatch): boolean {
    if (ids.length === 0) return false;
    return this.send({ type: "bulk_update", ids, patch });
  }

  archiveScreen(screenId: string): boolean {
    return this.send({ type: "archive", screenId });
  }

  unarchiveScreen(screenId: string): boolean {
    return this.send({ type: "unarchive", screenId });
  }

  private send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private openSocket(): void {
    if (this.closed) return;
    this.clearTimers();
    this.callbacks.onStatus("connecting");

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws?role=browser&workspace=${encodeURIComponent(this.workspace)}`;

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      this.attempts = 0;
      this.callbacks.onStatus("connected");
      // Server sends initial state snapshot immediately on upgrade using ?workspace=...
      this.pingTimer = window.setInterval(() => {
        this.send({ type: "ping" });
      }, 25_000);
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as Partial<Omit<StateBroadcast, "type">> & { type?: string };
        if (msg.type === "reply") {
          this.callbacks.onReply(msg as ReplyUpdate);
          return;
        }
        if (msg.type === "reload") {
          window.location.reload();
          return;
        }
        if (msg.type === "state") {
          if (typeof msg.uiBuildHash === "string" && msg.uiBuildHash && msg.uiBuildHash !== "unbuilt") {
            if (this.knownUiBuildHash === null) {
              this.knownUiBuildHash = msg.uiBuildHash;
            } else if (this.knownUiBuildHash !== msg.uiBuildHash) {
              window.location.reload();
              return;
            }
          }
          const normalized: StateBroadcast = {
            type: "state",
            version: typeof msg.version === "string" ? msg.version : "2.2.0",
            userName: typeof msg.userName === "string" ? msg.userName : msg.config?.userName,
            config: msg.config,
            uiBuildHash: msg.uiBuildHash,
            screens: Array.isArray(msg.screens) ? msg.screens : [],
            workspaces: Array.isArray(msg.workspaces) ? msg.workspaces : [],
            liveAgents: Array.isArray(msg.liveAgents) ? msg.liveAgents : [],
            notifications: Array.isArray(msg.notifications) ? msg.notifications : [],
            focusId: msg.focusId,
            focusWorkspace: msg.focusWorkspace,
            soundEnabled: typeof msg.soundEnabled === "boolean" ? msg.soundEnabled : true,
            chimeMode: msg.chimeMode,
          };
          if (normalized.chimeMode && normalized.soundEnabled) {
            playChime(normalized.chimeMode);
          }
          this.callbacks.onState(normalized);
        }
      } catch {
        // Ignore malformed frames
      }
    };

    socket.onclose = () => {
      this.clearTimers();
      this.ws = null;
      this.callbacks.onStatus("disconnected");
      if (!this.closed) {
        this.scheduleReconnect();
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    this.attempts += 1;
    const delay = Math.min(8000, 400 * Math.pow(1.6, Math.min(this.attempts, 6)));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }
}
