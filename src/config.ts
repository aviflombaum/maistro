import { canRunGit } from "./runtime.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type OpenBehavior = "ask" | "always" | "manual";

export interface MaistroConfig {
  userName?: string;
  extraSkillDirs?: string[];
  port?: number;
  standaloneQA?: boolean;
  openBehavior?: OpenBehavior;
}

export interface ResolvedMaistroConfig {
  userName: string;
  extraSkillDirs: string[];
  port: number;
  standaloneQA: boolean;
  openBehavior: OpenBehavior;
}

export const CONFIG_PATH = join(homedir(), ".config", "maistro", "config.json");

let cachedGitFirstName: string | null | undefined;
let warnedInvalidConfig = false;

export function inspectConfigFile(): { exists: boolean; valid: boolean; error?: string } {
  if (!existsSync(CONFIG_PATH)) return { exists: false, valid: true };
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as unknown;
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
  try {
    if (!existsSync(CONFIG_PATH)) return { config: {} };
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { config: {}, parseError: "Root value must be a JSON object" };
    }
    return { config: parsed as MaistroConfig };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid JSON";
    if (!warnedInvalidConfig) {
      warnedInvalidConfig = true;
      process.stderr.write(
        `[maistro] Warning: ${CONFIG_PATH} is invalid JSON (${msg}); failing closed with standaloneQA=false until fixed.\n`,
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
  const openBehavior: OpenBehavior =
    raw.openBehavior === "always" || raw.openBehavior === "manual" || raw.openBehavior === "ask"
      ? raw.openBehavior
      : "ask";
  return { userName, extraSkillDirs, port, standaloneQA, openBehavior };
}

export function saveConfig(patch: MaistroConfig): ResolvedMaistroConfig {
  const { config: existing } = readRawConfig();
  const merged: MaistroConfig = { ...existing, ...patch };
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  writeFileSync(CONFIG_PATH, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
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
