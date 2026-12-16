import { dirname, join } from "node:path";
import { realpathSync } from "node:fs";

// Compiled Bun entry points live in a virtual filesystem. Resolve installed
// assets relative to the actual executable, including when invoked via brew.
export const packaged = import.meta.dir.startsWith("/$bunfs/");
export const contents = packaged ? dirname(dirname(realpathSync(process.execPath))) : "";
export const resources = packaged ? join(contents, "Resources") : join(import.meta.dir, "..");
export const daemonBinary = join(contents, "MacOS", "maistro-daemon");
export const cliBinary = join(contents, "MacOS", "maistro-cli");
export const buildId = process.env.MAISTRO_BUILD_ID || "source";

// /usr/bin/git on a clean Mac is a developer-tools installation prompt.
export function canRunGit() {
  if (!packaged) return true;
  const git = Bun.which("git");
  if (!git) return false;
  return git !== "/usr/bin/git" || Bun.spawnSync(["/usr/bin/xcode-select", "-p"]).exitCode === 0;
}
