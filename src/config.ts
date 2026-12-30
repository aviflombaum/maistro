import { canRunGit } from "./runtime.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type OpenBehavior = "ask" | "always" | "manual";

export type ListDefaultSort = "pending" | "priority" | "newest" | "oldest";

export interface MaistroFeaturesConfig {
  reviewStage: boolean;
  aiReviewDrawer: boolean;
  researchDrawer: boolean;
  createSkillDrawer: boolean;
  sweepDone: boolean;
  liveAgents: boolean;
  linear: boolean;
}

export interface MaistroViewsConfig {
  hidden: string[];
  hideEmptySecondary: boolean;
  defaultSort: ListDefaultSort;
}

export const DEFAULT_FEATURES: MaistroFeaturesConfig = {
  reviewStage: true,
  aiReviewDrawer: false,
  researchDrawer: false,
  createSkillDrawer: false,
  sweepDone: true,
  liveAgents: true,
  linear: true,
};

export const DEFAULT_VIEWS: MaistroViewsConfig = {
  hidden: ["starred", "queued", "waiting", "filed", "stale"],
  hideEmptySecondary: true,
  defaultSort: "pending",
};

export interface MaistroConfig {
  userName?: string;
  extraSkillDirs?: string[];
  port?: number;
  standaloneQA?: boolean;
  telemetry?: boolean;
  openBehavior?: OpenBehavior;
  linearWorkspace?: string;
  features?: Partial<MaistroFeaturesConfig>;
  views?: Partial<MaistroViewsConfig>;
}

export interface ResolvedMaistroConfig {
  userName: string;
  extraSkillDirs: string[];
  port: number;
  standaloneQA: boolean;
  telemetry: boolean;
  openBehavior: OpenBehavior;
  linearWorkspace?: string;
  features: MaistroFeaturesConfig;
  views: MaistroViewsConfig;
}

