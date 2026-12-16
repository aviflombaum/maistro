import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

test.skipIf(process.platform !== "darwin")("Apple Bash installer handles direct, piped and unattended setup", () => {
  const dir = mkdtempSync(join(tmpdir(), "maistro installer "));
  const repo = join(dir, "candidate");
  const prefix = join(dir, ".bun");
  const transcript = join(dir, "args");
  const env = {
    HOME: dir,
    BUN_INSTALL: prefix,
    PATH: `${dir}:/usr/bin:/bin`,
    MAISTRO_BROWSER: "1",
    MAISTRO_REPO_URL: repo,
    MAISTRO_PORT: "59481",
    MAISTRO_STATE_DIR: join(dir, "state"),
    INSTALLER: join(root, "scripts/install.sh"),
    CLI: join(root, "bin/maistro.ts"),
  };
  mkdirSync(join(repo, "bin"), { recursive: true });
  symlinkSync(process.execPath, join(dir, "bun"));
  // Use real git, bun link and readline. The fixture always appends --dry-run
  // before entering the real CLI so no launchctl or global edits can occur.
  writeFileSync(join(repo, "package.json"), JSON.stringify({
    name: "maistro", version: "0.0.0", bin: { maistro: "./bin/maistro.ts" },
  }));
  writeFileSync(join(repo, "bin/maistro.ts"), `#!/bin/bash
echo "$*" >> "$HOME/args"
if [[ -f "$HOME/fail" ]]; then exit 42; fi
exec bun "$CLI" "$@" --dry-run --no-starter-skills
`, { mode: 0o755 });
  writeFileSync(join(dir, "maistro"), "#!/bin/bash\\nexit 99\\n", { mode: 0o755 });
  const run = (cmd: string[], expected = 0, path = env.PATH) => {
    const res = Bun.spawnSync(cmd, { cwd: repo, env: { ...env, PATH: path }, timeout: 15000 });
    const output = res.stdout.toString() + res.stderr.toString();
    expect(res.exitCode, output).toBe(expected);
    return output;
  };
  const scenario = (name: string, args: string, code = 0) => {
    writeFileSync(transcript, "");
    const output = run(["/usr/bin/expect", join(import.meta.dir, "install.exp"), name], code,
      name === "missing" ? "/usr/bin:/bin" : env.PATH);
    expect(readFileSync(transcript, "utf8").trim(), output).toBe(args);
    return output;
  };

  run(["git", "init", "-b", "main"]);
  run(["git", "add", "."]);
  run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "fixture"]);
  // The release artifact must install the tested revision, even if main moved.
  const revision = run(["git", "rev-parse", "HEAD"]).trim();
  const candidate = join(dir, "release.sh");
  writeFileSync(candidate, readFileSync(env.INSTALLER, "utf8").replace("SOURCE_REVISION=''", `SOURCE_REVISION='${revision}'`));
  env.INSTALLER = candidate;
  run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-m", "future"]);
  scenario("missing", "", 1);
  for (const name of ["direct", "direct-delayed"]) {
    expect(scenario(name, "setup")).toContain("Preview only");
  }
  scenario("direct-invalid", "setup", 1);
  mkdirSync(join(dir, ".codex"));
  expect(scenario("direct-routing", "setup")).not.toContain("· prompt routing");
  const custom = scenario("direct-configure", "setup");
  expect(custom).toContain("Running Custom");
  expect(custom).not.toContain("· prompt routing");
  for (const name of ["delayed", "blank"]) {
    expect(scenario(name, "setup --omakase --no-prompt-routing")).toContain("Preview only");
  }
  expect(scenario("route", "setup --omakase --prompt-routing")).toContain("· prompt routing");
  const pending = scenario("configure", "");
  expect(pending).toContain("Setup pending");
  expect(pending).toContain(prefix.replaceAll(" ", "\\ ") + "/bin/maistro setup");
  for (const name of ["invalid", "eof", "route-eof"]) scenario(name, "", 1);
  scenario("cancel", "", 130);
  writeFileSync(transcript, "");
  // Drop the controlling terminal, not just stdin. /dev/tty can still appear readable.
  const unattended = run(["/usr/bin/python3", "-c",
    'import subprocess,sys; sys.exit(subprocess.call(["/bin/bash",sys.argv[1]],stdin=subprocess.DEVNULL,start_new_session=True))',
    env.INSTALLER]);
  expect(unattended).toContain("Preview only");
  expect(readFileSync(transcript, "utf8").trim()).toBe("setup --omakase --no-open --no-prompt-routing");
  writeFileSync(join(dir, "fail"), "");
  expect(scenario("failure", "setup --omakase --no-prompt-routing", 42)).not.toContain("Done!");
  expect(run(["git", "-C", join(dir, ".local/share/maistro"), "rev-parse", "HEAD"]).trim()).toBe(revision);
  expect(existsSync(join(dir, ".config/maistro/config.json"))).toBe(false);
}, 60000);
