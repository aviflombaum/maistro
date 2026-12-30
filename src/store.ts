import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { getStateDir } from "./config.ts";
import { classifyBlocks } from "./blocks.ts";
import {
  slugifyWorkspace,
  type ArtifactInput,
  type ArtifactKind,
  type ArtifactRef,
  type AttachmentRef,
  type DecisionEntry,
  type DispatchJobKind,
  type DispatchJobRecord,
  type DispatchJobStatus,
  type ItemExecution,
  type ItemPriority,
  type LinearIssueInput,
  type LinearIssueRef,
  type LinearIssueStateType,
  type NotificationEvent,
  type NotificationKind,
  type PaletteBlock,
  type PaletteSpec,
  type PrInput,
  type PrRef,
  type PrStatus,
  type ScreenProvenance,
  type ScreenRecord,
  type ScreenResponse,
  type ScreenStatus,
  type ScreenUpdatePatch,
  type ThreadMessage,
  type WorkspaceSummary,
} from "./types.ts";

export interface DbConfig {
  path: string;
  persisted: boolean;
  isCanonicalDefault: boolean;
}

export interface CreateScreenInput {
  id?: string;
  workspace?: string;
  repoPath?: string;
  branch?: string;
  tag?: string;
  tags?: string[];
  priority?: ItemPriority;
  artifacts?: ArtifactInput[];
  prs?: PrInput[];
  linearIssues?: LinearIssueInput[];
  provenance?: ScreenProvenance;
  mode: "ask" | "show";
  spec: PaletteSpec;
  createdAt?: number;
}

export interface ListScreensOptions {
  workspace?: string;
  status?: string;
  tag?: string;
  undelivered?: boolean;
  includeArchived?: boolean;
  limit?: number;
  order?: "asc" | "desc";
}

export interface SearchDecisionsOptions {
  workspace?: string;
  q?: string;
  limit?: number;
}

export interface StoreCounts {
  screenCount: number;
  pendingCount: number;
  undeliveredCount: number;
  workspaceCount: number;
  queuedJobCount?: number;
  activeJobCount?: number;
}

interface DispatchJobRow {
  id: string;
  screen_id: string;
  workspace: string;
  kind: string;
  status: string;
  item_ids_json: string;
  prompt: string;
  response_json: string | null;
  target_harness: string | null;
  target_session_id: string | null;
  target_workspace_id: string | null;
  target_surface_id: string | null;
  dispatched_via: string | null;
  lease_expires_at: number | null;
  claimed_by_pid: number | null;
  claimed_by_session: string | null;
  attempts: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  claimed_at: number | null;
  completed_at: number | null;
}

interface ScreenRow {
  id: string;
  workspace: string;
  repo_path: string | null;
  branch: string | null;
  tag: string | null;
  tags_json: string;
  priority: string | null;
  artifacts_json: string;
  prs_json: string;
  linear_issues_json: string;
  starred_items_json: string;
  item_states_json: string;
  item_priorities_json: string;
  item_threads_json: string;
  actionable_overrides_json: string;
  item_attachments_json: string;
  provenance_json: string | null;
  notes: string;
  superseded_by: string | null;
  mode: string;
  status: string;
  title: string;
  spec_json: string;
  response_json: string | null;
  created_at: number;
  updated_at: number;
  answered_at: number | null;
  delivered_at: number | null;
  archived_at: number | null;
}

interface WorkspaceRow {
  slug: string;
  repo_path: string | null;
  last_active_at: number;
  archived_at: number | null;
  screen_count: number;
  pending_count: number;
  undelivered_count: number;
}

interface DecisionRow {
  id: number;
  screen_id: string;
  workspace: string;
  screen_title: string;
  kind: string;
  block_id: string;
  label: string;
  value: string;
  created_at: number;
}

interface LegacyScreen {
  id?: string;
  mode?: "ask" | "show";
  status?: "pending" | "answered" | "shown";
  createdAt?: number;
  spec?: PaletteSpec;
  response?: ScreenResponse;
}

export function resolveDbConfig(_port: number): DbConfig {
  const dbOverride = process.env.MAISTRO_DB_FILE;
  if (dbOverride !== undefined) {
    const trimmed = dbOverride.trim();
    if (!trimmed || trimmed === "none") {
      return { path: ":memory:", persisted: false, isCanonicalDefault: false };
    }
    return { path: trimmed, persisted: true, isCanonicalDefault: false };
  }

  const stateOverride = process.env.MAISTRO_STATE_FILE;
  if (stateOverride !== undefined) {
    const trimmed = stateOverride.trim();
    if (!trimmed || trimmed === "none") {
      return { path: ":memory:", persisted: false, isCanonicalDefault: false };
    }
    const dbPath = trimmed.endsWith(".json") ? `${trimmed.slice(0, -5)}.db` : trimmed;
    return { path: dbPath, persisted: true, isCanonicalDefault: false };
  }

  const stateDirOverride = process.env.MAISTRO_STATE_DIR?.trim();
  if (stateDirOverride) {
    return {
      path: join(stateDirOverride, "palette.db"),
      persisted: true,
      isCanonicalDefault: false,
    };
  }

  return {
    path: join(getStateDir(), "palette.db"),
    persisted: true,
    isCanonicalDefault: true,
  };
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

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

function normalizePriority(raw: unknown): ItemPriority | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "p0" || cleaned === "p1" || cleaned === "p2" || cleaned === "p3") {
    return cleaned;
  }
  return undefined;
}

const CODE_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rb", ".go", ".rs",
  ".sql", ".json", ".yaml", ".yml", ".toml", ".sh", ".zsh", ".bash", ".css",
  ".html", ".svelte", ".vue", ".java", ".kt", ".swift", ".c", ".cpp", ".h",
]);

function inferArtifactKind(pathStr: string): ArtifactKind {
  if (/^https?:\/\//i.test(pathStr)) return "url";
  const lower = pathStr.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".mdx") || lower.endsWith(".markdown")) return "markdown";
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx !== -1 && CODE_EXTS.has(lower.slice(dotIdx))) return "code";
  return "file";
}

function expandArtifactPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return trimmed;
}