export function normalizeLinearWorkspace(raw?: string | null): string | undefined {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return undefined;
  const urlMatch = trimmed.match(/^https?:\/\/linear\.app\/([^/?#]+)/i);
  const slug = (urlMatch?.[1] ?? trimmed).replace(/^\/+|\/+$/g, "").trim();
  return slug || undefined;
}

export const CONFIG_PATH = join(homedir(), ".config", "maistro", "config.json");

export function getConfigPath(): string {
  const override = process.env.MAISTRO_CONFIG_PATH?.trim();
  return override || CONFIG_PATH;
}

let cachedGitFirstName: string | null | undefined;
let warnedInvalidConfig = false;

export function inspectConfigFile(): { exists: boolean; valid: boolean; error?: string } {
  const path = getConfigPath();
  if (!existsSync(path)) return { exists: false, valid: true };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { exists: true, valid: false, error: "Root value must be a JSON object" };
    }
    return { exists: true, valid: true };
  } catch (err) {
    return {
      exists: true,
      valid: false,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }
}

function getGitFirstName(): string | null {
  if (cachedGitFirstName !== undefined) return cachedGitFirstName;
  if (!canRunGit()) return null;
  try {
    const proc = Bun.spawnSync(["git", "config", "--global", "user.name"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode === 0) {
      const raw = proc.stdout.toString("utf8").trim();
      const first = raw.split(/\s+/)[0]?.trim();
      cachedGitFirstName = first || null;
      return cachedGitFirstName;
    }
  } catch {}
  cachedGitFirstName = null;
  return null;
}

function readRawConfig(): { config: MaistroConfig; parseError?: string } {
  const path = getConfigPath();
  try {
    if (!existsSync(path)) return { config: {} };
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { config: {}, parseError: "Root value must be a JSON object" };
    }
    return { config: parsed as MaistroConfig };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid JSON";
    if (!warnedInvalidConfig) {
      warnedInvalidConfig = true;
      process.stderr.write(
        `[maistro] Warning: ${path} is invalid JSON (${msg}); failing closed with standaloneQA=false until fixed.\n`,
      );
    }
    return { config: {}, parseError: msg };
  }
}

export function loadConfig(): ResolvedMaistroConfig {
  const { config: raw, parseError } = readRawConfig();
  const userName =
    (typeof raw.userName === "string" ? raw.userName.trim() : "") ||
    getGitFirstName() ||
    "You";
  const extraSkillDirs = Array.isArray(raw.extraSkillDirs)
    ? raw.extraSkillDirs
        .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
        .map((d) => d.trim())
    : [];
  const port =
    typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port > 0 && raw.port <= 65535
      ? Math.trunc(raw.port)
      : 4747;
  // Fail closed on off-device standalone Q&A fallback if config.json exists but has a syntax error
  const standaloneQA = parseError ? false : raw.standaloneQA !== false;
  const telemetry = parseError ? false : raw.telemetry === true;
  const openBehavior: OpenBehavior =
    raw.openBehavior === "always" || raw.openBehavior === "manual" || raw.openBehavior === "ask"
      ? raw.openBehavior
      : "ask";
  const rawFeat = raw.features && typeof raw.features === "object" ? raw.features : {};
  const features: MaistroFeaturesConfig = {
    reviewStage: typeof rawFeat.reviewStage === "boolean" ? rawFeat.reviewStage : DEFAULT_FEATURES.reviewStage,
    aiReviewDrawer: typeof rawFeat.aiReviewDrawer === "boolean" ? rawFeat.aiReviewDrawer : DEFAULT_FEATURES.aiReviewDrawer,
    researchDrawer: typeof rawFeat.researchDrawer === "boolean" ? rawFeat.researchDrawer : DEFAULT_FEATURES.researchDrawer,
    createSkillDrawer: typeof rawFeat.createSkillDrawer === "boolean" ? rawFeat.createSkillDrawer : DEFAULT_FEATURES.createSkillDrawer,
    sweepDone: typeof rawFeat.sweepDone === "boolean" ? rawFeat.sweepDone : DEFAULT_FEATURES.sweepDone,
    liveAgents: typeof rawFeat.liveAgents === "boolean" ? rawFeat.liveAgents : DEFAULT_FEATURES.liveAgents,
    linear: typeof rawFeat.linear === "boolean" ? rawFeat.linear : DEFAULT_FEATURES.linear,
  };
  const rawViews = raw.views && typeof raw.views === "object" ? raw.views : {};
  const hidden = Array.isArray(rawViews.hidden)
    ? Array.from(
        new Set(
          rawViews.hidden
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .map((v) => v.trim()),
        ),
      )
    : [...DEFAULT_VIEWS.hidden];
  const hideEmptySecondary =
    typeof rawViews.hideEmptySecondary === "boolean"
      ? rawViews.hideEmptySecondary
      : DEFAULT_VIEWS.hideEmptySecondary;
  const defaultSort: ListDefaultSort =
    rawViews.defaultSort === "pending" ||
    rawViews.defaultSort === "priority" ||
    rawViews.defaultSort === "newest" ||
    rawViews.defaultSort === "oldest"
      ? rawViews.defaultSort
      : DEFAULT_VIEWS.defaultSort;
  const views: MaistroViewsConfig = { hidden, hideEmptySecondary, defaultSort };
  const linearWorkspace = normalizeLinearWorkspace(
    typeof raw.linearWorkspace === "string" ? raw.linearWorkspace : undefined,
  );
  return {
    userName,
    extraSkillDirs,
    port,
    standaloneQA,
    telemetry,
    openBehavior,
    ...(linearWorkspace ? { linearWorkspace } : {}),
    features,
    views,
  };
}

export function saveConfig(patch: MaistroConfig): ResolvedMaistroConfig {
  const { config: existing } = readRawConfig();
  const merged: MaistroConfig = {
    ...existing,
    ...patch,
    ...(patch.features
      ? { features: { ...(existing.features ?? {}), ...patch.features } }
      : {}),
    ...(patch.views
      ? { views: { ...(existing.views ?? {}), ...patch.views } }
      : {}),
  };
  if ("linearWorkspace" in patch) {
    const normalized = normalizeLinearWorkspace(patch.linearWorkspace);
    if (normalized) {
      merged.linearWorkspace = normalized;
    } else {
      delete merged.linearWorkspace;
    }
  }
  const path = getConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  return loadConfig();
}

export function getDefaultPort(): number {
  const envPort = Number(process.env.MAISTRO_PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) return Math.trunc(envPort);
  return loadConfig().port;
}

export function getStateDir(): string {
  const override = process.env.MAISTRO_STATE_DIR?.trim();
  if (override) return override;
  return join(homedir(), ".local", "state", "maistro");
}

export function getSocketPath(): string | null {
  const override = process.env.MAISTRO_SOCKET?.trim();
  if (override === "none" || process.platform === "win32") return null;
  if (override) return override;
  if (process.env.MAISTRO_DB_FILE?.trim() === "none" && !process.env.MAISTRO_STATE_DIR?.trim()) {
    return null;
  }
  const port = getDefaultPort();
  const fileName = port === 4747 ? "maistro.sock" : `maistro-${port}.sock`;
  const candidate = join(getStateDir(), fileName);
  // POSIX sockaddr_un sun_path is capped at 104 bytes on macOS / 108 on Linux
  if (Buffer.byteLength(candidate, "utf8") >= 100) return null;
  return candidate;
}
