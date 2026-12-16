import { cpSync, existsSync, lstatSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { CONFIG_PATH, getStateDir, loadConfig, saveConfig } from "./config.ts";
import { buildOpenUiArgs, findNativeAppPath } from "./open-ui.ts";

interface DoctorCheck {
  name: string;
  status: "ok" | "warn" | "fail";
  detail: string;
}

function whichBin(name: string, fallbacks: string[] = []): string | null {
  const fromPath = Bun.which(name);
  if (fromPath) return fromPath;
  for (const candidate of fallbacks) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function getCmuxBin(): string | null {
  return whichBin("cmux", ["/Applications/cmux.app/Contents/Resources/bin/cmux"]);
}

function getClaudeBin(): string | null {
  return whichBin("claude", [
    join(homedir(), ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ]);
}

function getCodexBin(): string | null {
  return whichBin("codex", ["/opt/homebrew/bin/codex", "/usr/local/bin/codex"]);
}

function linkOrCopySkill(sourceDir: string, targetDir: string, mode: "symlink" | "copy"): boolean {
  if (!existsSync(sourceDir)) return false;
  mkdirSync(join(targetDir, ".."), { recursive: true });
  if (existsSync(targetDir)) {
    try {
      const stat = lstatSync(targetDir);
      if (stat.isSymbolicLink()) {
        unlinkSync(targetDir);
      } else {
        // Don't overwrite an existing user-authored skill directory
        return false;
      }
    } catch {
      return false;
    }
  }
  if (mode === "symlink") {
    symlinkSync(sourceDir, targetDir);
  } else {
    cpSync(sourceDir, targetDir, { recursive: true });
  }
  return true;
}

export async function runDoctor(opts: { port: number; launchdPlist: string; json?: boolean }): Promise<boolean> {
  const checks: DoctorCheck[] = [];
  const baseHttp = `http://127.0.0.1:${opts.port}`;

  // 1. macOS
  if (process.platform === "darwin") {
    const swVers = Bun.spawnSync(["sw_vers", "-productVersion"], { stdout: "pipe", stderr: "pipe" });
    const ver = swVers.stdout.toString("utf8").trim() || "darwin";
    checks.push({ name: "macOS", status: "ok", detail: `macOS ${ver}` });
  } else {
    checks.push({ name: "macOS", status: "fail", detail: `Unsupported platform (${process.platform}); macOS 13+ required` });
  }

  // 2. Bun
  checks.push({ name: "Bun", status: "ok", detail: `v${Bun.version}` });

  // 3. cmux (prerequisite)
  const cmux = getCmuxBin();
  checks.push(
    cmux
      ? { name: "cmux", status: "ok", detail: cmux }
      : { name: "cmux", status: "fail", detail: "Not found — install cmux (https://cmux.dev) and ensure CLI is available" }
  );

  // 4. swiftc (for mAIstro.app)
  const swiftc = whichBin("swiftc");
  checks.push(
    swiftc
      ? { name: "swiftc", status: "ok", detail: swiftc }
      : { name: "swiftc", status: "warn", detail: "Not found — install Xcode CLT (`xcode-select --install`) to build mAIstro.app" }
  );

  // 5. Daemon
  try {
    const res = await fetch(`${baseHttp}/api/status`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const data = (await res.json()) as { version?: string; pid?: number; screenCount?: number };
      checks.push({
        name: "Daemon",
        status: "ok",
        detail: `Running v${data.version ?? "?"} on ${baseHttp} (pid ${data.pid ?? "?"}, ${data.screenCount ?? 0} screens)`,
      });
    } else {
      checks.push({ name: "Daemon", status: "warn", detail: `HTTP ${res.status} at ${baseHttp}` });
    }
  } catch {
    checks.push({ name: "Daemon", status: "warn", detail: `Not running at ${baseHttp} (run \`maistro setup\` or \`maistro install\`)` });
  }

  // 6. LaunchAgent
  checks.push(
    existsSync(opts.launchdPlist)
      ? { name: "LaunchAgent", status: "ok", detail: opts.launchdPlist }
      : { name: "LaunchAgent", status: "warn", detail: "Not installed (run `maistro install`)" }
  );

  // 7. Native macOS App
  const nativeApp = findNativeAppPath();
  checks.push(
    nativeApp
      ? { name: "mAIstro.app", status: "ok", detail: nativeApp }
      : { name: "mAIstro.app", status: "warn", detail: "Not installed — run `bun run install:app` or `maistro setup`" }
  );

  // 8. State & Config
  const stateDir = getStateDir();
  const dbPath = join(stateDir, "palette.db");
  checks.push({
    name: "State DB",
    status: existsSync(dbPath) ? "ok" : "warn",
    detail: existsSync(dbPath) ? dbPath : `${dbPath} (will be created on first daemon start)`,
  });

  const cfg = loadConfig();
  checks.push({
    name: "Config",
    status: "ok",
    detail: `${existsSync(CONFIG_PATH) ? CONFIG_PATH : "defaults"} (userName="${cfg.userName}")`,
  });

  // 9. Agent Skills & CLIs
  const skillPath = join(homedir(), ".agents", "skills", "maistro", "SKILL.md");
  checks.push(
    existsSync(skillPath)
      ? { name: "maistro skill", status: "ok", detail: join(homedir(), ".agents", "skills", "maistro") }
      : { name: "maistro skill", status: "warn", detail: "Not linked in ~/.agents/skills/maistro (run `maistro setup`)" }
  );

  const clis: string[] = [];
  if (getClaudeBin()) clis.push("claude");
  if (getCodexBin()) clis.push("codex");
  checks.push({
    name: "Agent CLIs",
    status: clis.length > 0 ? "ok" : "warn",
    detail: clis.length > 0 ? clis.join(", ") : "Neither `claude` nor `codex` detected on PATH",
  });

  const hasFail = checks.some((c) => c.status === "fail");

  if (opts.json) {
    console.log(JSON.stringify({ ok: !hasFail, checks }, null, 2));
    return !hasFail;
  }

  console.log("\n  mAIstro doctor\n");
  for (const c of checks) {
    const icon = c.status === "ok" ? "✓" : c.status === "warn" ? "!" : "✗";
    console.log(`  ${icon}  ${c.name.padEnd(15)} ${c.detail}`);
  }
  console.log("");
  return !hasFail;
}

export async function runSetup(opts: {
  repoRoot: string;
  port: number;
  omakaseFlag: boolean;
  installDaemon: () => Promise<void>;
  ensureDaemon: () => Promise<void>;
}): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("mAIstro currently requires macOS 13+.");
  }

  const currentCfg = loadConfig();
  const hasCmux = Boolean(getCmuxBin());
  const hasSwiftc = Boolean(whichBin("swiftc"));
  const hasClaude = Boolean(getClaudeBin());
  const hasCodex = Boolean(getCodexBin());

  console.log("\n  mAIstro setup\n");
  console.log(`  Preflight: macOS ✓  Bun v${Bun.version} ✓  cmux ${hasCmux ? "✓" : "✗ (required)"}  swiftc ${hasSwiftc ? "✓" : "–"}`);
  if (!hasCmux) {
    console.log("  Note: cmux was not found. Install cmux (https://cmux.dev) for Live Agents & dispatch.\n");
  }

  let mode: "omakase" | "configure" = opts.omakaseFlag ? "omakase" : "omakase";
  let userName = currentCfg.userName;
  let doDaemon = true;
  let doNativeApp = hasSwiftc;
  let doCoreSkill = true;
  let doStarterSkills = hasClaude || hasCodex;
  let extraSkillDirs = [...currentCfg.extraSkillDirs];
  let doWelcomeScreen = true;

  if (!opts.omakaseFlag && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const ask = async (prompt: string, defaultVal: string): Promise<string> => {
        const answer = (await rl.question(`  ${prompt} [${defaultVal}]: `)).trim();
        return answer || defaultVal;
      };
      const askYesNo = async (prompt: string, defaultYes: boolean): Promise<boolean> => {
        const hint = defaultYes ? "Y/n" : "y/N";
        const answer = (await rl.question(`  ${prompt} (${hint}): `)).trim().toLowerCase();
        if (!answer) return defaultYes;
        return answer === "y" || answer === "yes";
      };

      console.log("  Choose setup style:");
      console.log("    1) Omakase (Recommended) — Daemon + mAIstro.app + skills + welcome screen");
      console.log("    2) Configure             — Pick each component & customize settings\n");
      const choice = await ask("Style (1 or 2)", "1");
      mode = choice === "2" ? "configure" : "omakase";

      if (mode === "configure") {
        console.log("");
        userName = await ask("Display name", currentCfg.userName);
        doDaemon = await askYesNo("Install persistent macOS LaunchAgent daemon?", true);
        if (hasSwiftc) {
          doNativeApp = await askYesNo("Build & install native ~/Applications/mAIstro.app?", true);
        }
        doCoreSkill = await askYesNo("Install `maistro` agent skill (~/.agents/skills/maistro)?", true);
        if (hasClaude || hasCodex) {
          doStarterSkills = await askYesNo(
            `Install starter delegate skills (${[hasClaude && "delegate-claude", hasCodex && "delegate-codex"].filter(Boolean).join(", ")})?`,
            true
          );
        }
        const extraRaw = await ask(
          "Extra skill directories (comma-separated, optional)",
          extraSkillDirs.join(",")
        );
        extraSkillDirs = extraRaw
          ? extraRaw.split(",").map((s) => s.trim()).filter(Boolean)
          : [];
        doWelcomeScreen = await askYesNo("Open mAIstro with a live Welcome screen?", true);
      }
    } finally {
      rl.close();
    }
  }

  console.log(`\n  Running ${mode === "omakase" ? "Omakase" : "Custom"} setup...\n`);

  // 1. Save minimal config
  saveConfig({
    userName,
    extraSkillDirs,
    ...(currentCfg.port ? { port: currentCfg.port } : {}),
  });
  console.log(`  ✓ Saved config -> ${CONFIG_PATH}`);

  // 2. Ensure UI bundle exists
  const uiIndex = join(opts.repoRoot, "dist", "ui", "index.html");
  if (!existsSync(uiIndex)) {
    console.log("  • Building UI bundle...");
    const uiRes = Bun.spawnSync(["bun", "run", "build:ui"], { cwd: opts.repoRoot, stdout: "inherit", stderr: "inherit" });
    if (uiRes.exitCode !== 0) throw new Error("UI build failed.");
  }

  // 3. Daemon LaunchAgent
  if (doDaemon) {
    await opts.installDaemon();
  } else {
    await opts.ensureDaemon();
  }

  // 4. Native macOS App
  if (doNativeApp && hasSwiftc) {
    console.log("  • Building native ~/Applications/mAIstro.app...");
    const appRes = Bun.spawnSync(["bun", "run", "install:app"], {
      cwd: opts.repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (appRes.exitCode === 0) {
      console.log("  ✓ Installed ~/Applications/mAIstro.app");
    } else {
      console.log(`  ! Skipped mAIstro.app build: ${appRes.stderr.toString("utf8").trim()}`);
    }
  }

  // 5. Core `maistro` skill
  if (doCoreSkill) {
    const srcSkill = join(opts.repoRoot, "skill");
    const agentSkillTarget = join(homedir(), ".agents", "skills", "maistro");
    linkOrCopySkill(srcSkill, agentSkillTarget, "symlink");
    console.log(`  ✓ Linked skill -> ${agentSkillTarget}`);

    // Also link into Claude Code / Codex skill dirs if those harnesses are present
    for (const harnessDir of [join(homedir(), ".claude"), join(homedir(), ".codex")]) {
      if (existsSync(harnessDir)) {
        const target = join(harnessDir, "skills", "maistro");
        if (linkOrCopySkill(srcSkill, target, "symlink")) {
          console.log(`  ✓ Linked skill -> ${target}`);
        }
      }
    }
  }

  // 6. Optional starter companion skills
  if (doStarterSkills) {
    const starterRoot = join(opts.repoRoot, "starter-skills");
    const starters: Array<{ name: string; enabled: boolean }> = [
      { name: "delegate-claude", enabled: hasClaude },
      { name: "delegate-codex", enabled: hasCodex },
    ];
    for (const s of starters) {
      if (!s.enabled) continue;
      const src = join(starterRoot, s.name);
      const dst = join(homedir(), ".agents", "skills", s.name);
      if (linkOrCopySkill(src, dst, "copy")) {
        console.log(`  ✓ Installed starter skill -> ${dst}`);
      } else {
        console.log(`  • Kept existing skill at ${dst}`);
      }
    }
  }

  // 7. Welcome screen + open UI
  if (doWelcomeScreen) {
    await opts.ensureDaemon();
    const baseHttp = `http://127.0.0.1:${opts.port}`;
    try {
      const res = await fetch(`${baseHttp}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "show",
          workspace: "welcome",
          tag: "onboarding",
          silent: true,
          open: false,
          spec: {
            title: `Welcome to mAIstro, ${userName}`,
            subtitle: "Your native macOS + cmux orchestration inbox is live.",
            blocks: [
              {
                kind: "metrics",
                id: "setup-status",
                title: "Environment Ready",
                items: [
                  { label: "Daemon", value: `:${opts.port}`, tone: "green", hint: "LaunchAgent active" },
                  { label: "Native App", value: findNativeAppPath() ? "Installed" : "Browser", tone: "info" },
                  { label: "cmux", value: hasCmux ? "Detected" : "Missing", tone: hasCmux ? "green" : "amber" },
                ],
              },
              {
                kind: "code",
                id: "first-ask",
                title: "Try your first interactive screen",
                lang: "bash",
                code: `maistro ask <<'EOF'\n{\n  "title": "Pick a cache layer",\n  "blocks": [\n    {\n      "kind": "choice",\n      "id": "cache",\n      "title": "Backend",\n      "options": [\n        { "value": "sqlite", "label": "SQLite (WAL)", "recommended": true },\n        { "value": "redis", "label": "Redis" }\n      ]\n    }\n  ]\n}\nEOF`,
              },
            ],
          },
        }),
      });
      const data = (await res.json()) as { url?: string };
      const openUrl = data.url || `${baseHttp}/`;
      Bun.spawn(["/usr/bin/open", ...buildOpenUiArgs(openUrl)], { stdout: "ignore", stderr: "ignore" });
      console.log(`  ✓ Opened Welcome screen -> ${openUrl}`);
    } catch {
      // Non-fatal
    }
  }

  console.log("\n  Done! Run `maistro doctor` anytime to verify your setup.\n");
}
