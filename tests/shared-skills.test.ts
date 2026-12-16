import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installSharedSkill } from "../src/shared-skills.ts";

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "shared-skills-"));
  const source = join(home, "source/delegate-claude");
  for (const folder of [source, join(home, ".claude"), join(home, ".codex"), join(home, ".gemini/antigravity")]) {
    mkdirSync(folder, { recursive: true });
  }
  const write = (text: string) => writeFileSync(join(source, "SKILL.md"), text);
  write("v1");
  return { home, source, write, install: () => installSharedSkill(home, source) };
}

test("one global snapshot, across upgrades, without self-links", () => {
  const { home, install, write } = fixture();
  const global = install();
  const original = realpathSync(global);
  expect(existsSync(join(home, ".claude/skills/delegate-claude"))).toBe(false);
  write("v2");
  install();
  expect(realpathSync(global)).not.toBe(original);
  expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("v1");
  for (const dir of [".codex", ".gemini", ".gemini/antigravity"]) {
    expect(realpathSync(join(home, dir, "skills/delegate-claude"))).toBe(realpathSync(global));
  }
  writeFileSync(join(global, "SKILL.md"), "my changes");
  expect(install).toThrow("Preserved modified");
  expect(readFileSync(join(global, "SKILL.md"), "utf8")).toBe("my changes");
});

test("repair dangling links, retain custom harness skills and extra files", () => {
  const { home, install } = fixture();
  const folder = join(home, ".codex/skills/delegate-claude");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), "authored");
  mkdirSync(join(home, ".agents/skills"), { recursive: true });
  const global = join(home, ".agents/skills/delegate-claude");
  symlinkSync(join(home, "missing"), global);
  expect(install).toThrow("Preserved conflicting");
  expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toBe("authored");
  writeFileSync(join(global, "extra"), "mine");
  expect(install).toThrow("Preserved modified");
});

for (const target of ["claude", "codex", "agy"]) {
  test(`${target} examples block self-delegation and honor explicit model overrides`, () => {
    const text = readFileSync(join(import.meta.dir, "../starter-skills", "delegate-" + target, "SKILL.md"), "utf8");
    const script = text.split("```sh\n")[1]!.split("```")[0]!;
    const dir = mkdtempSync(join(tmpdir(), "delegate-"));
    writeFileSync(join(dir, target), '#!/bin/sh\necho "$AGENT_DELEGATION_CHAIN $*"\n', { mode: 0o700 });
    const caller = target === "codex" ? "agy" : "codex";
    const run = (chain: string, model: string, action = "review") => Bun.spawnSync(["/bin/bash", "-c", script], {
      env: { PATH: dir + ":/usr/bin:/bin", AGENT_DELEGATION_CHAIN: chain, caller, prompt: "test", model, session: "id", action },
    });
    expect(run(target, "x").exitCode).toBe(1);
    for (const action of ["review", "edit", "resume"]) {
      const result = run("", "override", action);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toStartWith(caller + " ");
      expect(result.stdout.toString()).toContain("--model override");
      expect(result.stdout.toString().trim().split("\n")).toHaveLength(1);
    }
    if (target === "claude") expect(run("", "").stdout.toString()).toContain("--model opus");
  });
}
