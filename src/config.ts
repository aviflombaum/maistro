import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface MaistroConfig {
  userName?: string;
  extraSkillDirs?: string[];
  port?: number;
  standaloneQA?: boolean;
}

export interface ResolvedMaistroConfig {
  userName: string;
  extraSkillDirs: string[];
  port: number;
  standaloneQA: boolean;
}

export const CONFIG_PATH = join(homedir(), ".config", "maistro", "config.json");

let cachedGitFirstName: string | null | undefined;

function getGitFirstName(): string | null {
  if (cachedGitFirstName !== undefined) return cachedGitFirstName;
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

function readRawConfig(): MaistroConfig {
  try {
    if (!existsSync(CONFIG_PATH)) return {};
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as MaistroConfig;
  } catch {
    return {};
  }
}

export function loadConfig(): ResolvedMaistroConfig {
  const raw = readRawConfig();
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
  return { userName, extraSkillDirs, port, standaloneQA: raw.standaloneQA !== false };
}

export function saveConfig(patch: MaistroConfig): ResolvedMaistroConfig {
  const existing = readRawConfig();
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
