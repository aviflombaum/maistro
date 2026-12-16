import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("shared maintainer skills preserve authored changes across repeat installs", () => {
  const home = mkdtempSync(join(tmpdir(), "maintainer-test-"));
  mkdirSync(join(home, ".codex/skills"), { recursive: true });
  const run = () => Bun.spawnSync([process.execPath, join(import.meta.dir, "../scripts/install-maintainer-skills.ts")],
    { env: { ...process.env, HOME: home } }).exitCode;
  expect(run()).toBe(0);
  expect(run()).toBe(0);
  const canonical = join(home, ".agents/skills/maistro-release/SKILL.md");
  const link = join(home, ".codex/skills/maistro-release/SKILL.md");
  expect(realpathSync(link)).toBe(realpathSync(canonical));
  writeFileSync(canonical, "personal");
  expect(run()).toBe(1);
  expect(readFileSync(link, "utf8")).toBe("personal");
});
