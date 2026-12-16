import { installSharedSkill, SkillConflict } from "./shared-skills.ts";
import { packaged } from "./runtime.ts";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import pkg from "../package.json";
import { CONFIG_PATH, getSocketPath, getStateDir, inspectConfigFile, loadConfig, saveConfig } from "./config.ts";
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

function getGhosttyBin(): string | null {
  return whichBin("ghostty", [
    "/Applications/Ghostty.app/Contents/MacOS/ghostty",
    "/opt/homebrew/bin/ghostty",
  ]);
}

function getRexBin(): string | null {
  return whichBin("rex", [
    ...(process.env.REX_BIN_DIR ? [join(process.env.REX_BIN_DIR, "rex")] : []),
    join(
      homedir(),
      "Library",
      "Application Support",
      "com.superlogical.rex",
      "RexServer",
      "Versions",
      "Current",
      "Rex Server.app",
      "Contents",
      "MacOS",
      "rex",
    ),
    "/Applications/Rex.app/Contents/MacOS/rex",
    "/opt/homebrew/bin/rex",
  ]);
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

export const PROMPT_ROUTING_START = "<!-- maistro:start -->";
export const PROMPT_ROUTING_END = "<!-- maistro:end -->";
export const PROMPT_ROUTING_BLOCK = `${PROMPT_ROUTING_START}
## UI & Decisions (\`maistro\`)
Prefer \`maistro ask --open\` for architecture/product decisions, plans, audits, and multi-part questions instead of dumping long Markdown reports or multi-question walls in terminal chat. When starting approved work from chat, call \`maistro start <screenId>\` so **In Progress** stays accurate, and keep terminal replies concise (1–4 lines) with a fallback HTTP link to the screen.
${PROMPT_ROUTING_END}`;

export function getGlobalPromptTargets(home = homedir()): Array<{ harness: string; dir: string; file: string }> {
  return [
    { harness: "Claude Code", dir: join(home, ".claude"), file: join(home, ".claude", "CLAUDE.md") },
    { harness: "Codex", dir: join(home, ".codex"), file: join(home, ".codex", "AGENTS.md") },
    { harness: "Gemini / Antigravity", dir: join(home, ".gemini"), file: join(home, ".gemini", "GEMINI.md") },
  ].filter((t) => existsSync(t.dir));
}

export function upsertPromptRoutingBlock(filePath: string): "updated" | "added" | "unchanged" {
  mkdirSync(join(filePath, ".."), { recursive: true });
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  const blockRegex = new RegExp(
    `${PROMPT_ROUTING_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${PROMPT_ROUTING_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
  );
  if (blockRegex.test(existing)) {
    const next = existing.replace(blockRegex, PROMPT_ROUTING_BLOCK);
    if (next === existing) return "unchanged";
    writeFileSync(filePath, next, "utf8");
    return "updated";
  }
  const sep = existing.length === 0 ? "" : existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  writeFileSync(filePath, `${existing}${sep}${PROMPT_ROUTING_BLOCK}\n`, "utf8");
  return "added";
}

export function removePromptRoutingBlocks(home = homedir()): number {
  const candidates = [
    join(home, ".claude", "CLAUDE.md"),
    join(home, ".codex", "AGENTS.md"),
    join(home, ".gemini", "GEMINI.md"),
  ];
  const blockRegex = new RegExp(
    `\\n?${PROMPT_ROUTING_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${PROMPT_ROUTING_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`,
    "g",
  );
  let removed = 0;
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const existing = readFileSync(filePath, "utf8");
      if (!existing.includes(PROMPT_ROUTING_START)) continue;
      const cleaned = existing.replace(blockRegex, "\n").replace(/\n{3,}/g, "\n\n").trimEnd();
      writeFileSync(filePath, cleaned ? `${cleaned}\n` : "", "utf8");
      removed++;
    } catch {}
  }
  return removed;
}

export function installSkill(source: string, target: string, mode: "symlink" | "copy") {
  if (!existsSync(join(source, "SKILL.md"))) throw new Error("Missing skill at " + source);
  mkdirSync(join(target, ".."), { recursive: true });
  const current = lstatSync(target, { throwIfNoEntry: false });
  if (current) {
    if (!current.isSymbolicLink() || existsSync(target)) return "Kept existing";
    unlinkSync(target); // Only replace dangling links.
  }
  if (mode === "symlink") symlinkSync(source, target);
  else cpSync(source, target, { recursive: true });
  return mode === "symlink" ? "Linked" : "Copied";
}

function checkPlatform(): DoctorCheck[] {
  const version = process.platform === "darwin"
    ? Bun.spawnSync(["/usr/bin/sw_vers", "-productVersion"]).stdout.toString().trim()
    : process.platform;
  return [
    { name: "macOS", status: parseInt(version, 10) >= 26 ? "ok" : "fail", detail: version + " (requires macOS 26+)" },
    { name: "Bun", status: Bun.semver.satisfies(Bun.version, ">=1.4.0") ? "ok" : "fail", detail: Bun.version + " (requires 1.4+)" },
  ];
}

function swiftCompiler() {
  if (process.platform !== "darwin") return null;
  const path = whichBin("swiftc");
  if (!path) return null;
  const probe = Bun.spawnSync([path, "-version"], { stdin: "ignore", timeout: 5000 });
  return probe.exitCode === 0 ? path : null;
}

export async function runDoctor(opts: { port: number; launchdPlist: string; strict?: boolean; json?: boolean }): Promise<boolean> {
  const checks: DoctorCheck[] = [];
  const baseHttp = `http://127.0.0.1:${opts.port}`;

  checks.push(...checkPlatform());

  // 3. Supported terminal (Ghostty, Rex, or cmux)
  const cmux = getCmuxBin();
  const ghostty = getGhosttyBin();
  const rex = getRexBin();
  const terminals = [
    ghostty && `Ghostty (${ghostty})`,
    rex && `Rex (${rex})`,
    cmux && `cmux (${cmux})`,
  ].filter(Boolean);
  checks.push(
    terminals.length > 0
      ? { name: "terminal", status: "ok", detail: terminals.join(", ") }
      : {
          name: "terminal",
          status: "warn",
          detail:
            "Neither Ghostty, Rex, nor cmux found — install Ghostty (https://ghostty.org), Rex (https://www.superlogical.com/rex), or cmux (https://cmux.dev) for Live Agents & dispatch",
        },
  );

  // 4. swiftc (for mAIstro.app)
  const swiftc = packaged ? "Prebuilt" : process.env.MAISTRO_BROWSER === "1" ? "Browser mode (skipped)" : swiftCompiler();
  checks.push(
    swiftc
      ? { name: "swiftc", status: "ok", detail: swiftc }
      : { name: "swiftc", status: "warn", detail: "Not found — install Xcode CLT (`xcode-select --install`) to build mAIstro.app" }
  );

  const unhealthy = opts.strict ? "fail" : "warn";
  let daemonPid: number | undefined;
  try {
    const res = await fetch(`${baseHttp}/api/status`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json() as { ok?: boolean; port?: number; persisted?: boolean; version?: string; pid?: number };
    if (!data.ok || data.port !== opts.port || !data.pid || !data.version || typeof data.persisted !== "boolean") {
      throw new Error("Unexpected daemon response");
    }
    daemonPid = data.pid;
    const versionMatches = data.version === pkg.version;
    const versionNote = versionMatches ? "" : `, CLI is v${pkg.version} — run maistro upgrade or maistro stop`;
    checks.push({
      name: "Daemon",
      status: data.persisted && versionMatches ? "ok" : unhealthy,
      detail: `v${data.version} on ${baseHttp} (pid ${daemonPid}, ${data.persisted ? "persistent" : "memory only"}${versionNote})`,
    });
  } catch (error) {
    checks.push({ name: "Daemon", status: unhealthy, detail: `${baseHttp} unavailable (${error}). Run maistro install` });
  }

  const installed = existsSync(opts.launchdPlist);
  let plistBrokenArg: string | undefined;
  if (installed) {
    try {
      const plistRaw = readFileSync(opts.launchdPlist, "utf8");
      const argsBlock = plistRaw.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? "";
      const progArgs = Array.from(argsBlock.matchAll(/<string>([^<]+)<\/string>/g)).map((m) => m[1]!.trim());
      plistBrokenArg = progArgs.find((p) => p.startsWith("/") && !existsSync(p));
    } catch {}
  }
  const job = installed && process.platform === "darwin"
    ? Bun.spawnSync(["/bin/launchctl", "print", `gui/${process.getuid?.()}/dev.maistro.daemon`])
    : null;
  const pid = job?.stdout.toString().match(/^\s*pid = (\d+)/m)?.[1];
  const managed = !!daemonPid && Number(pid) === daemonPid && !plistBrokenArg;
  checks.push({
    name: "LaunchAgent",
    status: managed ? "ok" : installed ? unhealthy : "warn",
    detail: plistBrokenArg
      ? `Missing path in plist (${plistBrokenArg}) — run maistro install to repair`
      : managed
        ? opts.launchdPlist
        : installed
          ? "Installed but not serving this port. Check launchctl or run maistro install"
          : "Not installed (ad hoc mode)",
  });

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

  const sockPath = getSocketPath();
  if (sockPath) {
    checks.push({
      name: "Unix Socket",
      status: existsSync(sockPath) ? "ok" : daemonPid ? "warn" : "warn",
      detail: existsSync(sockPath) ? sockPath : `${sockPath} (bound on daemon start)`,
    });
  }

  const cfgStatus = inspectConfigFile();
  const cfg = loadConfig();
  checks.push(
    cfgStatus.valid
      ? {
          name: "Config",
          status: "ok",
          detail: `${cfgStatus.exists ? CONFIG_PATH : "defaults"} (userName="${cfg.userName}")`,
        }
      : {
          name: "Config",
          status: unhealthy,
          detail: `Invalid JSON in ${CONFIG_PATH} (${cfgStatus.error}) — standaloneQA disabled until fixed`,
        },
  );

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
  dryRun?: boolean;
  noOpen?: boolean;
  noStarters?: boolean;
  promptRouting?: boolean;
  noPromptRouting?: boolean;
  installDaemon: () => Promise<void>;
  ensureDaemon: () => Promise<void>;
}): Promise<void> {
  const unsupported = checkPlatform().filter(c => c.status === "fail");
  if (unsupported.length) throw new Error(unsupported.map(c => c.detail).join(", "));

  const currentCfg = loadConfig();
  const hasCmux = Boolean(getCmuxBin());
  const hasGhostty = Boolean(getGhosttyBin());
  const hasRex = Boolean(getRexBin());
  const hasTerminal = hasGhostty || hasRex || hasCmux;
  const terminalSummary =
    [hasGhostty && "Ghostty", hasRex && "Rex", hasCmux && "cmux"].filter(Boolean).join(" + ") || "none";
  const hasSwiftc = !packaged && process.env.MAISTRO_BROWSER !== "1" && Boolean(swiftCompiler());
  const hasClaude = Boolean(getClaudeBin());
  const hasCodex = Boolean(getCodexBin());
  const starters = [
    hasClaude && "delegate-claude",
    hasCodex && "delegate-codex",
    whichBin("agy", [join(homedir(), ".local/bin/agy")]) && "delegate-agy",
  ].filter((name): name is string => Boolean(name));

  console.log("\n  mAIstro setup\n");
  console.log(
    `  Preflight: macOS ✓  Bun v${Bun.version} ✓  Terminal ${hasTerminal ? `${terminalSummary} ✓` : "none (optional)"}  swiftc ${hasSwiftc ? "✓" : "–"}`,
  );
  if (!hasTerminal) {
    console.log("  Note: Neither Ghostty, Rex, nor cmux was found. Install Ghostty, Rex, or cmux for Live Agents & dispatch.\n");
  }

  let mode: "omakase" | "configure" = "omakase";
  let userName = currentCfg.userName;
  let doDaemon = true;
  let doNativeApp = hasSwiftc;
  let doCoreSkill = true;
  let doStarterSkills = !opts.noStarters && starters.length > 0;
  const promptTargets = getGlobalPromptTargets();
  let doPromptRouting = Boolean(opts.promptRouting) && !opts.noPromptRouting && promptTargets.length > 0;
  let extraSkillDirs = [...currentCfg.extraSkillDirs];
  let doWelcomeScreen = !opts.noOpen;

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
      if (choice !== "1" && choice !== "2") throw new Error("Expected 1 or 2. Run maistro setup to resume.");
      mode = choice === "2" ? "configure" : "omakase";

      if (mode === "omakase" && promptTargets.length > 0 && !opts.noPromptRouting && opts.promptRouting === undefined) {
        const labels = promptTargets.map((t) => t.file.replace(homedir(), "~")).join(", ");
        doPromptRouting = await askYesNo(
          `Add opt-in mAIstro routing snippet to global agent instructions (${labels})?`,
          false,
        );
      }

      if (mode === "configure") {
        console.log("");
        userName = await ask("Display name", currentCfg.userName);
        if (!packaged) doDaemon = await askYesNo("Install persistent macOS LaunchAgent daemon?", true);
        if (hasSwiftc) {
          doNativeApp = await askYesNo("Build & install native ~/Applications/mAIstro.app?", true);
        }
        doCoreSkill = await askYesNo("Install `maistro` agent skill (~/.agents/skills/maistro)?", true);
        if (doStarterSkills) {
          doStarterSkills = await askYesNo(
            `Install starter delegate skills (${starters.join(", ")})?`,
            true
          );
        }
        if (promptTargets.length > 0 && !opts.noPromptRouting) {
          const labels = promptTargets.map((t) => t.file.replace(homedir(), "~")).join(", ");
          doPromptRouting = await askYesNo(
            `Add proactive mAIstro routing snippet to global prompts (${labels})?`,
            false,
          );
        }
        const extraRaw = await ask(
          "Extra skill directories (comma-separated, optional)",
          extraSkillDirs.join(",")
        );
        extraSkillDirs = extraRaw
          ? extraRaw.split(",").map((s) => s.trim()).filter(Boolean)
          : [];
        if (!opts.noOpen) doWelcomeScreen = await askYesNo("Open mAIstro with a live Welcome screen?", true);
      }
    } finally {
      rl.close();
    }
  }

  console.log(`\n  Running ${mode === "omakase" ? "Omakase" : "Custom"} setup...\n`);

  const plan = [
    `config ${CONFIG_PATH}`,
    `${doDaemon ? "LaunchAgent" : "session daemon"} on port ${opts.port}`,
    packaged || doNativeApp ? "native app" : "browser",
    doCoreSkill && "core skill",
    doStarterSkills && "starter skills",
    doPromptRouting && "prompt routing",
    doWelcomeScreen && "Welcome screen",
  ].filter(Boolean);
  console.log("  " + plan.join(" · "));
  if (opts.dryRun) {
    console.log("  Preview only. No changes made.");
    return;
  }
  const issues: string[] = [];
  if (!packaged && !hasSwiftc && process.env.MAISTRO_BROWSER !== "1") issues.push("Swift unavailable. Install Xcode Command Line Tools and rerun maistro setup.");
  if (!packaged || mode === "configure" || !existsSync(CONFIG_PATH)) {
    saveConfig({ userName, extraSkillDirs, port: opts.port });
    console.log(`  ✓ Saved config -> ${CONFIG_PATH}`);
  }

  if (!packaged) {
    // 2. Build fresh UI bundle so setup / post-pull reruns never serve stale assets
    console.log("  • Building UI bundle...");
    const uiRes = Bun.spawnSync([process.execPath, "run", "build:ui"], {
      cwd: opts.repoRoot,
      stdout: "inherit",
      stderr: "inherit",
    });
    if (uiRes.exitCode !== 0) throw new Error("UI build failed. Run bun run build:ui, then retry maistro setup.");
  }

  // 3. Daemon LaunchAgent
  try {
    if (doDaemon) await opts.installDaemon();
    else await opts.ensureDaemon();
  } catch (error) {
    throw new Error(`Daemon setup failed (${error}). Run maistro doctor --strict, then retry maistro setup.`);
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
      issues.push(`App build failed. Retry with bun run install:app\n${appRes.stderr.toString("utf8").trim()}`);
    }
  }

  function addSkill(source: string, target: string, mode: "symlink" | "copy") {
    try {
      const result = installSkill(source, target, mode);
      console.log(`  • ${result} skill at ${target}`);
      if (!existsSync(join(target, "SKILL.md"))) issues.push(`Check ${target} and rerun maistro setup.`);
    } catch (error) {
      issues.push(`${target} failed (${error}). Fix permissions or source and rerun maistro setup.`);
    }
  }

  if (doCoreSkill) {
    for (const dir of [".agents", ".claude", ".codex", ".gemini"]) {
      if (dir === ".agents" || existsSync(join(homedir(), dir))) {
        addSkill(join(opts.repoRoot, "skill"), join(homedir(), dir, "skills", "maistro"), "symlink");
      }
    }
  }

  // 6. Install optional delegates once and link each receiving harness.
  if (doStarterSkills) {
    for (const name of starters) {
      try {
        const target = installSharedSkill(homedir(), join(opts.repoRoot, "starter-skills", name));
        console.log(`  • Shared skill at ${target}`);
      } catch (error) {
        if (error instanceof SkillConflict) console.warn(error.message);
        else issues.push(String(error));
      }
    }
  }

  // 6b. Opt-in global agent prompt routing snippet (<!-- maistro:start --> ... <!-- maistro:end -->)
  if (doPromptRouting && promptTargets.length > 0) {
    for (const target of promptTargets) {
      try {
        const action = upsertPromptRoutingBlock(target.file);
        console.log(`  ✓ Global prompt routing (${action}) -> ${target.file}`);
      } catch (error) {
        issues.push(`Failed updating ${target.file} (${error}).`);
      }
    }
  }

  // 7. Welcome screen + open UI
  if (doWelcomeScreen) {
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
            subtitle: "Your local inbox is ready. Try a decision below.",
            blocks: [
              {
                kind: "metrics",
                id: "setup-status",
                title: "Setup status",
                items: [
                  { label: "Daemon", value: `:${opts.port}`, tone: "green", hint: doDaemon ? "LaunchAgent installed" : "Session daemon" },
                  { label: "Native App", value: findNativeAppPath() ? "Installed" : "Browser", tone: "info" },
                  { label: "Terminal", value: hasTerminal ? terminalSummary : "None", tone: hasTerminal ? "green" : "amber" },
                ],
              },
              {
                kind: "code",
                id: "first-ask",
                title: "Try your first interactive screen",
                lang: "bash",
                code: `maistro ask --model demo --effort low --open <<'EOF'\n{\n  "title": "Pick a cache layer",\n  "blocks": [\n    {\n      "kind": "choice",\n      "id": "cache",\n      "title": "Backend",\n      "options": [\n        { "value": "sqlite", "label": "SQLite (WAL)", "recommended": true },\n        { "value": "redis", "label": "Redis" }\n      ]\n    }\n  ]\n}\nEOF`,
              },
              {
                kind: "card",
                id: "check-answer",
                title: "Check your first answer",
                summary: "Paste the command into Terminal. It waits while you choose SQLite and submit in mAIstro.",
                details: 'Look for "cache": "sqlite" under decisions in Terminal. Run `maistro history --limit 5` to find the saved screen.',
              },
            ],
          },
        }),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json() as { url?: string };
      if (!data.url) throw new Error("No Welcome URL");
      const opened = Bun.spawnSync(["/usr/bin/open", ...buildOpenUiArgs(data.url)]);
      if (opened.exitCode !== 0) throw new Error(opened.stderr.toString().trim());
      console.log(`  ✓ Opened Welcome screen -> ${data.url}`);
    } catch (error) {
      issues.push(`Welcome failed (${error}). Retry with maistro open welcome.`);
    }
  }

  if (issues.length) {
    console.warn("\n  Setup partially completed.\n  • " + issues.join("\n  • "));
    process.exitCode = 1;
    return;
  }
  console.log("\n  Done! Run `maistro doctor` anytime to verify your setup.\n");
}