function normalizeArtifactInput(item: ArtifactInput, now: number): ArtifactRef | null {
  if (typeof item === "string") {
    const path = expandArtifactPath(item);
    if (!path) return null;
    return {
      id: `art_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      path,
      kind: inferArtifactKind(path),
      createdAt: now,
    };
  }
  if (!item || typeof item !== "object" || typeof item.path !== "string") return null;
  const path = expandArtifactPath(item.path);
  if (!path) return null;
  const ref: ArtifactRef = {
    id:
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : `art_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    path,
    kind:
      item.kind === "markdown" || item.kind === "code" || item.kind === "file" || item.kind === "url"
        ? item.kind
        : inferArtifactKind(path),
    createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : now,
  };
  if (typeof item.title === "string" && item.title.trim()) ref.title = item.title.trim();
  if (typeof item.blockId === "string" && item.blockId.trim()) ref.blockId = item.blockId.trim();
  if (typeof item.addedBy === "string" && item.addedBy.trim()) ref.addedBy = item.addedBy.trim();
  return ref;
}

function mergeArtifacts(existing: readonly ArtifactRef[], incoming: readonly ArtifactInput[], now: number): ArtifactRef[] {
  const out = [...existing];
  for (const raw of incoming) {
    const norm = normalizeArtifactInput(raw, now);
    if (!norm) continue;
    const idx = out.findIndex((a) => a.path === norm.path && (a.blockId ?? "") === (norm.blockId ?? ""));
    if (idx !== -1) {
      out[idx] = {
        ...out[idx]!,
        ...(norm.title ? { title: norm.title } : {}),
        ...(norm.addedBy ? { addedBy: norm.addedBy } : {}),
        kind: norm.kind ?? out[idx]!.kind,
      };
    } else {
      out.push(norm);
    }
  }
  return out;
}

const VALID_PR_STATUSES = new Set<PrStatus>(["open", "draft", "merged", "closed"]);

function parsePrUrlMeta(url: string): { repo?: string; number?: number } {
  try {
    const u = new URL(url);
    const gh = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/i.exec(u.pathname);
    if (gh) {
      return { repo: `${gh[1]}/${gh[2]}`, number: Number(gh[3]) };
    }
    const gl = /^\/(.+?)\/-\/merge_requests\/(\d+)(?:\/|$)/i.exec(u.pathname);
    if (gl) {
      return { repo: gl[1], number: Number(gl[2]) };
    }
  } catch {
    // custom URL
  }
  return {};
}

function normalizePrInput(item: PrInput, now: number): PrRef | null {
  if (typeof item === "string") {
    const url = item.trim();
    if (!url || !/^https?:\/\//i.test(url)) return null;
    const meta = parsePrUrlMeta(url);
    return {
      id: `pr_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      url,
      ...(meta.number ? { number: meta.number } : {}),
      ...(meta.repo ? { repo: meta.repo } : {}),
      status: "open",
      createdAt: now,
    };
  }
  if (!item || typeof item !== "object" || typeof item.url !== "string") return null;
  const url = item.url.trim();
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const meta = parsePrUrlMeta(url);
  const status = typeof item.status === "string" && VALID_PR_STATUSES.has(item.status as PrStatus)
    ? (item.status as PrStatus)
    : "open";
  const ref: PrRef = {
    id:
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : `pr_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    url,
    status,
    createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : now,
  };
  const num = typeof item.number === "number" && Number.isFinite(item.number) ? item.number : meta.number;
  if (num) ref.number = num;
  const repo = typeof item.repo === "string" && item.repo.trim() ? item.repo.trim() : meta.repo;
  if (repo) ref.repo = repo;
  if (typeof item.title === "string" && item.title.trim()) ref.title = item.title.trim();
  if (typeof item.blockId === "string" && item.blockId.trim()) ref.blockId = item.blockId.trim();
  if (typeof item.addedBy === "string" && item.addedBy.trim()) ref.addedBy = item.addedBy.trim();
  return ref;
}

function mergePrs(existing: readonly PrRef[], incoming: readonly PrInput[], now: number): PrRef[] {
  const out = [...existing];
  for (const raw of incoming) {
    const norm = normalizePrInput(raw, now);
    if (!norm) continue;
    const idx = out.findIndex((p) => p.url === norm.url && (p.blockId ?? "") === (norm.blockId ?? ""));
    if (idx !== -1) {
      out[idx] = {
        ...out[idx]!,
        ...(norm.title ? { title: norm.title } : {}),
        ...(norm.status ? { status: norm.status } : {}),
        ...(norm.number ? { number: norm.number } : {}),
        ...(norm.repo ? { repo: norm.repo } : {}),
        ...(norm.addedBy ? { addedBy: norm.addedBy } : {}),
      };
    } else {
      out.push(norm);
    }
  }
  return out;
}

const VALID_LINEAR_STATE_TYPES = new Set<LinearIssueStateType>([
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);

export function parseLinearUrlMeta(raw: string): { identifier?: string; url?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const isUrl = /^https?:\/\//i.test(trimmed);
  const keyMatch = /([A-Za-z][A-Za-z0-9]+-\d+)/.exec(trimmed);
  const identifier = keyMatch?.[1]?.toUpperCase();
  return {
    ...(identifier ? { identifier } : {}),
    ...(isUrl ? { url: trimmed } : {}),
  };
}

function normalizeLinearIssueInput(item: LinearIssueInput, now: number): LinearIssueRef | null {
  if (typeof item === "string") {
    const meta = parseLinearUrlMeta(item);
    if (!meta.identifier && !meta.url) return null;
    return {
      id: `lin_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      identifier: meta.identifier ?? meta.url!,
      ...(meta.url ? { url: meta.url } : {}),
      createdAt: now,
    };
  }
  if (!item || typeof item !== "object") return null;
  const rawUrl = typeof item.url === "string" ? item.url.trim() : "";
  const urlMeta = rawUrl ? parseLinearUrlMeta(rawUrl) : {};
  const rawId = typeof item.identifier === "string" ? item.identifier.trim() : "";
  const idMeta = rawId ? parseLinearUrlMeta(rawId) : {};
  const identifier = idMeta.identifier ?? urlMeta.identifier ?? (rawId ? rawId.toUpperCase() : undefined);
  const url = urlMeta.url ?? idMeta.url;
  if (!identifier && !url) return null;

  const ref: LinearIssueRef = {
    id:
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : `lin_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    identifier: identifier ?? url!,
    createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : now,
  };
  if (url) ref.url = url;
  if (typeof item.title === "string" && item.title.trim()) ref.title = item.title.trim();
  if (typeof item.state === "string" && item.state.trim()) ref.state = item.state.trim();
  if (typeof item.stateType === "string" && VALID_LINEAR_STATE_TYPES.has(item.stateType as LinearIssueStateType)) {
    ref.stateType = item.stateType as LinearIssueStateType;
  }
  if (typeof item.priority === "number" && Number.isFinite(item.priority)) {
    ref.priority = item.priority;
  }
  if (typeof item.parentIdentifier === "string" && item.parentIdentifier.trim()) {
    const parentMeta = parseLinearUrlMeta(item.parentIdentifier);
    ref.parentIdentifier = parentMeta.identifier ?? item.parentIdentifier.trim().toUpperCase();
  }
  if (typeof item.blockId === "string" && item.blockId.trim()) ref.blockId = item.blockId.trim();
  if (typeof item.addedBy === "string" && item.addedBy.trim()) ref.addedBy = item.addedBy.trim();
  return ref;
}

export function mergeLinearIssues(
  existing: readonly LinearIssueRef[],
  incoming: readonly LinearIssueInput[],
  now = Date.now(),
): LinearIssueRef[] {
  const out = [...existing];
  const dedupKey = (x: Pick<LinearIssueRef, "identifier" | "url" | "blockId">) =>
    `${(x.identifier || "").toUpperCase() || x.url || ""}\0${x.blockId ?? ""}`;
  for (const raw of incoming) {
    const norm = normalizeLinearIssueInput(raw, now);
    if (!norm) continue;
    const key = dedupKey(norm);
    const idx = out.findIndex((item) => dedupKey(item) === key);
    if (idx !== -1) {
      out[idx] = {
        ...out[idx]!,
        ...(norm.url ? { url: norm.url } : {}),
        ...(norm.title ? { title: norm.title } : {}),
        ...(norm.state ? { state: norm.state } : {}),
        ...(norm.stateType ? { stateType: norm.stateType } : {}),
        ...(norm.priority !== undefined ? { priority: norm.priority } : {}),
        ...(norm.parentIdentifier ? { parentIdentifier: norm.parentIdentifier } : {}),
        ...(norm.addedBy ? { addedBy: norm.addedBy } : {}),
      };
    } else {
      out.push(norm);
    }
  }
  return out;
}

export function normalizeLinearIssues(
  inputs: readonly LinearIssueInput[],
  fallbackNow = Date.now(),
): LinearIssueRef[] {
  return mergeLinearIssues([], inputs, fallbackNow);
}

function normalizeStatus(raw: string): ScreenStatus {
  return VALID_STATUSES.has(raw as ScreenStatus) ? (raw as ScreenStatus) : "pending";
}

function normalizeTags(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function normalizeStarredItems(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function normalizeProvenance(raw: ScreenProvenance | undefined): ScreenProvenance | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: ScreenProvenance = {};
  const stringKeys: Array<Exclude<keyof ScreenProvenance, "terminal">> = [
    "cwd",
    "harness",
    "model",
    "effort",
    "sessionId",
    "terminalWorkspaceId",
    "terminalWorkspaceName",
    "terminalTabId",
    "terminalSurfaceId",
    "cmuxWorkspaceId",
    "cmuxWorkspaceName",
    "cmuxTabId",
    "cmuxPanelId",
    "cmuxSurfaceId",
  ];
  let hasAny = false;
  if (raw.terminal === "cmux" || raw.terminal === "ghostty" || raw.terminal === "rex") {
    out.terminal = raw.terminal;
    hasAny = true;
  }
  for (const k of stringKeys) {
    const val = raw[k];
    if (typeof val === "string" && val.trim()) {
      out[k] = val.trim();
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function mapScreenRow(row: ScreenRow): ScreenRecord {
  const spec = parseJsonSafe<PaletteSpec>(row.spec_json, { title: row.title });
  const title =
    row.title?.trim() ||
    (typeof spec.title === "string" && spec.title.trim()) ||
    "Untitled Palette";
  const parsedTags = parseJsonSafe<unknown>(row.tags_json, []);
  const tags = Array.isArray(parsedTags)
    ? normalizeTags(parsedTags.filter((t): t is string => typeof t === "string"))
    : [];
  const parsedStarred = parseJsonSafe<unknown>(row.starred_items_json, []);
  const starredItems = Array.isArray(parsedStarred)
    ? normalizeStarredItems(parsedStarred.filter((s): s is string => typeof s === "string"))
    : [];
  const parsedItemStates = parseJsonSafe<Record<string, ItemExecution> | null>(row.item_states_json, null);
  const parsedItemPriorities = parseJsonSafe<Record<string, ItemPriority> | null>(row.item_priorities_json, null);
  const parsedItemThreads = parseJsonSafe<Record<string, ThreadMessage[]> | null>(row.item_threads_json, null);
  const parsedActionableOverrides = parseJsonSafe<Record<string, boolean> | null>(
    row.actionable_overrides_json,
    null,
  );
  const parsedItemAttachments = parseJsonSafe<Record<string, AttachmentRef[]> | null>(
    row.item_attachments_json,
    null,
  );
  const parsedArtifacts = parseJsonSafe<unknown>(row.artifacts_json, []);
  const artifacts = Array.isArray(parsedArtifacts)
    ? parsedArtifacts.filter(
        (a): a is ArtifactRef => Boolean(a && typeof a === "object" && typeof (a as ArtifactRef).path === "string"),
      )
    : [];
  const parsedPrs = parseJsonSafe<unknown>(row.prs_json, []);
  const prs = Array.isArray(parsedPrs)
    ? parsedPrs.filter(
        (p): p is PrRef => Boolean(p && typeof p === "object" && typeof (p as PrRef).url === "string"),
      )
    : [];
  const parsedLinear = parseJsonSafe<unknown>(row.linear_issues_json, []);
  const linearIssues = Array.isArray(parsedLinear)
    ? parsedLinear.filter(
        (l): l is LinearIssueRef =>
          Boolean(l && typeof l === "object" && typeof (l as LinearIssueRef).identifier === "string"),
      )
    : [];
  const priority = normalizePriority(row.priority);

  const record: ScreenRecord = {
    id: row.id,
    workspace: row.workspace,
    title,
    tags,
    starredItems,
    notes: typeof row.notes === "string" ? row.notes : "",
    mode: row.mode === "show" ? "show" : "ask",
    status: normalizeStatus(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    spec,
  };
  if (priority) {
    record.priority = priority;
  }
  if (artifacts.length > 0) {
    record.artifacts = artifacts;
  }
  if (prs.length > 0) {
    record.prs = prs;
  }
  if (linearIssues.length > 0) {
    record.linearIssues = linearIssues;
  }
  if (parsedItemStates && typeof parsedItemStates === "object" && Object.keys(parsedItemStates).length > 0) {
    record.itemStates = parsedItemStates;
  }
  if (parsedItemPriorities && typeof parsedItemPriorities === "object" && Object.keys(parsedItemPriorities).length > 0) {
    record.itemPriorities = parsedItemPriorities;
  }
  if (parsedItemThreads && typeof parsedItemThreads === "object" && Object.keys(parsedItemThreads).length > 0) {
    record.itemThreads = parsedItemThreads;
  }
  if (
    parsedActionableOverrides &&
    typeof parsedActionableOverrides === "object" &&
    Object.keys(parsedActionableOverrides).length > 0
  ) {
    record.actionableOverrides = parsedActionableOverrides;
  }
  if (
    parsedItemAttachments &&
    typeof parsedItemAttachments === "object" &&
    Object.keys(parsedItemAttachments).length > 0
  ) {
    record.itemAttachments = parsedItemAttachments;
  }
  if (row.superseded_by) record.supersededBy = row.superseded_by;
  if (row.repo_path) record.repoPath = row.repo_path;
  if (row.branch) record.branch = row.branch;
  if (row.tag) record.tag = row.tag;
  if (row.provenance_json) {
    const parsedProv = normalizeProvenance(
      parseJsonSafe<ScreenProvenance | undefined>(row.provenance_json, undefined),
    );
    if (parsedProv) record.provenance = parsedProv;
  }
  if (row.answered_at !== null) record.answeredAt = row.answered_at;
  if (row.delivered_at !== null) record.deliveredAt = row.delivered_at;
  if (row.archived_at !== null) record.archivedAt = row.archived_at;
  if (row.response_json) {
    const parsed = parseJsonSafe<ScreenResponse | undefined>(row.response_json, undefined);
    if (parsed) record.response = parsed;
  }
  return record;
}

function mapDispatchJobRow(row: DispatchJobRow): DispatchJobRecord {
  const kind: DispatchJobKind =
    row.kind === "question" || row.kind === "artifact" ? row.kind : "execute";
  const status: DispatchJobStatus =
    row.status === "leased" ||
    row.status === "poked" ||
    row.status === "running" ||
    row.status === "completed" ||
    row.status === "failed" ||
    row.status === "cancelled"
      ? row.status
      : "queued";
  const itemIds = parseJsonSafe<string[]>(row.item_ids_json, []).filter(
    (x): x is string => typeof x === "string" && x.length > 0,
  );
  const response = row.response_json
    ? parseJsonSafe<ScreenResponse | undefined>(row.response_json, undefined)
    : undefined;
  const dispatchedVia =
    row.dispatched_via === "waiter" ||
    row.dispatched_via === "cmux" ||
    row.dispatched_via === "ghostty" ||
    row.dispatched_via === "rex" ||
    row.dispatched_via === "queued"
      ? row.dispatched_via
      : undefined;

  return {
    id: row.id,
    screenId: row.screen_id,
    workspace: row.workspace,
    kind,
    status,
    itemIds,
    prompt: row.prompt,
    ...(response ? { response } : {}),
    ...(row.target_harness ? { targetHarness: row.target_harness } : {}),
    ...(row.target_session_id ? { targetSessionId: row.target_session_id } : {}),
    ...(row.target_workspace_id ? { targetWorkspaceId: row.target_workspace_id } : {}),
    ...(row.target_surface_id ? { targetSurfaceId: row.target_surface_id } : {}),
    ...(dispatchedVia ? { dispatchedVia } : {}),
    ...(row.lease_expires_at !== null ? { leaseExpiresAt: row.lease_expires_at } : {}),
    ...(row.claimed_by_pid !== null ? { claimedByPid: row.claimed_by_pid } : {}),
    ...(row.claimed_by_session ? { claimedBySession: row.claimed_by_session } : {}),
    attempts: row.attempts,
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.claimed_at !== null ? { claimedAt: row.claimed_at } : {}),
    ...(row.completed_at !== null ? { completedAt: row.completed_at } : {}),
  };
}

function mapDecisionRow(row: DecisionRow): DecisionEntry {
  const kind =
    row.kind === "choice" ||
    row.kind === "checklist" ||
    row.kind === "comment" ||
    row.kind === "line_comment" ||
    row.kind === "note" ||
    row.kind === "screen_note"
      ? row.kind
      : "note";
  return {
    id: row.id,
    screenId: row.screen_id,
    workspace: row.workspace,
    screenTitle: row.screen_title,
    kind,
    blockId: row.block_id,
    label: row.label,
    value: row.value,
    createdAt: row.created_at,
  };
}

function buildBlockMap(spec: PaletteSpec): Map<string, PaletteBlock> {
  const map = new Map<string, PaletteBlock>();
  if (Array.isArray(spec.blocks)) {
    for (const block of spec.blocks) {
      if (block && typeof block === "object" && typeof block.id === "string" && block.id) {
        map.set(block.id, block);
      }
    }
  }
  return map;
}

function formatUtcDate(ts: number): string {
  const d = new Date(ts);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

export class PaletteStore {
  private readonly db: Database;
  readonly dbPath: string;
  readonly persisted: boolean;
  private readonly isCanonicalDefault: boolean;

  constructor(portOrConfig: number | DbConfig) {
    const cfg = typeof portOrConfig === "number" ? resolveDbConfig(portOrConfig) : portOrConfig;
    this.dbPath = cfg.path;
    this.persisted = cfg.persisted;
    this.isCanonicalDefault = cfg.isCanonicalDefault;

    if (this.persisted) {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }

    this.db = new Database(this.dbPath, { create: true });

    if (this.persisted) {
      this.db.run("PRAGMA journal_mode = WAL;");
      // Acknowledged ledger writes must survive loss of the OS cache, including on macOS.
      this.db.run("PRAGMA synchronous = FULL;");
      if (process.platform === "darwin") this.db.run("PRAGMA fullfsync = ON;");
      this.db.run("PRAGMA busy_timeout = 5000;");
    }

    this.initSchema();
    this.maybeMigrateLegacyState();
  }

  sqliteDiagnostics() {
    // These settings are connection-specific. Read them on the writer itself.
    return this.db.query<{
      version: string;
      sourceId: string;
      journalMode: string;
      synchronous: number;
      fullfsync: number;
    }, []>(`
      SELECT sqlite_version() AS version, sqlite_source_id() AS sourceId,
             (SELECT journal_mode FROM pragma_journal_mode) AS journalMode,
             (SELECT synchronous FROM pragma_synchronous) AS synchronous,
             (SELECT fullfsync FROM pragma_fullfsync) AS fullfsync
    `).get();
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        slug TEXT PRIMARY KEY,
        repo_path TEXT,
        last_active_at INTEGER NOT NULL,
        archived_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS screens (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        repo_path TEXT,
        branch TEXT,
        tag TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        priority TEXT,
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        prs_json TEXT NOT NULL DEFAULT '[]',
        linear_issues_json TEXT NOT NULL DEFAULT '[]',
        starred_items_json TEXT NOT NULL DEFAULT '[]',
        provenance_json TEXT,
        notes TEXT NOT NULL DEFAULT '',
        superseded_by TEXT,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        spec_json TEXT NOT NULL,
        response_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT 0,
        answered_at INTEGER,
        delivered_at INTEGER,
        archived_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        screen_id TEXT NOT NULL,
        workspace TEXT NOT NULL,
        screen_title TEXT NOT NULL,
        kind TEXT NOT NULL,
        block_id TEXT NOT NULL,
        label TEXT NOT NULL,
        value TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_screens_workspace_created ON screens(workspace, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_screens_workspace_triage ON screens(workspace, archived_at, status, delivered_at);
      CREATE INDEX IF NOT EXISTS idx_screens_status ON screens(status);
      CREATE INDEX IF NOT EXISTS idx_decisions_workspace_created ON decisions(workspace, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_decisions_screen_id ON decisions(screen_id);

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        screen_id TEXT NOT NULL,
        workspace TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        author TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);

      CREATE TABLE IF NOT EXISTS dispatch_jobs (
        id TEXT PRIMARY KEY,
        screen_id TEXT NOT NULL,
        workspace TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        item_ids_json TEXT NOT NULL DEFAULT '[]',
        prompt TEXT NOT NULL,
        response_json TEXT,
        target_harness TEXT,
        target_session_id TEXT,
        target_workspace_id TEXT,
        target_surface_id TEXT,
        dispatched_via TEXT,
        lease_expires_at INTEGER,
        claimed_by_pid INTEGER,
        claimed_by_session TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        claimed_at INTEGER,
        completed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_dispatch_jobs_status_lease ON dispatch_jobs(status, lease_expires_at, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_dispatch_jobs_screen ON dispatch_jobs(screen_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_dispatch_jobs_target ON dispatch_jobs(target_surface_id, target_session_id, status);
    `);

    const cols = new Set(
      this.db
        .query<{ name: string }, []>("PRAGMA table_info(screens)")
        .all()
        .map((c) => c.name),
    );
    if (!cols.has("tags_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!cols.has("notes")) {
      this.db.run("ALTER TABLE screens ADD COLUMN notes TEXT NOT NULL DEFAULT '';");
    }
    if (!cols.has("superseded_by")) {
      this.db.run("ALTER TABLE screens ADD COLUMN superseded_by TEXT;");
    }
    if (!cols.has("updated_at")) {
      this.db.run("ALTER TABLE screens ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;");
    }
    if (!cols.has("provenance_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN provenance_json TEXT;");
    }
    if (!cols.has("starred_items_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN starred_items_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!cols.has("item_states_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN item_states_json TEXT NOT NULL DEFAULT '{}';");
    }
    if (!cols.has("item_priorities_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN item_priorities_json TEXT NOT NULL DEFAULT '{}';");
    }
    if (!cols.has("item_threads_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN item_threads_json TEXT NOT NULL DEFAULT '{}';");
    }
    if (!cols.has("actionable_overrides_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN actionable_overrides_json TEXT NOT NULL DEFAULT '{}';");
    }
    if (!cols.has("item_attachments_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN item_attachments_json TEXT NOT NULL DEFAULT '{}';");
    }
    if (!cols.has("priority")) {
      this.db.run("ALTER TABLE screens ADD COLUMN priority TEXT;");
    }
    if (!cols.has("artifacts_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN artifacts_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!cols.has("prs_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN prs_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!cols.has("linear_issues_json")) {
      this.db.run("ALTER TABLE screens ADD COLUMN linear_issues_json TEXT NOT NULL DEFAULT '[]';");
    }
    const userVersion =
      this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
    if (userVersion < 1) {
      this.db.run("UPDATE screens SET updated_at = created_at WHERE updated_at = 0;");
      this.db.run("PRAGMA user_version = 1;");
    }
    this.db.run("CREATE INDEX IF NOT EXISTS idx_screens_created ON screens(created_at)");
    this.db.run("CREATE INDEX IF NOT EXISTS idx_screens_updated ON screens(updated_at)");

    this.db.run(`
      CREATE TABLE IF NOT EXISTS screen_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        screen_id TEXT NOT NULL,
        item_id TEXT,
        field TEXT NOT NULL,
        from_value TEXT,
        to_value TEXT,
        actor TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_screen_events_screen ON screen_events(screen_id, created_at DESC);
    `);

    try {
      const existingFts = this.db
        .query<{ sql: string | null }, []>(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'screens_fts'",
        )
        .get();
      if (existingFts) {
        const ftsCols = new Set(
          this.db
            .query<{ name: string }, []>("PRAGMA table_info(screens_fts)")
            .all()
            .map((c) => c.name),
        );
        if (!ftsCols.has("linear_issues")) {
          this.db.run("DROP TABLE screens_fts;");
        }
      }
      this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS screens_fts USING fts5(
          screen_id UNINDEXED,
          title,
          body,
          notes,
          tags,
          prs,
          linear_issues,
          artifacts,
          workspace,
          branch,
          tokenize='porter unicode61'
        );
      `);
      this.backfillFtsIfNeeded();
    } catch {
      // Gracefully skip FTS5 if SQLite build lacks it
    }
  }

  private flattenScreenForFts(screen: ScreenRecord): {
    title: string;
    body: string;
    notes: string;
    tags: string;
    prs: string;
    linear_issues: string;
    artifacts: string;
    workspace: string;
    branch: string;
  } {
    const bodyParts: string[] = [];
    if (screen.spec.subtitle) bodyParts.push(screen.spec.subtitle);
    if (screen.spec.banner) bodyParts.push(screen.spec.banner);
    for (const b of screen.spec.blocks ?? []) {
      if (b.title) bodyParts.push(b.title);
      if (b.summary) bodyParts.push(b.summary);
      if (b.description) bodyParts.push(b.description);
      if ((b.kind === "card" || b.kind === "task") && b.details) bodyParts.push(b.details);
      if (b.kind === "choice") {
        for (const o of b.options) bodyParts.push(o.label, o.hint ?? "");
      }
      if (b.kind === "checklist") {
        for (const it of b.items) bodyParts.push(it.label, it.hint ?? "");
      }
    }
    if (screen.response?.note) bodyParts.push(screen.response.note);
    for (const c of Object.values(screen.response?.comments ?? {})) {
      if (c) bodyParts.push(c);
    }
    return {
      title: screen.title || "",
      body: bodyParts.filter(Boolean).join(" ").slice(0, 16_000),
      notes: screen.notes || "",
      tags: (screen.tags ?? []).join(" "),
      prs: (screen.prs ?? []).map((p) => `${p.title ?? ""} ${p.url} ${p.number ? `#${p.number}` : ""}`).join(" "),
      linear_issues: (screen.linearIssues ?? [])
        .map((l) => `${l.identifier} ${l.title ?? ""} ${l.parentIdentifier ?? ""} ${l.state ?? ""} ${l.url ?? ""}`)
        .join(" "),
      artifacts: (screen.artifacts ?? []).map((a) => `${a.title ?? ""} ${a.path}`).join(" "),
      workspace: screen.workspace || "",
      branch: screen.branch || "",
    };
  }

  private syncScreenFts(screen: ScreenRecord): void {
    try {
      const f = this.flattenScreenForFts(screen);
      this.db.run("DELETE FROM screens_fts WHERE screen_id = ?", [screen.id]);
      this.db.run(
        `INSERT INTO screens_fts (screen_id, title, body, notes, tags, prs, linear_issues, artifacts, workspace, branch)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [screen.id, f.title, f.body, f.notes, f.tags, f.prs, f.linear_issues, f.artifacts, f.workspace, f.branch],
      );
    } catch {}
  }

  private backfillFtsIfNeeded(): void {
    try {
      const ftsCount = this.db.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM screens_fts").get()?.cnt ?? 0;
      const screenCount = this.db.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM screens").get()?.cnt ?? 0;
      if (ftsCount === 0 && screenCount > 0) {
        const rows = this.db.query<ScreenRow, []>("SELECT * FROM screens").all();
        const tx = this.db.transaction(() => {
          for (const row of rows) {
            this.syncScreenFts(mapScreenRow(row));
          }
        });
        tx();
      }
    } catch {}
  }

  private recordEvent(
    screenId: string,
    field: string,
    fromValue: string | null,
    toValue: string | null,
    actor: "user" | "agent" | "system" | "daemon",
    now: number,
    itemId: string | null = null,
  ): void {
    if (fromValue === toValue) return;
    try {
      this.db.run(
        `INSERT INTO screen_events (screen_id, item_id, field, from_value, to_value, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [screenId, itemId, field, fromValue, toValue, actor, now],
      );
    } catch {}
  }

  searchScreens(
    query: string,
    opts?: { workspace?: string; limit?: number; includeArchived?: boolean },
  ): ScreenRecord[] {
    const q = query.trim();
    if (!q) return [];
    const limit = Math.min(Math.max(opts?.limit ?? 25, 1), 100);
    const includeArchived = opts?.includeArchived !== false;
    const ws = opts?.workspace ? slugifyWorkspace(opts.workspace) : null;

    // Build safe FTS5 token prefix query: "foo bar" -> "foo"* "bar"*
    const tokens = q
      .split(/\s+/)
      .map((t) => t.replace(/["'()*^:]/g, "").trim())
      .filter((t) => t.length > 0);

    if (tokens.length > 0) {
      const ftsExpr = tokens.map((t) => `"${t}"*`).join(" ");
      try {
        const params: Array<string | number> = [ftsExpr];
        let sql = `
          SELECT s.* FROM screens_fts f
          JOIN screens s ON s.id = f.screen_id
          WHERE screens_fts MATCH ?
        `;
        if (ws) {
          sql += ` AND s.workspace = ?`;
          params.push(ws);
        }
        if (!includeArchived) {
          sql += ` AND s.archived_at IS NULL`;
        }
        sql += ` ORDER BY bm25(screens_fts, 0.0, 10.0, 2.0, 4.0, 3.0, 3.0, 4.0, 2.0, 2.0, 2.0), s.updated_at DESC LIMIT ?`;
        params.push(limit);
        const rows = this.db.query<ScreenRow, Array<string | number>>(sql).all(...params);
        if (rows.length > 0) return rows.map(mapScreenRow);
      } catch {
        // Fall through to LIKE fallback
      }
    }

    const like = `%${q.toLowerCase()}%`;
    const params: Array<string | number> = [like, like, like, like, like];
    let sql = `
      SELECT * FROM screens
      WHERE (LOWER(title) LIKE ? OR LOWER(notes) LIKE ? OR LOWER(workspace) LIKE ? OR LOWER(spec_json) LIKE ? OR LOWER(linear_issues_json) LIKE ?)
    `;
    if (ws) {
      sql += ` AND workspace = ?`;
      params.push(ws);
    }
    if (!includeArchived) {
      sql += ` AND archived_at IS NULL`;
    }
    sql += ` ORDER BY updated_at DESC LIMIT ?`;
    params.push(limit);
    return this.db.query<ScreenRow, Array<string | number>>(sql).all(...params).map(mapScreenRow);
  }

  private maybeMigrateLegacyState(): void {
    if (!this.isCanonicalDefault) return;
    const legacyPath = join(getStateDir(), "state.json");
    if (!existsSync(legacyPath)) return;

    const countRow = this.db.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM screens").get();
    if (!countRow || countRow.cnt > 0) return;

    try {
      const raw = JSON.parse(readFileSync(legacyPath, "utf8")) as {
        screens?: LegacyScreen[];
        soundEnabled?: boolean;
      };

      const migrate = this.db.transaction(() => {
        if (typeof raw.soundEnabled === "boolean") {
          this.setSoundEnabled(raw.soundEnabled);
        }
        if (!Array.isArray(raw.screens) || raw.screens.length === 0) return;

        let latestAt = Date.now();
        for (const item of raw.screens) {
          if (!item || typeof item !== "object" || !item.id || !item.spec) continue;
          const createdAt = typeof item.createdAt === "number" ? item.createdAt : Date.now();
          if (createdAt > latestAt) latestAt = createdAt;
          const mode: "ask" | "show" = item.mode === "show" ? "show" : "ask";
          const status: "pending" | "answered" | "shown" =
            item.status === "answered" ? "answered" : mode === "show" ? "shown" : "pending";
          const title =
            typeof item.spec.title === "string" && item.spec.title.trim()
              ? item.spec.title.trim()
              : "Untitled Palette";
          const tag = typeof item.spec.tag === "string" ? item.spec.tag.trim() || null : null;
          const tags = normalizeTags(tag ? [tag] : []);
          const answeredAt = status === "answered" ? createdAt : null;

          this.db.run(
            `INSERT OR IGNORE INTO screens
              (id, workspace, repo_path, branch, tag, tags_json, notes, superseded_by, mode, status, title, spec_json, response_json, created_at, updated_at, answered_at, delivered_at, archived_at)
             VALUES (?, ?, NULL, NULL, ?, ?, '', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
            [
              item.id,
              "general",
              tag,
              JSON.stringify(tags),
              mode,
              status,
              title,
              JSON.stringify(item.spec),
              item.response ? JSON.stringify(item.response) : null,
              createdAt,
              createdAt,
              answeredAt,
              answeredAt,
            ],
          );

          if (status === "answered" && item.response) {
            this.insertDecisionRows(item.id, "general", title, item.spec, item.response, createdAt);
          }
        }

        this.db.run(
          `INSERT INTO workspaces (slug, repo_path, last_active_at, archived_at)
           VALUES ('general', NULL, ?, NULL)
           ON CONFLICT(slug) DO UPDATE SET last_active_at = MAX(workspaces.last_active_at, excluded.last_active_at)`,
          [latestAt],
        );
      });

      migrate();
    } catch (err) {
      console.error("[maistro store] failed to migrate legacy state.json:", err);
    }
  }

  close(): void {
    this.db.close();
  }

  getSetting(key: string): string | null {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? row.value : null;
  }

  setSetting(key: string, value: string): void {
    this.db.run(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value],
    );
  }

  getSoundEnabled(): boolean {
    const val = this.getSetting("soundEnabled");
    if (val === null) return true;
    return val !== "false";
  }

  setSoundEnabled(enabled: boolean): void {
    this.setSetting("soundEnabled", enabled ? "true" : "false");
  }

  addNotification(input: {
    kind: NotificationKind;
    screenId: string;
    workspace: string;
    title: string;
    message: string;
    author?: string;
    createdAt?: number;
  }): NotificationEvent {
    const now = input.createdAt ?? Date.now();
    const id = `n_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.db.run(
      `INSERT INTO notifications (id, kind, screen_id, workspace, title, message, author, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.kind, input.screenId, input.workspace, input.title, input.message, input.author ?? null, now],
    );
    // Keep table bounded to latest 60 notifications
    this.db.run(
      `DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY created_at DESC LIMIT 60)`,
    );
    return {
      id,
      kind: input.kind,
      screenId: input.screenId,
      workspace: input.workspace,
      title: input.title,
      message: input.message,
      ...(input.author ? { author: input.author } : {}),
      createdAt: now,
    };
  }

  listNotifications(limit = 40): NotificationEvent[] {
    const rows = this.db
      .query<
        {
          id: string;
          kind: string;
          screen_id: string;
          workspace: string;
          title: string;
          message: string;
          author: string | null;
          created_at: number;
        },
        [number]
      >(`SELECT id, kind, screen_id, workspace, title, message, author, created_at FROM notifications ORDER BY created_at DESC LIMIT ?`)
      .all(limit);
    return rows.map((r) => ({
      id: r.id,
      kind: (r.kind as NotificationKind) || "updated",
      screenId: r.screen_id,
      workspace: r.workspace,
      title: r.title,
      message: r.message,
      ...(r.author ? { author: r.author } : {}),
      createdAt: r.created_at,
    }));
  }

  dismissNotification(id: string): boolean {
    const res = this.db.run(`DELETE FROM notifications WHERE id = ?`, [id]);
    return res.changes > 0;
  }

  clearNotifications(): number {
    const res = this.db.run(`DELETE FROM notifications`);
    return res.changes;
  }

  createScreen(input: CreateScreenInput): ScreenRecord {
    const workspace = slugifyWorkspace(
      input.workspace ?? (typeof input.spec.workspace === "string" ? input.spec.workspace : undefined),
    );
    const id = input.id ?? `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const now = input.createdAt ?? Date.now();
    const mode: "ask" | "show" = input.mode === "show" ? "show" : "ask";
    const status: "pending" | "shown" = mode === "show" ? "shown" : "pending";
    const rawTitle = String(input.spec.title || "Untitled Palette").trim();
    const title = rawTitle || "Untitled Palette";
    const repoPath = input.repoPath?.trim() || null;
    const branch = input.branch?.trim() || null;
    const tag = (input.tag ?? (typeof input.spec.tag === "string" ? input.spec.tag : undefined))?.trim() || null;
    const tags = normalizeTags([
      ...(Array.isArray(input.tags) ? input.tags : []),
      ...(tag ? [tag] : []),
    ]);
    const provenance = normalizeProvenance(input.provenance);
    const provenanceJson = provenance ? JSON.stringify(provenance) : null;
    const priority = normalizePriority(input.priority ?? input.spec.priority) ?? null;
    const rawArtifacts: ArtifactInput[] = [
      ...(Array.isArray(input.spec.artifacts) ? input.spec.artifacts : []),
      ...(Array.isArray(input.artifacts) ? input.artifacts : []),
    ];
    const artifacts = rawArtifacts.length > 0 ? mergeArtifacts([], rawArtifacts, now) : [];
    const rawPrs: PrInput[] = [
      ...(Array.isArray(input.spec.prs) ? input.spec.prs : []),
      ...(Array.isArray(input.prs) ? input.prs : []),
    ];
    const prs = rawPrs.length > 0 ? mergePrs([], rawPrs, now) : [];
    const rawLinearIssues: LinearIssueInput[] = [
      ...(Array.isArray(input.spec.linearIssues) ? input.spec.linearIssues : []),
      ...(Array.isArray(input.linearIssues) ? input.linearIssues : []),
    ];
    if (Array.isArray(input.spec.blocks)) {
      const attachBlockId = (entry: LinearIssueInput, blockId: string): LinearIssueInput =>
        typeof entry === "string"
          ? { ...parseLinearUrlMeta(entry), blockId }
          : { ...entry, blockId: entry.blockId || blockId };
      for (const block of input.spec.blocks) {
        if (!block || typeof block !== "object" || typeof block.id !== "string" || !block.id) continue;
        if (block.linearIssue !== undefined) {
          rawLinearIssues.push(attachBlockId(block.linearIssue, block.id));
        }
        if (Array.isArray(block.linearIssues)) {
          for (const entry of block.linearIssues) {
            rawLinearIssues.push(attachBlockId(entry, block.id));
          }
        }
      }
    }
    const linearIssues = rawLinearIssues.length > 0 ? normalizeLinearIssues(rawLinearIssues, now) : [];

    const tx = this.db.transaction(() => {
      this.db.run(
        `INSERT INTO workspaces (slug, repo_path, last_active_at, archived_at)
         VALUES (?, ?, ?, NULL)
         ON CONFLICT(slug) DO UPDATE SET
           repo_path = COALESCE(excluded.repo_path, workspaces.repo_path),
           last_active_at = MAX(workspaces.last_active_at, excluded.last_active_at),
           archived_at = NULL`,
        [workspace, repoPath, now],
      );

      this.db.run(
        `INSERT INTO screens
          (id, workspace, repo_path, branch, tag, tags_json, priority, artifacts_json, prs_json, linear_issues_json, starred_items_json, provenance_json, notes, superseded_by, mode, status, title, spec_json, response_json, created_at, updated_at, answered_at, delivered_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, '', NULL, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL)`,
        [
          id,
          workspace,
          repoPath,
          branch,
          tag,
          JSON.stringify(tags),
          priority,
          JSON.stringify(artifacts),
          JSON.stringify(prs),
          JSON.stringify(linearIssues),
          provenanceJson,
          mode,
          status,
          title,
          JSON.stringify(input.spec),
          now,
          now,
        ],
      );
    });
    tx();

    const record: ScreenRecord = {
      id,
      workspace,
      title,
      tags,
      starredItems: [],
      notes: "",
      mode,
      status,
      createdAt: now,
      updatedAt: now,
      spec: input.spec,
    };
    if (priority) record.priority = priority;
    if (artifacts.length > 0) record.artifacts = artifacts;
    if (prs.length > 0) record.prs = prs;
    if (linearIssues.length > 0) record.linearIssues = linearIssues;
    if (repoPath) record.repoPath = repoPath;
    if (branch) record.branch = branch;
    if (tag) record.tag = tag;
    if (provenance) record.provenance = provenance;
    this.syncScreenFts(record);
    this.recordEvent(id, "status", null, status, "agent", now);
    return record;
  }

  private insertDecisionRows(
    screenId: string,
    workspace: string,
    screenTitle: string,
    spec: PaletteSpec,
    response: ScreenResponse,
    createdAt: number,
  ): void {
    const blockMap = buildBlockMap(spec);
    const insertStmt = this.db.prepare(
      `INSERT INTO decisions (screen_id, workspace, screen_title, kind, block_id, label, value, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    if (response.decisions && typeof response.decisions === "object") {
      for (const [blockId, val] of Object.entries(response.decisions)) {
        if (val === null || val === undefined) continue;
        const formatted = Array.isArray(val) ? val.filter(Boolean).join(", ") : String(val).trim();
        if (!formatted) continue;
        const block = blockMap.get(blockId);
        const label = block?.title?.trim() || blockId;
        insertStmt.run(screenId, workspace, screenTitle, "choice", blockId, label, formatted, createdAt);
      }
    }

    if (response.checklists && typeof response.checklists === "object") {
      for (const [blockId, items] of Object.entries(response.checklists)) {
        if (!Array.isArray(items) || items.length === 0) continue;
        const formatted = items.filter(Boolean).join(", ");
        if (!formatted) continue;
        const block = blockMap.get(blockId);
        const label = block?.title?.trim() || blockId;
        insertStmt.run(screenId, workspace, screenTitle, "checklist", blockId, label, formatted, createdAt);
      }
    }

    if (response.comments && typeof response.comments === "object") {
      for (const [key, rawText] of Object.entries(response.comments)) {
        const text = typeof rawText === "string" ? rawText.trim() : "";
        if (!text) continue;
        const isLineComment = key.includes(":L");
        const kind = isLineComment ? "line_comment" : "comment";
        const baseBlockId = isLineComment ? key.split(":L")[0] || key : key;
        const blockTitle = blockMap.get(baseBlockId)?.title?.trim();
        const label = isLineComment ? (blockTitle ? `${blockTitle} (${key})` : key) : blockTitle || key;
        insertStmt.run(screenId, workspace, screenTitle, kind, key, label, text, createdAt);
      }
    }

    const note = typeof response.note === "string" ? response.note.trim() : "";
    if (note) {
      insertStmt.run(screenId, workspace, screenTitle, "note", "_note", "General Note", note, createdAt);
    }
  }

  answerScreen(screenId: string, response: ScreenResponse): ScreenRecord | null {
    const existing = this.getScreen(screenId);
    if (!existing || existing.status === "answered") return null;

    const now = Date.now();
    const title = existing.title || "Untitled Palette";

    const tx = this.db.transaction(() => {
      this.db.run(
        `UPDATE screens
         SET status = 'answered', answered_at = ?, updated_at = ?, response_json = ?
         WHERE id = ?`,
        [now, now, JSON.stringify(response), screenId],
      );

      this.db.run(
        `UPDATE workspaces SET last_active_at = MAX(last_active_at, ?) WHERE slug = ?`,
        [now, existing.workspace],
      );

      this.db.run(`DELETE FROM decisions WHERE screen_id = ? AND kind != 'screen_note'`, [screenId]);
      this.insertDecisionRows(screenId, existing.workspace, title, existing.spec, response, now);
    });
    tx();

    return this.getScreen(screenId);
  }

  recordExecution(screenId: string, response: ScreenResponse): ScreenRecord | null {
    const existing = this.getScreen(screenId);
    if (!existing) return null;

    const now = Date.now();
    const prevComments = { ...(existing.response?.comments ?? {}) };
    if (response.action === "execute_selected" && Array.isArray(response.selectedItems) && response.selectedItems.length > 0) {
      const selectedSet = new Set(response.selectedItems);
      for (const key of Object.keys(prevComments)) {
        const baseId = key.split(":L")[0]!;
        if (selectedSet.has(key) || selectedSet.has(baseId)) {
          delete prevComments[key];
        }
      }
    } else if (response.action === "execute" || response.action === "submit") {
      for (const key of Object.keys(prevComments)) {
        delete prevComments[key];
      }
    }
    const mergedComments: Record<string, string> = { ...prevComments };
    for (const [k, v] of Object.entries(response.comments ?? {})) {
      if (typeof v === "string" && v.trim()) {
        mergedComments[k] = v;
      } else {
        delete mergedComments[k];
      }
    }

    const merged: ScreenResponse = {
      action: response.action,
      selectedItems: response.selectedItems,
      starredItems: response.starredItems ?? existing.starredItems,
      decisions: { ...(existing.response?.decisions ?? {}), ...(response.decisions ?? {}) },
      checklists: { ...(existing.response?.checklists ?? {}), ...(response.checklists ?? {}) },
      comments: mergedComments,
      note: response.note?.trim() ? response.note.trim() : (existing.response?.note ?? ""),
    };

    this.db.run(
      `UPDATE screens SET response_json = ?, updated_at = ? WHERE id = ?`,
      [JSON.stringify(merged), now, screenId],
    );
    return this.getScreen(screenId);
  }

  appendThreadMessage(screenId: string, itemId: string, msg: ThreadMessage): ScreenRecord | null {
    const existing = this.getScreen(screenId);
    if (!existing) return null;
    const threads: Record<string, ThreadMessage[]> = { ...(existing.itemThreads ?? {}) };
    const list = [...(threads[itemId] ?? []), msg];
    threads[itemId] = list;
    const now = Date.now();
    this.db.run(`UPDATE screens SET item_threads_json = ?, updated_at = ? WHERE id = ?`, [
      JSON.stringify(threads),
      now,
      screenId,
    ]);
    return this.getScreen(screenId);
  }

  upsertThreadReply(
    screenId: string,
    itemId: string,
    messageId: string,
    text: string,
    streaming: boolean,
    author = "agent",
  ): ScreenRecord | null {
    const existing = this.getScreen(screenId);
    if (!existing) return null;
    const threads: Record<string, ThreadMessage[]> = { ...(existing.itemThreads ?? {}) };
    const list = [...(threads[itemId] ?? [])];
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx !== -1) {
      list[idx] = { ...list[idx]!, text, streaming };
    } else {
      list.push({ id: messageId, role: "agent", text, author, streaming, createdAt: Date.now() });
    }
    threads[itemId] = list;
    const now = Date.now();
    this.db.run(`UPDATE screens SET item_threads_json = ?, updated_at = ? WHERE id = ?`, [
      JSON.stringify(threads),
      now,
      screenId,
    ]);
    return this.getScreen(screenId);
  }

  markDelivered(screenId: string): boolean {
    const result = this.db.run(
      `UPDATE screens SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ?`,
      [Date.now(), screenId],
    );
    return result.changes > 0;
  }

  setArchived(screenId: string, archived: boolean): ScreenRecord | null {
    const now = Date.now();
    const result = this.db.run(`UPDATE screens SET archived_at = ?, updated_at = ? WHERE id = ?`, [
      archived ? now : null,
      now,
      screenId,
    ]);
    if (result.changes === 0) return null;
    return this.getScreen(screenId);
  }

  private applyUpdateScreen(
    id: string,
    patch: ScreenUpdatePatch,
    now: number,
    actor: "user" | "agent" | "system" = "user",
  ): ScreenRecord | null {
    const existing = this.getScreen(id);
    if (!existing) return null;

    const nextTitle =
      typeof patch.title === "string" && patch.title.trim() ? patch.title.trim() : existing.title;
    const nextWorkspace =
      typeof patch.workspace === "string" ? slugifyWorkspace(patch.workspace) : existing.workspace;

    let nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : [...existing.tags];
    if (Array.isArray(patch.addTags) && patch.addTags.length > 0) {
      nextTags = normalizeTags([...nextTags, ...patch.addTags]);
    }
    if (Array.isArray(patch.removeTags) && patch.removeTags.length > 0) {
      const toRemove = new Set(normalizeTags(patch.removeTags));
      nextTags = nextTags.filter((t) => !toRemove.has(t));
    }

    let nextPriority: ItemPriority | null = existing.priority ?? null;
    if (patch.priority === null || (typeof patch.priority === "string" && !patch.priority.trim())) {
      nextPriority = null;
    } else if (patch.priority !== undefined) {
      const parsedPrio = normalizePriority(patch.priority);
      if (parsedPrio) nextPriority = parsedPrio;
    }

    let nextArtifacts: ArtifactRef[] = [...(existing.artifacts ?? [])];
    if (patch.artifacts === null) {
      nextArtifacts = [];
    } else if (Array.isArray(patch.artifacts)) {
      nextArtifacts = mergeArtifacts([], patch.artifacts, now);
    }
    if (Array.isArray(patch.addArtifacts) && patch.addArtifacts.length > 0) {
      nextArtifacts = mergeArtifacts(nextArtifacts, patch.addArtifacts, now);
    }
    if (Array.isArray(patch.removeArtifactIds) && patch.removeArtifactIds.length > 0) {
      const toRemove = new Set(patch.removeArtifactIds.map((x) => expandArtifactPath(x)));
      const rawRemove = new Set(patch.removeArtifactIds);
      nextArtifacts = nextArtifacts.filter((a) => !rawRemove.has(a.id) && !toRemove.has(a.path));
    }

    let nextPrs: PrRef[] = [...(existing.prs ?? [])];
    if (patch.prs === null) {
      nextPrs = [];
    } else if (Array.isArray(patch.prs)) {
      nextPrs = mergePrs([], patch.prs, now);
    }
    if (Array.isArray(patch.addPrs) && patch.addPrs.length > 0) {
      nextPrs = mergePrs(nextPrs, patch.addPrs, now);
    }
    if (Array.isArray(patch.removePrIds) && patch.removePrIds.length > 0) {
      const toRemove = new Set(patch.removePrIds.map((x) => x.trim()));
      nextPrs = nextPrs.filter((p) => !toRemove.has(p.id) && !toRemove.has(p.url));
    }

    let nextLinearIssues: LinearIssueRef[] = [...(existing.linearIssues ?? [])];
    if (patch.linearIssues === null) {
      nextLinearIssues = [];
    } else if (Array.isArray(patch.linearIssues)) {
      nextLinearIssues = normalizeLinearIssues(patch.linearIssues, now);
    }
    if (Array.isArray(patch.addLinearIssues) && patch.addLinearIssues.length > 0) {
      nextLinearIssues = mergeLinearIssues(nextLinearIssues, patch.addLinearIssues, now);
    }
    if (Array.isArray(patch.removeLinearIssueIds) && patch.removeLinearIssueIds.length > 0) {
      const rawRemove = new Set(patch.removeLinearIssueIds.map((x) => x.trim()));
      const upperRemove = new Set(
        patch.removeLinearIssueIds.map((x) => {
          const meta = parseLinearUrlMeta(x);
          return (meta.identifier ?? x.trim()).toUpperCase();
        }),
      );
      nextLinearIssues = nextLinearIssues.filter(
        (l) =>
          !rawRemove.has(l.id) &&
          !upperRemove.has(l.identifier.toUpperCase()) &&
          !(l.url && rawRemove.has(l.url)),
      );
    }

    const nextStarredItems =
      patch.starredItems !== undefined
        ? normalizeStarredItems(patch.starredItems)
        : [...existing.starredItems];

    const nextItemStates: Record<string, ItemExecution> = { ...(existing.itemStates ?? {}) };
    if (patch.itemStates && typeof patch.itemStates === "object") {
      for (const [k, v] of Object.entries(patch.itemStates)) {
        if (v === null) {
          delete nextItemStates[k];
        } else if (v && typeof v === "object") {
          nextItemStates[k] = v;
        }
      }
    }

    const nextItemPriorities: Record<string, ItemPriority> = { ...(existing.itemPriorities ?? {}) };
    if (patch.itemPriorities && typeof patch.itemPriorities === "object") {
      for (const [k, v] of Object.entries(patch.itemPriorities)) {
        if (v === null) {
          delete nextItemPriorities[k];
        } else if (v === "p0" || v === "p1" || v === "p2" || v === "p3") {
          nextItemPriorities[k] = v;
        }
      }
    }

    const nextActionableOverrides: Record<string, boolean> = { ...(existing.actionableOverrides ?? {}) };
    if (patch.actionableOverrides && typeof patch.actionableOverrides === "object") {
      for (const [k, v] of Object.entries(patch.actionableOverrides)) {
        if (v === null) {
          delete nextActionableOverrides[k];
        } else if (typeof v === "boolean") {
          nextActionableOverrides[k] = v;
        }
      }
    }

    const nextItemAttachments: Record<string, AttachmentRef[]> = { ...(existing.itemAttachments ?? {}) };
    if (patch.itemAttachments && typeof patch.itemAttachments === "object") {
      for (const [k, v] of Object.entries(patch.itemAttachments)) {
        if (v === null || (Array.isArray(v) && v.length === 0)) {
          delete nextItemAttachments[k];
        } else if (Array.isArray(v)) {
          nextItemAttachments[k] = v;
        }
      }
    }

    let nextStatus =
      typeof patch.status === "string" && VALID_STATUSES.has(patch.status)
        ? patch.status
        : existing.status;

    // When a screen is explicitly marked "done", close out any lingering
    // running/queued/review item states so it doesn't stay stuck in In Progress.
    if (patch.status === "done") {
      const explicitKeys = new Set(
        patch.itemStates && typeof patch.itemStates === "object" ? Object.keys(patch.itemStates) : [],
      );
      for (const [k, st] of Object.entries(nextItemStates)) {
        if (explicitKeys.has(k)) continue;
        if (st.state === "running" || st.state === "queued" || st.state === "review") {
          nextItemStates[k] = { ...st, state: "done", updatedAt: now };
        }
      }
    }

    // Auto-promote screen stage when tracked blocks transition:
    // - all done/deferred -> "done"
    // - all review/done/deferred with at least one in "review" -> "review"
    // - reopen back out of "done"/"review" if an item is reopened
    if (patch.itemStates && typeof patch.itemStates === "object" && patch.status === undefined) {
      const blocks = Array.isArray(existing.spec.blocks) ? (existing.spec.blocks as PaletteBlock[]) : [];
      const { tracked } = classifyBlocks(blocks, nextActionableOverrides);
      if (tracked.length > 0) {
        const allDeferred = tracked.every((b) => nextItemStates[b.id]?.state === "deferred");
        const allDoneOrDeferred = tracked.every((b) => {
          const st = nextItemStates[b.id]?.state;
          return st === "done" || st === "deferred";
        });
        const hadReviewBefore = tracked.some((b) => existing.itemStates?.[b.id]?.state === "review");
        const hasReview = tracked.some((b) => nextItemStates[b.id]?.state === "review");
        const allResolvedOrReview = tracked.every((b) => {
          const st = nextItemStates[b.id]?.state;
          return st === "review" || st === "done" || st === "deferred";
        });
        if (allDeferred && nextStatus !== "superseded" && nextStatus !== "dismissed") {
          nextStatus = "deferred";
        } else if (allDoneOrDeferred && nextStatus !== "superseded" && nextStatus !== "dismissed") {
          nextStatus = "done";
        } else if (
          hasReview &&
          allResolvedOrReview &&
          nextStatus !== "superseded" &&
          nextStatus !== "dismissed"
        ) {
          nextStatus = "review";
        } else if (nextStatus === "done" && !allDoneOrDeferred) {
          nextStatus = hasReview ? "review" : existing.mode === "show" ? "shown" : "answered";
        } else if (nextStatus === "review" && !hasReview && hadReviewBefore) {
          nextStatus = existing.mode === "show" ? "shown" : "answered";
        }
      }
    }

    const nextNotes = typeof patch.notes === "string" ? patch.notes : existing.notes;

    let nextSupersededBy: string | null = existing.supersededBy ?? null;
    if (patch.supersededBy === null || patch.supersededBy === "") {
      nextSupersededBy = null;
    } else if (typeof patch.supersededBy === "string") {
      nextSupersededBy = patch.supersededBy.trim() || null;
    }

    let nextArchivedAt: number | null = existing.archivedAt ?? null;
    if (typeof patch.archived === "boolean") {
      nextArchivedAt = patch.archived ? (existing.archivedAt ?? now) : null;
    }

    if (typeof patch.workspace === "string") {
      this.db.run(
        `INSERT INTO workspaces (slug, repo_path, last_active_at, archived_at)
         VALUES (?, NULL, ?, NULL)
         ON CONFLICT(slug) DO UPDATE SET
           last_active_at = MAX(workspaces.last_active_at, excluded.last_active_at),
           archived_at = NULL`,
        [nextWorkspace, now],
      );
    }

    let nextResponseJson: string | null = existing.response ? JSON.stringify(existing.response) : null;
    if (patch.itemComments && typeof patch.itemComments === "object") {
      const baseResp: ScreenResponse = existing.response
        ? {
            ...existing.response,
            comments: { ...(existing.response.comments ?? {}) },
          }
        : {
            decisions: {},
            checklists: {},
            comments: {},
            note: "",
          };
      for (const [k, v] of Object.entries(patch.itemComments)) {
        if (v === null || !v.trim()) {
          delete baseResp.comments[k];
        } else {
          baseResp.comments[k] = v;
        }
      }
      nextResponseJson = JSON.stringify(baseResp);
    }

    this.db.run(
      `UPDATE screens
       SET title = ?, workspace = ?, tags_json = ?, priority = ?, artifacts_json = ?, prs_json = ?, linear_issues_json = ?, starred_items_json = ?, item_states_json = ?, item_priorities_json = ?, actionable_overrides_json = ?, item_attachments_json = ?, status = ?, notes = ?, superseded_by = ?, archived_at = ?, response_json = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextTitle,
        nextWorkspace,
        JSON.stringify(nextTags),
        nextPriority,
        JSON.stringify(nextArtifacts),
        JSON.stringify(nextPrs),
        JSON.stringify(nextLinearIssues),
        JSON.stringify(nextStarredItems),
        JSON.stringify(nextItemStates),
        JSON.stringify(nextItemPriorities),
        JSON.stringify(nextActionableOverrides),
        JSON.stringify(nextItemAttachments),
        nextStatus,
        nextNotes,
        nextSupersededBy,
        nextArchivedAt,
        nextResponseJson,
        now,
        id,
      ],
    );

    if (nextTitle !== existing.title || nextWorkspace !== existing.workspace) {
      this.db.run(
        `UPDATE decisions SET workspace = ?, screen_title = ? WHERE screen_id = ?`,
        [nextWorkspace, nextTitle, id],
      );
    }

    if (typeof patch.notes === "string") {
      this.db.run(`DELETE FROM decisions WHERE screen_id = ? AND kind = 'screen_note'`, [id]);
      const trimmedNote = nextNotes.trim();
      if (trimmedNote) {
        this.db.run(
          `INSERT INTO decisions (screen_id, workspace, screen_title, kind, block_id, label, value, created_at)
           VALUES (?, ?, ?, 'screen_note', '_screen_note', 'Notes', ?, ?)`,
          [id, nextWorkspace, nextTitle, trimmedNote, now],
        );
      }
    }

    if (patch.itemComments && typeof patch.itemComments === "object") {
      const blocks = Array.isArray(existing.spec.blocks) ? (existing.spec.blocks as PaletteBlock[]) : [];
      const blockTitles = new Map(blocks.map((b) => [b.id, b.title || b.id]));
      for (const [k, v] of Object.entries(patch.itemComments)) {
        const isLine = /:L\d+$/.test(k);
        const kind = isLine ? "line_comment" : "comment";
        this.db.run(`DELETE FROM decisions WHERE screen_id = ? AND kind = ? AND block_id = ?`, [
          id,
          kind,
          k,
        ]);
        if (typeof v === "string" && v.trim()) {
          const baseId = isLine ? k.replace(/:L\d+$/, "") : k;
          const label = blockTitles.get(baseId) || k;
          this.db.run(
            `INSERT INTO decisions (screen_id, workspace, screen_title, kind, block_id, label, value, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, nextWorkspace, nextTitle, kind, k, label, v.trim(), now],
          );
        }
      }
    }

    if (nextStatus !== existing.status) {
      this.recordEvent(id, "status", existing.status, nextStatus, actor, now);
    }
    if ((nextPriority ?? null) !== (existing.priority ?? null)) {
      this.recordEvent(id, "priority", existing.priority ?? null, nextPriority ?? null, actor, now);
    }
    if (Boolean(nextArchivedAt) !== Boolean(existing.archivedAt)) {
      this.recordEvent(id, "archived", existing.archivedAt ? "true" : "false", nextArchivedAt ? "true" : "false", actor, now);
    }

    const updated = this.getScreen(id);
    if (updated) this.syncScreenFts(updated);
    return updated;
  }

  updateScreen(
    id: string,
    patch: ScreenUpdatePatch,
    actor: "user" | "agent" | "system" = "user",
  ): ScreenRecord | null {
    const now = Date.now();
    const tx = this.db.transaction(() => this.applyUpdateScreen(id, patch, now, actor));
    return tx();
  }

  bulkUpdateScreens(
    ids: string[],
    patch: ScreenUpdatePatch,
    actor: "user" | "agent" | "system" = "user",
  ): ScreenRecord[] {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const now = Date.now();
    const tx = this.db.transaction(() => {
      const updated: ScreenRecord[] = [];
      for (const id of ids) {
        if (typeof id !== "string" || !id) continue;
        const rec = this.applyUpdateScreen(id, patch, now, actor);
        if (rec) updated.push(rec);
      }
      return updated;
    });
    return tx();
  }

  pruneStalePending(
    activeWaiterIds: Set<string>,
    opts: { minAgeMs?: number; workspace?: string } = {},
  ): string[] {
    const minAgeMs =
      typeof opts.minAgeMs === "number" && Number.isFinite(opts.minAgeMs) && opts.minAgeMs >= 0
        ? opts.minAgeMs
        : 15_000;
    const now = Date.now();
    const cutoff = now - minAgeMs;

    const where = ["status = 'pending'", "archived_at IS NULL"];
    const params: Array<string | number> = [];
    if (opts.workspace && opts.workspace !== "*") {
      where.push("workspace = ?");
      params.push(slugifyWorkspace(opts.workspace));
    }

    const rows = this.db
      .query<{ id: string; created_at: number }, Array<string | number>>(
        `SELECT id, created_at FROM screens WHERE ${where.join(" AND ")}`,
      )
      .all(...params);

    const toPrune = rows
      .filter((row) => !activeWaiterIds.has(row.id) && row.created_at <= cutoff)
      .map((row) => row.id);

    if (toPrune.length === 0) return [];

    const tx = this.db.transaction(() => {
      const stmt = this.db.prepare(
        `UPDATE screens SET status = 'dismissed', updated_at = ? WHERE id = ?`,
      );
      for (const id of toPrune) {
        stmt.run(now, id);
      }
    });
    tx();

    return toPrune;
  }

  getScreen(id: string): ScreenRecord | null {
    const row = this.db.query<ScreenRow, [string]>("SELECT * FROM screens WHERE id = ?").get(id);
    return row ? mapScreenRow(row) : null;
  }

  listScreens(opts: ListScreensOptions = {}): ScreenRecord[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (opts.workspace && opts.workspace !== "*") {
      where.push("workspace = ?");
      params.push(slugifyWorkspace(opts.workspace));
    }
    if (opts.status) {
      where.push("status = ?");
      params.push(opts.status);
    }
    if (opts.tag) {
      const normalizedTag = opts.tag.trim().toLowerCase();
      if (normalizedTag) {
        where.push("EXISTS (SELECT 1 FROM json_each(screens.tags_json) WHERE LOWER(value) = ?)");
        params.push(normalizedTag);
      }
    }
    if (opts.undelivered) {
      where.push("status = 'answered' AND delivered_at IS NULL");
    }
    if (!opts.includeArchived) {
      where.push("archived_at IS NULL");
    }

    const limit = Math.max(1, Math.min(opts.limit ?? 150, 1000));
    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const sql = `SELECT * FROM screens ${whereClause} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
    params.push(limit);

    const rows = this.db.query<ScreenRow, Array<string | number>>(sql).all(...params);
    const records = rows.map(mapScreenRow);
    const order = opts.order ?? "asc";
    if (order === "asc") {
      records.reverse();
    }
    return records;
  }

  listInboxScreens(): ScreenRecord[] {
    // Keep pending asks visible regardless of age. Include recent edits so replies
    // and status changes on a historical screen also reach connected clients.
    const rows = this.db.query<ScreenRow, []>(`
      WITH recent AS (SELECT rowid FROM screens ORDER BY created_at DESC, rowid DESC LIMIT 200),
           edited AS (SELECT rowid FROM screens ORDER BY updated_at DESC, rowid DESC LIMIT 20)
      SELECT * FROM screens WHERE rowid IN (
        SELECT rowid FROM recent
        UNION SELECT rowid FROM edited
        UNION SELECT rowid FROM screens WHERE archived_at IS NULL AND status IN ('pending', 'review')
      )
      ORDER BY created_at, rowid
    `).all();
    return rows.map(mapScreenRow);
  }

  listInboxHistory(before: string) {
    // The rowid breaks ties between screens created in the same millisecond.
    const rows = this.db.query<ScreenRow, [string]>(`
      SELECT * FROM screens WHERE (created_at, rowid) <
        (SELECT created_at, rowid FROM screens WHERE id = ?)
      ORDER BY created_at DESC, rowid DESC LIMIT 101
    `).all(before);
    return { screens: rows.slice(0, 100).map(mapScreenRow), hasMore: rows.length > 100 };
  }

  listDeferredRoots(): string[] {
    // Match the inbox's recent screen window, including archived screens.
    const rows = this.db.query<{ path: string | null }, []>(`
      WITH recent AS (
        SELECT repo_path, provenance_json FROM screens
        ORDER BY created_at DESC, rowid DESC LIMIT 200
      )
      SELECT repo_path AS path FROM workspaces
      UNION SELECT repo_path FROM recent
      UNION SELECT CASE WHEN json_valid(provenance_json)
                        THEN json_extract(provenance_json, '$.cwd') END FROM recent
    `).all();
    return rows.flatMap(({ path }) => typeof path === "string" && path.trim() ? [path] : []);
  }

  listWorkspaces(includeArchived = false): WorkspaceSummary[] {
    const where = includeArchived ? "" : "WHERE w.archived_at IS NULL";
    const rows = this.db
      .query<WorkspaceRow, []>(
        `SELECT
           w.slug,
           w.repo_path,
           w.last_active_at,
           w.archived_at,
           COUNT(CASE WHEN s.id IS NOT NULL AND s.archived_at IS NULL THEN 1 END) AS screen_count,
           COUNT(CASE WHEN s.id IS NOT NULL AND s.archived_at IS NULL AND s.status = 'pending' THEN 1 END) AS pending_count,
           COUNT(CASE WHEN s.id IS NOT NULL AND s.archived_at IS NULL AND s.status = 'answered' AND s.delivered_at IS NULL THEN 1 END) AS undelivered_count
         FROM workspaces w
         LEFT JOIN screens s ON s.workspace = w.slug
         ${where}
         GROUP BY w.slug
         ORDER BY w.last_active_at DESC`,
      )
      .all();

    return rows.map((row) => {
      const summary: WorkspaceSummary = {
        slug: row.slug,
        lastActiveAt: row.last_active_at,
        screenCount: row.screen_count,
        pendingCount: row.pending_count,
        undeliveredCount: row.undelivered_count,
      };
      if (row.repo_path) summary.repoPath = row.repo_path;
      if (row.archived_at !== null) summary.archivedAt = row.archived_at;
      return summary;
    });
  }

  searchDecisions(opts: SearchDecisionsOptions = {}): DecisionEntry[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (opts.workspace && opts.workspace !== "*") {
      where.push("d.workspace = ?");
      params.push(slugifyWorkspace(opts.workspace));
    }

    const q = opts.q?.trim().toLowerCase();
    if (q) {
      const pattern = `%${q}%`;
      where.push(
        "(LOWER(d.screen_title) LIKE ? OR LOWER(d.label) LIKE ? OR LOWER(d.value) LIKE ? OR LOWER(d.block_id) LIKE ? OR LOWER(d.workspace) LIKE ?)",
      );
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    const limit = Math.max(1, Math.min(opts.limit ?? 100, 1000));
    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const sql = `
      SELECT d.*
      FROM decisions d
      INNER JOIN screens s ON s.id = d.screen_id
      ${whereClause ? `${whereClause} AND s.archived_at IS NULL` : "WHERE s.archived_at IS NULL"}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT ?
    `;
    params.push(limit);

    const rows = this.db.query<DecisionRow, Array<string | number>>(sql).all(...params);
    return rows.map(mapDecisionRow);
  }

  private *exportRecords(workspace?: string) {
    const rows = this.db.query<ScreenRow, string[]>(`
      SELECT * FROM screens
      WHERE archived_at IS NULL ${workspace ? "AND workspace = ?" : ""}
        AND (status IN ('answered', 'superseded', 'dismissed') OR trim(notes) <> ''
             OR EXISTS (SELECT 1 FROM decisions WHERE screen_id = screens.id))
      ORDER BY created_at DESC, rowid DESC
    `);
    const decisions = this.db.query<DecisionRow, [string]>(`
      SELECT * FROM decisions WHERE screen_id IN (SELECT value FROM json_each(?)) ORDER BY id
    `);
    const batch = (screens: ScreenRecord[]) => {
      const byScreen = new Map<string, DecisionEntry[]>();
      for (const row of decisions.all(JSON.stringify(screens.map(s => s.id)))) {
        const entries = byScreen.get(row.screen_id) ?? [];
        entries.push(mapDecisionRow(row));
        byScreen.set(row.screen_id, entries);
      }
      return screens.map(screen => ({ screen, entries: byScreen.get(screen.id) ?? [] }));
    };
    let page: ScreenRecord[] = [];
    for (const row of rows.iterate(...(workspace ? [workspace] : []))) {
      page.push(mapScreenRow(row));
      if (page.length === 200) {
        yield* batch(page);
        page = [];
      }
    }
    if (page.length) yield* batch(page);
  }

  exportMarkdown(workspace?: string): string {
    const normalizedWs = workspace && workspace !== "*" ? slugifyWorkspace(workspace) : undefined;
    const lines: string[] = [
      "# mAIstro Decision Log",
      "",
      `Workspace: \`${normalizedWs ?? "all"}\` · Exported ${formatUtcDate(Date.now())}`,
      "",
    ];

    let hasRecords = false;
    for (const { screen, entries } of this.exportRecords(normalizedWs)) {
      hasRecords = true;
      const title = screen.title || "Untitled Palette";
      const statusBadge =
        screen.status === "superseded"
          ? " [SUPERSEDED]"
          : screen.status === "dismissed"
            ? " [DISMISSED]"
            : screen.status === "waiting"
              ? " [WAITING]"
              : screen.status === "filed"
                ? " [FILED]"
                : screen.status === "deferred"
                  ? " [DEFERRED]"
                  : "";

      lines.push(`## ${title}${statusBadge}`);
      lines.push(`- **Date:** ${formatUtcDate(screen.answeredAt ?? screen.createdAt)}`);
      lines.push(`- **Workspace:** \`${screen.workspace}\``);
      if (screen.priority) {
        lines.push(`- **Priority:** \`${screen.priority.toUpperCase()}\``);
      }
      if (screen.artifacts && screen.artifacts.length > 0) {
        lines.push(
          `- **Artifacts:** ${screen.artifacts
            .map((a) => (a.title ? `${a.title} (\`${a.path}\`)` : `\`${a.path}\``))
            .join(", ")}`,
        );
      }
      if (screen.prs && screen.prs.length > 0) {
        lines.push(
          `- **PRs:** ${screen.prs
            .map((p) => {
              const label = p.number ? `#${p.number}${p.title ? ` ${p.title}` : ""}` : p.title || p.url;
              const status = p.status ? ` (${p.status})` : "";
              const scope = p.blockId ? ` [block: \`${p.blockId}\`]` : "";
              return `[${label}](${p.url})${status}${scope}`;
            })
            .join(", ")}`,
        );
      }
      if (screen.linearIssues && screen.linearIssues.length > 0) {
        lines.push(
          `- **Linear Issues:** ${screen.linearIssues
            .map((l) => {
              const base = l.url ? `[${l.identifier}](${l.url})` : `\`${l.identifier}\``;
              const title = l.title ? ` ${l.title}` : "";
              const state = l.state ? ` (${l.state})` : "";
              const parent = l.parentIdentifier ? ` ↳ parent \`${l.parentIdentifier}\`` : "";
              const scope = l.blockId ? ` [block: \`${l.blockId}\`]` : "";
              return `${base}${title}${state}${parent}${scope}`;
            })
            .join(", ")}`,
        );
      }
      if (screen.branch) {
        lines.push(`- **Branch:** \`${screen.branch}\``);
      }
      if (screen.tags.length > 0) {
        lines.push(`- **Tags:** ${screen.tags.map((t) => `\`${t}\``).join(", ")}`);
      } else if (screen.tag) {
        lines.push(`- **Tag:** \`${screen.tag}\``);
      }
      if (screen.supersededBy) {
        lines.push(`- **Superseded By:** \`${screen.supersededBy}\``);
      }
      const provParts: string[] = [];
      const model =
        screen.provenance?.model ||
        (typeof screen.spec.model === "string" && screen.spec.model.trim() ? screen.spec.model.trim() : undefined);
      const effort =
        screen.provenance?.effort ||
        (typeof screen.spec.effort === "string" && screen.spec.effort.trim() ? screen.spec.effort.trim() : undefined);
      const harness =
        screen.provenance?.harness ||
        (typeof screen.spec.harness === "string" && screen.spec.harness.trim() ? screen.spec.harness.trim() : undefined);
      if (model) provParts.push(`\`${model}\``);
      if (effort) provParts.push(`effort: \`${effort}\``);
      if (harness) provParts.push(`harness: \`${harness}\``);
      if (provParts.length > 0) {
        lines.push(`- **Provenance:** ${provParts.join(" · ")}`);
      }
      lines.push(`- **Screen ID:** \`${screen.id}\``);
      lines.push("");

      const choices = entries.filter((e) => e.kind === "choice");
      const checklists = entries.filter((e) => e.kind === "checklist");
      const comments = entries.filter((e) => e.kind === "comment" || e.kind === "line_comment");
      const responseNotes = entries.filter((e) => e.kind === "note");
      const screenNoteText = screen.notes.trim();

      if (choices.length > 0) {
        lines.push("### Decisions");
        for (const c of choices) {
          lines.push(`- **${c.label}:** ${c.value}`);
        }
        lines.push("");
      }

      if (checklists.length > 0) {
        lines.push("### Checklists");
        for (const c of checklists) {
          lines.push(`- **${c.label}:** ${c.value}`);
        }
        lines.push("");
      }

      if (comments.length > 0) {
        lines.push("### Comments");
        for (const c of comments) {
          lines.push(`- **${c.label}:** ${c.value}`);
        }
        lines.push("");
      }

      if (responseNotes.length > 0 || screenNoteText) {
        lines.push("### Notes");
        for (const n of responseNotes) {
          lines.push(`> ${n.value.replace(/\n/g, "\n> ")}`);
        }
        if (screenNoteText) {
          lines.push(`> ${screenNoteText.replace(/\n/g, "\n> ")}`);
        }
        lines.push("");
      }
    }

    if (!hasRecords) lines.push("_No recorded decisions yet._");
    return lines.join("\n").trimEnd() + "\n";
  }

  getCounts(): StoreCounts {
    const screenCounts = this.db
      .query<
        { screen_count: number; pending_count: number; undelivered_count: number },
        []
      >(
        `SELECT
           COUNT(*) AS screen_count,
           COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending_count,
           COUNT(CASE WHEN status = 'answered' AND delivered_at IS NULL THEN 1 END) AS undelivered_count
         FROM screens
         WHERE archived_at IS NULL`,
      )
      .get();

    const wsCount = this.db
      .query<{ workspace_count: number }, []>(
        `SELECT COUNT(*) AS workspace_count FROM workspaces WHERE archived_at IS NULL`,
      )
      .get();

    const jobCounts = this.db
      .query<{ queued_count: number; active_count: number }, []>(
        `SELECT
           COUNT(CASE WHEN status IN ('queued', 'leased', 'poked') THEN 1 END) AS queued_count,
           COUNT(CASE WHEN status IN ('leased', 'poked', 'running') THEN 1 END) AS active_count
         FROM dispatch_jobs`,
      )
      .get();

    return {
      screenCount: screenCounts?.screen_count ?? 0,
      pendingCount: screenCounts?.pending_count ?? 0,
      undeliveredCount: screenCounts?.undelivered_count ?? 0,
      workspaceCount: wsCount?.workspace_count ?? 0,
      queuedJobCount: jobCounts?.queued_count ?? 0,
      activeJobCount: jobCounts?.active_count ?? 0,
    };
  }

  enqueueDispatchJob(input: {
    id?: string;
    screenId: string;
    workspace: string;
    kind: DispatchJobKind;
    status?: DispatchJobStatus;
    itemIds?: string[];
    prompt: string;
    response?: ScreenResponse;
    targetHarness?: string;
    targetSessionId?: string;
    targetWorkspaceId?: string;
    targetSurfaceId?: string;
    dispatchedVia?: "waiter" | "cmux" | "ghostty" | "rex" | "queued";
    leaseExpiresAt?: number;
    lastError?: string;
  }): DispatchJobRecord {
    const now = Date.now();
    const id =
      input.id?.trim() ||
      `job_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const status: DispatchJobStatus = input.status ?? "queued";
    const itemIdsJson = JSON.stringify(input.itemIds ?? []);
    const responseJson = input.response ? JSON.stringify(input.response) : null;

    this.db
      .query(
        `INSERT INTO dispatch_jobs (
           id, screen_id, workspace, kind, status, item_ids_json, prompt, response_json,
           target_harness, target_session_id, target_workspace_id, target_surface_id,
           dispatched_via, lease_expires_at, attempts, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.screenId,
        slugifyWorkspace(input.workspace),
        input.kind,
        status,
        itemIdsJson,
        input.prompt,
        responseJson,
        input.targetHarness?.trim() || null,
        input.targetSessionId?.trim() || null,
        input.targetWorkspaceId?.trim() || null,
        input.targetSurfaceId?.trim() || null,
        input.dispatchedVia ?? null,
        input.leaseExpiresAt ?? null,
        status === "queued" ? 0 : 1,
        input.lastError ?? null,
        now,
        now,
      );

    return this.getDispatchJob(id)!;
  }

  getDispatchJob(id: string): DispatchJobRecord | null {
    const row = this.db
      .query<DispatchJobRow, [string]>("SELECT * FROM dispatch_jobs WHERE id = ?")
      .get(id);
    return row ? mapDispatchJobRow(row) : null;
  }

  listDispatchJobs(opts: {
    screenId?: string;
    workspace?: string;
    statuses?: DispatchJobStatus[];
    surfaceId?: string;
    sessionId?: string;
    limit?: number;
  } = {}): DispatchJobRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (opts.screenId) {
      clauses.push("screen_id = ?");
      params.push(opts.screenId);
    }
    if (opts.workspace) {
      clauses.push("workspace = ?");
      params.push(slugifyWorkspace(opts.workspace));
    }
    if (opts.statuses && opts.statuses.length > 0) {
      clauses.push(`status IN (${opts.statuses.map(() => "?").join(", ")})`);
      params.push(...opts.statuses);
    }
    if (opts.surfaceId && opts.sessionId) {
      clauses.push("(target_surface_id = ? OR target_session_id = ?)");
      params.push(opts.surfaceId, opts.sessionId);
    } else if (opts.surfaceId) {
      clauses.push("target_surface_id = ?");
      params.push(opts.surfaceId);
    } else if (opts.sessionId) {
      clauses.push("target_session_id = ?");
      params.push(opts.sessionId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
    const rows = this.db
      .query<DispatchJobRow, Array<string | number>>(
        `SELECT * FROM dispatch_jobs ${where} ORDER BY created_at ASC LIMIT ?`,
      )
      .all(...params, limit);
    return rows.map(mapDispatchJobRow);
  }

  updateDispatchJob(
    id: string,
    patch: {
      status?: DispatchJobStatus;
      dispatchedVia?: "waiter" | "cmux" | "ghostty" | "rex" | "queued" | null;
      leaseExpiresAt?: number | null;
      incrementAttempts?: boolean;
      lastError?: string | null;
      claimedByPid?: number | null;
      claimedBySession?: string | null;
      completed?: boolean;
    },
  ): DispatchJobRecord | null {
    const existing = this.getDispatchJob(id);
    if (!existing) return null;
    const now = Date.now();
    const nextStatus = patch.status ?? existing.status;
    const nextVia =
      patch.dispatchedVia === undefined ? existing.dispatchedVia ?? null : patch.dispatchedVia;
    const nextLease =
      patch.leaseExpiresAt === undefined ? existing.leaseExpiresAt ?? null : patch.leaseExpiresAt;
    const nextAttempts = existing.attempts + (patch.incrementAttempts ? 1 : 0);
    const nextErr = patch.lastError === undefined ? existing.lastError ?? null : patch.lastError;
    const nextPid =
      patch.claimedByPid === undefined ? existing.claimedByPid ?? null : patch.claimedByPid;
    const nextSess =
      patch.claimedBySession === undefined
        ? existing.claimedBySession ?? null
        : patch.claimedBySession;
    const nextClaimedAt =
      nextStatus === "running" && !existing.claimedAt ? now : existing.claimedAt ?? null;
    const nextCompletedAt =
      patch.completed ||
      nextStatus === "completed" ||
      nextStatus === "cancelled" ||
      nextStatus === "failed"
        ? existing.completedAt ?? now
        : existing.completedAt ?? null;

    this.db
      .query(
        `UPDATE dispatch_jobs
            SET status = ?,
                dispatched_via = ?,
                lease_expires_at = ?,
                attempts = ?,
                last_error = ?,
                claimed_by_pid = ?,
                claimed_by_session = ?,
                updated_at = ?,
                claimed_at = ?,
                completed_at = ?
          WHERE id = ?`,
      )
      .run(
        nextStatus,
        nextVia,
        nextLease,
        nextAttempts,
        nextErr,
        nextPid,
        nextSess,
        now,
        nextClaimedAt,
        nextCompletedAt,
        id,
      );

    return this.getDispatchJob(id);
  }

  claimDispatchJob(
    id: string,
    claimant: { pid?: number; sessionId?: string } = {},
  ): DispatchJobRecord | null {
    const tx = this.db.transaction(() => {
      const existing = this.getDispatchJob(id);
      if (!existing) return null;
      if (existing.status === "cancelled" || existing.status === "completed") {
        return existing;
      }
      const updated = this.updateDispatchJob(id, {
        status: "running",
        leaseExpiresAt: null,
        lastError: null,
        ...(claimant.pid !== undefined ? { claimedByPid: claimant.pid } : {}),
        ...(claimant.sessionId ? { claimedBySession: claimant.sessionId } : {}),
      });
      if (updated && updated.itemIds.length > 0 && updated.kind === "execute") {
        const screen = this.getScreen(updated.screenId);
        if (screen && screen.status !== "done" && screen.status !== "dismissed" && !screen.archivedAt) {
          const now = Date.now();
          const itemStates: Record<string, ItemExecution> = {};
          for (const itemId of updated.itemIds) {
            const cur = screen.itemStates?.[itemId];
            if (cur?.state === "done" || cur?.state === "review" || cur?.state === "deferred") continue;
            itemStates[itemId] = {
              state: "running",
              dispatched: updated.dispatchedVia ?? "cmux",
              updatedAt: now,
            };
          }
          if (Object.keys(itemStates).length > 0) {
            this.updateScreen(updated.screenId, { itemStates });
          }
        }
      }
      this.markDelivered(existing.screenId);
      return updated;
    });
    return tx();
  }

  claimNextDispatchJob(filter: {
    screenId?: string;
    workspace?: string;
    surfaceId?: string;
    sessionId?: string;
    pid?: number;
  }): DispatchJobRecord | null {
    const candidates = this.listDispatchJobs({
      screenId: filter.screenId,
      workspace: filter.workspace,
      surfaceId: filter.surfaceId,
      sessionId: filter.sessionId,
      statuses: ["queued", "leased", "poked"],
      limit: 1,
    });
    const first = candidates[0];
    if (!first) return null;
    return this.claimDispatchJob(first.id, {
      pid: filter.pid,
      sessionId: filter.sessionId,
    });
  }

  listExpiredLeasedJobs(now = Date.now()): DispatchJobRecord[] {
    const rows = this.db
      .query<DispatchJobRow, [number]>(
        `SELECT * FROM dispatch_jobs
          WHERE status = 'leased'
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at <= ?
          ORDER BY created_at ASC`,
      )
      .all(now);
    return rows.map(mapDispatchJobRow);
  }

  ackActiveJobsForScreen(
    screenId: string,
    nextStatus: "running" | "completed" = "running",
  ): number {
    const now = Date.now();
    const res = this.db
      .query(
        `UPDATE dispatch_jobs
            SET status = ?,
                lease_expires_at = NULL,
                updated_at = ?,
                claimed_at = COALESCE(claimed_at, ?),
                completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, ?) ELSE completed_at END
          WHERE screen_id = ?
            AND status IN ('queued', 'leased', 'poked', 'running')`,
      )
      .run(nextStatus, now, now, nextStatus, now, screenId);
    return res.changes;
  }

  cancelJobsForScreen(screenId: string): number {
    const now = Date.now();
    const res = this.db
      .query(
        `UPDATE dispatch_jobs
            SET status = 'cancelled',
                lease_expires_at = NULL,
                updated_at = ?,
                completed_at = COALESCE(completed_at, ?)
          WHERE screen_id = ?
            AND status IN ('queued', 'leased', 'poked')`,
      )
      .run(now, now, screenId);
    return res.changes;
  }
}
