import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = homedir();
for (const name of ["maistro-changelog", "maistro-release"]) {
  const source = join(import.meta.dir, "..", "maintainer-skills", name);
  const canonical = join(home, ".agents", "skills", name);
  if (!lstatSync(canonical, { throwIfNoEntry: false })) {
    mkdirSync(join(home, ".agents/skills"), { recursive: true });
    cpSync(source, canonical, { recursive: true, force: false, errorOnExist: true });
  }
  const diff = Bun.spawnSync(["git", "diff", "--no-index", "--quiet", source, canonical]);
  if (diff.exitCode !== 0) {
    console.error(`Review existing skill before updating: git diff --no-index "${canonical}" "${source}"`);
    process.exitCode = 1;
    continue;
  }
  for (const harness of [".claude", ".gemini", ".codex"]) {
    const directory = join(home, harness, "skills");
    if (!existsSync(directory)) continue;
    const link = join(directory, name);
    if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync(canonical, link);
    if (!existsSync(link) || realpathSync(link) !== realpathSync(canonical)) {
      console.error(`Preserved conflicting skill at ${link}`);
      process.exitCode = 1;
    }
  }
  console.log(canonical);
}
