import { readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json";

export function releaseNotes(markdown: string, version: string, tag?: string): string {
  const headings = [...markdown.matchAll(/^## \[([^\]]+)\](?: - (.+))?$/gm)];
  const sections = headings.filter(h => h[1] === version);
  const current = sections[0];
  if (!current || sections.length !== 1) throw Error(`Expected exactly one entry for ${version}`);
  const first = headings[0];
  if (current !== first && !(first?.[1] === "Unreleased" && current === headings[1])) {
    throw Error("A newer changelog section precedes the package version");
  }
  const date = current[2];
  if (date !== "Unreleased" && (!date || !/^\d{4}-\d\d-\d\d$/.test(date) ||
    Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date)) {
    throw Error("Use a valid YYYY-MM-DD date or Unreleased");
  }
  if (tag !== undefined && (tag !== "v" + version || date === "Unreleased" || current !== first)) {
    throw Error("Tag must match a finalized top changelog entry");
  }
  const start = current.index! + current[0].length;
  const notes = markdown.slice(start, headings[headings.indexOf(current) + 1]?.index).trim();
  if (!notes || !/^- /m.test(notes)) throw Error("Missing release notes");
  return notes + "\n";
}

if (import.meta.main) {
  const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");
  const { version } = pkg;
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && ["--notes", "--html"].includes(args[0]!)) &&
      !(args.length === 2 && args[0] === "--tag")) throw Error("Expected --notes, --html or --tag vX.Y.Z");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Expected a stable semantic version");
  const skill = read("skill/SKILL.md");
  if (skill.match(/^version: (.+)$/m)?.[1] !== version || !skill.includes(`(v${version})`)) {
    throw Error("Update the core skill version and heading");
  }
  const lock = Bun.JSONC.parse(read("bun.lock")) as { workspaces: { "": { name: string; version?: string } } };
  const root = lock.workspaces[""];
  if (root.name !== pkg.name || (root.version && root.version !== version)) throw Error("Stale lockfile metadata");
  const notes = releaseNotes(read("CHANGELOG.md"), version, args[1]);
  if (args[0] === "--notes") process.stdout.write(notes);
  else if (args[0] === "--html") process.stdout.write(Bun.markdown.html(notes));
  else console.log(`Package, core skill and changelog agree on ${version}. Checked root lock metadata. No publication performed.`);
}
