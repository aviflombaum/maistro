import { Database } from "bun:sqlite";
import { existsSync, lstatSync, mkdirSync, readlinkSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { getDefaultPort, getSocketPath, getStateDir } from "./config.ts";
import { buildId, cliBinary, daemonBinary } from "./runtime.ts";
import pkg from "../package.json";

const domain = `gui/${process.getuid?.()}`;
const target = `${domain}/dev.maistro.daemon`;
const port = getDefaultPort();
const base = `http://127.0.0.1:${port}`;
const state = getStateDir();
const socket = getSocketPath();

function launch(...args: string[]) {
  return Bun.spawnSync(["/bin/launchctl", ...args], { timeout: 5000 });
}

function servicePid() {
  const job = launch("print", target);
  return Number(job.stdout.toString().match(/^\s*pid = (\d+)/m)?.[1]) || undefined;
}

type Status = { pid: number; version: string; buildId?: string; persisted: boolean; activeJobCount?: number; queuedJobCount?: number };

async function status(unix = false): Promise<Status | undefined> {
  const response = await fetch(base + "/api/status", {
    ...(unix ? { unix: socket } : {}), signal: AbortSignal.timeout(800),
  }).catch(() => null);
  if (!response) return;
  const result = await response.json() as Status;
  if (!result.pid || !result.persisted) throw Error("Unexpected service or non-persistent ledger. Check maistro doctor.");
  return result;
}

async function healthy(current?: Status) {
  if (!current || current.pid !== servicePid() || current.version !== pkg.version || current.buildId !== buildId) return false;
  return !socket || (await status(true))?.pid === current.pid;
}

export function assertIdle(current: Pick<Status, "activeJobCount" | "queuedJobCount">) {
  if (current.activeJobCount === undefined || current.queuedJobCount === undefined) {
    throw Error("This older daemon cannot report job counts. Finish pending work, unload its LaunchAgent, then retry migration.");
  }
  if (current.activeJobCount !== 0 || current.queuedJobCount !== 0) {
    throw Error("Wait for pending jobs to finish before changing the mAIstro service.");
  }
}

// Only stop the registered owner. Never POST /stop to an arbitrary process on this port.
async function unload(current?: Status) {
  const registered = launch("print", target).exitCode === 0;
  if (current) {
    if (current.pid !== servicePid()) throw Error("Another process owns the configured port. Stop it before continuing.");
    assertIdle(current);
    if (current.buildId) {
      if (!socket) throw Error("A private socket is required for safe replacement.");
      const response = await fetch(base + "/api/prepare-update", {
        unix: socket, method: "POST", signal: AbortSignal.timeout(2000),
      } as RequestInit);
      if (!response.ok || (await response.json() as Status).pid !== current.pid) throw Error("Service busy. Retry later.");
    }
  }
  if (registered && launch("bootout", target).exitCode !== 0) throw Error("Could not unload the LaunchAgent.");
}

function snapshot(previous: string) {
  const dir = join(state, "backups", String(Date.now()));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (previous) writeFileSync(join(dir, "dev.maistro.daemon.plist"), previous);
  const file = join(state, "palette.db");
  if (existsSync(file)) {
    const db = new Database(file, { readonly: true });
    try {
      db.query("VACUUM INTO ?").run(join(dir, "palette.db"));
    } finally {
      db.close();
    }
  }
}

function installLink() {
  const userBin = join(homedir(), ".local/bin");
  const link = join(userBin, "maistro");
  for (const candidate of ["/opt/homebrew/bin/maistro", "/usr/local/bin/maistro", link]) {
    if (existsSync(candidate) && realpathSync(candidate) === cliBinary) return;
  }
  mkdirSync(userBin, { recursive: true });
  const existing = lstatSync(link, { throwIfNoEntry: false });
  if (existing) {
    const prior = existing.isSymbolicLink() ? readlinkSync(link) : "";
    const managed = ["/Applications", join(homedir(), "Applications")].some(
      dir => prior === join(dir, "mAIstro.app/Contents/MacOS/maistro-cli")
    );
    if (!managed) throw Error(`Another executable owns ${link}. Move it before installing mAIstro.`);
    symlinkSync(cliBinary, link + ".new");
    renameSync(link + ".new", link);
    return;
  }
  symlinkSync(cliBinary, link);
  console.log(`Add ${userBin} first on PATH and restart existing terminals.`);
}

export async function detachPackage(plist: string, updating: boolean) {
  if (!existsSync(plist) || !readFileSync(plist, "utf8").includes(daemonBinary)) {
    if (updating) throw Error("This app does not own the installed service.");
    return;
  }
  const current = await status();
  if (!current && servicePid()) throw Error("Service temporarily unavailable. Retry later.");
  if (current) assertIdle(current);
  if (updating) snapshot(readFileSync(plist, "utf8"));
  await unload(current);
  if (!updating) {
    unlinkSync(plist);
    const link = join(homedir(), ".local/bin/maistro");
    if (existsSync(link) && realpathSync(link) === cliBinary) unlinkSync(link);
    for (const folder of [".agents", ".codex", ".gemini", ".claude"]) {
      const skill = join(homedir(), folder, "skills/maistro");
      if (existsSync(skill) && realpathSync(skill) === join(dirname(cliBinary), "../Resources/skill")) unlinkSync(skill);
    }
  }
}

export async function installPackage(plist: string, next: string, migrate: boolean) {
  const previous = existsSync(plist) ? readFileSync(plist, "utf8") : "";
  const owned = previous.includes(daemonBinary);
  if (previous && !owned && !migrate) throw Error("Existing LaunchAgent found. Confirm migration with setup --migrate.");
  if (previous && !new RegExp(`<key>MAISTRO_PORT</key>\\s*<string>${port}</string>`).test(previous)) {
    throw Error("Previous service uses a different port. Check the configuration before migrating.");
  }
  if (previous.includes("<key>MAISTRO_STATE_DIR</key>") && !previous.includes(`<string>${state}</string>`)) {
    throw Error("Preserve the custom state directory before migrating.");
  }
  const current = await status();
  if (owned && await healthy(current)) return installLink();
  if (!current && servicePid()) throw Error("Service temporarily unavailable. Retry later.");
  mkdirSync(dirname(plist), { recursive: true });
  mkdirSync(state, { recursive: true });
  if (current) assertIdle(current);
  if (previous || existsSync(join(state, "palette.db"))) snapshot(previous);
  await unload(current);
  try {
    writeFileSync(plist + ".new", next, { mode: 0o600 });
    renameSync(plist + ".new", plist);
    for (let i = 0; i < 50; i++) {
      if (i % 10 === 0) launch("bootstrap", domain, plist);
      await Bun.sleep(150);
      if (await healthy(await status())) {
        installLink();
        return;
      }
    }
    throw Error("The new daemon failed its PID, build or socket check. Inspect maistro logs.");
  } catch (error) {
    launch("bootout", target);
    if (previous) {
      writeFileSync(plist, previous);
      if (launch("bootstrap", domain, plist).exitCode !== 0) console.error("Previous plist restored. Reload it with launchctl bootstrap.");
    } else if (existsSync(plist)) unlinkSync(plist);
    throw error;
  }
}
