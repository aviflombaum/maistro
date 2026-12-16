import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

function fingerprint(dir: string): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile() && !stat.isDirectory()) throw Error(`Unexpected entry in skill: ${path}`);
    const digest = stat.isDirectory() ? fingerprint(path) : createHash("sha256").update(readFileSync(path)).digest("hex");
    hash.update(JSON.stringify([name, stat.isDirectory(), digest]));
  }
  return hash.digest("hex");
}

function linkSkill(source: string, link: string) {
  mkdirSync(dirname(link), { recursive: true });
  const staging = link + "." + randomUUID();
  symlinkSync(source, staging);
  renameSync(staging, link);
}

export class SkillConflict extends Error {}

// A stable global link points to a snapshot outside the checkout or app bundle.
// Only advance it when the previous snapshot still matches its original digest.
export function installSharedSkill(home: string, source: string) {
  const name = basename(source);
  const global = join(home, ".agents/skills", name);
  const root = join(home, ".local/share/maistro-skills", name);
  if (!existsSync(join(source, "SKILL.md"))) throw Error(`Missing skill at ${source}`);
  const digest = fingerprint(source);
  const snapshot = join(root, digest);
  const current = lstatSync(global, { throwIfNoEntry: false });
  let actual: string | undefined;
  if (current && existsSync(global)) {
    const target = current.isSymbolicLink() ? resolve(dirname(global), readlinkSync(global)) : global;
    if (!lstatSync(target).isDirectory()) throw new SkillConflict(`Preserved conflicting skill at ${global}`);
    actual = fingerprint(target);
    if (actual !== digest && (dirname(target) !== root || basename(target) !== actual)) {
      throw new SkillConflict(`Preserved modified skill at ${global}. Review differences with ${source}`);
    }
  }
  if (actual !== digest) {
    mkdirSync(root, { recursive: true });
    if (!lstatSync(snapshot, { throwIfNoEntry: false })) {
      cpSync(source, snapshot, { recursive: true, force: false, errorOnExist: true });
    }
    if (!lstatSync(snapshot).isDirectory() || fingerprint(snapshot) !== digest) {
      throw new SkillConflict(`Preserved modified snapshot at ${snapshot}`);
    }
    linkSkill(snapshot, global);
  }

  const conflicts: string[] = [];
  for (const [folder, harness] of [[".claude", "claude"], [".codex", "codex"], [".gemini", "agy"], [".gemini/antigravity", "agy"]] as const) {
    if (!existsSync(join(home, folder)) || name === "delegate-" + harness) continue;
    const link = join(home, folder, "skills", name);
    const stat = lstatSync(link, { throwIfNoEntry: false });
    if (stat && (existsSync(link) || !stat.isSymbolicLink())) {
      if (!existsSync(link) || realpathSync(link) !== realpathSync(global)) conflicts.push(link);
      continue;
    }
    linkSkill(global, link);
  }
  if (conflicts.length) throw new SkillConflict(`Preserved conflicting skills: ${conflicts.join(", ")}`);
  return global;
}
