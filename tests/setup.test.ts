import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installSkill } from "../src/setup.ts";

const home = mkdtempSync(join(tmpdir(), "maistro-test-home-"));
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const env = {
  ...process.env,
  HOME: home,
  MAISTRO_STATE_DIR: undefined,
  MAISTRO_DB_FILE: undefined,
  MAISTRO_STATE_FILE: undefined,
  MAISTRO_PORT: "59472",
};

test("install replaces dangling links and preserves authored skills", () => {
  const target = join(home, "linked");
  const source = join(import.meta.dir, "..", "skill");
  symlinkSync(join(home, "missing"), target);
  expect(installSkill(source, target, "symlink")).toBe("Linked");
  expect(existsSync(join(target, "SKILL.md"))).toBe(true);
  const custom = join(home, "custom");
  mkdirSync(custom);
  writeFileSync(join(custom, "SKILL.md"), "custom");
  expect(installSkill(source, custom, "copy")).toBe("Kept existing");
  expect(readFileSync(join(custom, "SKILL.md"), "utf8")).toBe("custom");
});

test("a custom port keeps the ledger after reopening", () => {
  const probe = Bun.spawnSync([process.execPath, "-e", `
    import { PaletteStore } from "./src/store.ts";
    import { getDefaultPort } from "./src/config.ts";
    import { homedir } from "node:os";
    if (homedir() !== process.env.HOME) throw Error("wrong home");
    const store = new PaletteStore(getDefaultPort());
    if (!store.persisted || !store.dbPath.startsWith(homedir()+"/")) throw Error("unexpected db");
    store.createScreen({ mode: "show", workspace: "test", spec: { title: "saved", blocks: [] } });
    store.close();
    const reopened = new PaletteStore(getDefaultPort());
    console.log(reopened.listScreens()[0].title);
    reopened.close();
  `], { env });
  expect(probe.stderr.toString()).toBe("");
  expect(probe.stdout.toString().trim()).toBe("saved");
});

test.skipIf(process.platform !== "darwin")("setup preview respects opt-outs without writing config", () => {
  const preview = Bun.spawnSync([process.execPath, "bin/maistro.ts", "setup", "--omakase",
    "--dry-run", "--no-open", "--no-starter-skills"], { env });
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout.toString()).toContain("Preview only");
  expect(preview.stdout.toString()).not.toContain("Welcome screen");
  expect(preview.stdout.toString()).not.toContain("starter skills");
  expect(existsSync(join(home, ".config/maistro/config.json"))).toBe(false);
});

test("strict doctor rejects an unrelated HTTP server", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true }) });
  try {
    const proc = Bun.spawn([process.execPath, "bin/maistro.ts", "doctor", "--json", "--strict"],
      { env: { ...env, MAISTRO_PORT: String(server.port) } });
    const result = await new Response(proc.stdout).json();
    expect(await proc.exited).toBe(1);
    expect(result.checks).toContainEqual(expect.objectContaining({ name: "Daemon", status: "fail" }));
  } finally {
    await server.stop(true);
  }
});
