#!/usr/bin/env bun
/**
 * Builds dist/mAIstro.app — a thin native macOS AppKit + WKWebView shell
 * wrapping http://127.0.0.1:4747 with Dock badge, Cmd+Tab, Edit/View menus,
 * external-link handoff, and maistro:// deep-link support.
 *
 * Usage:
 *   bun run scripts/build-app.ts                       # builds dist/mAIstro.app
 *   bun run scripts/build-app.ts --install             # builds, installs, and relaunches if running
 *   bun run scripts/build-app.ts --install --no-relaunch
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(dirname(import.meta.dir));
const SWIFT_SRC = join(ROOT, "macos", "MaistroApp.swift");
const BUN_ENTITLEMENTS = join(ROOT, "macos", "bun-entitlements.plist");
const FAVICON_SVG = join(ROOT, "ui", "assets", "favicon.svg");
const PKG_JSON = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version?: string };
const VERSION = PKG_JSON.version;
if (!VERSION) throw Error("Missing package version");

const DIST_DIR = join(ROOT, "dist");
const APP_NAME = "mAIstro";
const BUNDLE_ID = "dev.maistro.app";
const APP_BUNDLE = join(DIST_DIR, `${APP_NAME}.app`);
const INSTALL_DIR = join(homedir(), "Applications");
const INSTALL_TARGET = join(INSTALL_DIR, `${APP_NAME}.app`);

const standalone = process.argv.includes("--standalone");
const sparkle = process.env.SPARKLE_PUBLIC_KEY;
const codesignIdentity = process.env.CODESIGN_IDENTITY?.trim() || "";
const buildNumber = process.env.BUILD_NUMBER || VERSION;
if (!/^\d+(\.\d+){0,2}$/.test(buildNumber)) throw Error("Invalid build number");
if (sparkle && (!standalone || !/^[A-Za-z0-9+/]{43}=$/.test(sparkle))) throw Error("Invalid Sparkle configuration");
if (codesignIdentity && standalone && !existsSync(BUN_ENTITLEMENTS)) {
  throw Error(`Missing Bun entitlements plist: ${BUN_ENTITLEMENTS}`);
}
const shouldInstall = process.argv.includes("--install");
if (shouldInstall && (standalone || existsSync(join(INSTALL_TARGET, "Contents/MacOS/maistro-cli")))) {
  throw Error("Install packaged apps by copying the DMG. Move an existing packaged copy before installing a development build.");
}
const skipRelaunch = process.argv.includes("--no-relaunch");

function findRunningAppPids(): number[] {
  const proc = Bun.spawnSync(["/usr/bin/pgrep", "-f", `${INSTALL_TARGET}/Contents/MacOS/${APP_NAME}`], {
    stdout: "pipe",
    stderr: "ignore",
  });
  if (proc.exitCode !== 0) return [];
  return proc.stdout
    .toString("utf8")
    .trim()
    .split(/\s+/)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
}

async function quitRunningApp(): Promise<void> {
  Bun.spawnSync(["/usr/bin/osascript", "-e", `tell application id "${BUNDLE_ID}" to quit`], {
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let i = 0; i < 20; i++) {
    if (findRunningAppPids().length === 0) return;
    await Bun.sleep(100);
  }
  for (const pid of findRunningAppPids()) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  for (let i = 0; i < 10; i++) {
    if (findRunningAppPids().length === 0) return;
    await Bun.sleep(100);
  }
}

function run(cmd: string[], label: string): void {
  const proc = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    const stderr = proc.stderr.toString("utf8").trim();
    const stdout = proc.stdout.toString("utf8").trim();
    throw new Error(`${label} failed (exit ${proc.exitCode}):\n${stderr || stdout}`);
  }
}

function buildInfoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${buildNumber}</string>
  ${sparkle ? `<key>SUFeedURL</key>
  <string>https://github.com/aviflombaum/maistro/releases/latest/download/appcast-${process.arch}.xml</string>
  <key>SUPublicEDKey</key><string>${sparkle}</string>
  <key>SUAllowsAutomaticUpdates</key><false/>` : ""}
  <key>LSMinimumSystemVersion</key>
  <string>26.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key>
      <string>${BUNDLE_ID}.url</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>maistro</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
`;
}

function buildAppIcon(resourcesDir: string): boolean {
  if (!existsSync(FAVICON_SVG)) return false;

  const workDir = mkdtempSync(join(tmpdir(), "maistro-icon-"));
  try {
    // Wrap favicon.svg inside a native macOS squircle with subtle dark indigo gradient
    const rawSvg = readFileSync(FAVICON_SVG, "utf8");
    const innerMatch = rawSvg.match(/<svg[^>]*>([\s\S]*?)<\/svg>/i);
    if (!innerMatch) return false;

    const appIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none">
  <defs>
    <linearGradient id="bg-grad" x1="120" y1="80" x2="900" y2="940" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1E1B4B"/>
      <stop offset="55%" stop-color="#0F172A"/>
      <stop offset="100%" stop-color="#090D16"/>
    </linearGradient>
    <linearGradient id="border-grad" x1="100" y1="100" x2="924" y2="924" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#818CF8" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#4338CA" stop-opacity="0.18"/>
    </linearGradient>
  </defs>
  <rect x="84" y="84" width="856" height="856" rx="192" fill="url(#bg-grad)" stroke="url(#border-grad)" stroke-width="10"/>
  <g transform="translate(184, 184) scale(10.25)">
    ${innerMatch[1]}
  </g>
</svg>`;

    const svgPath = join(workDir, "AppIcon.svg");
    const png1024 = join(workDir, "icon_1024.png");
    writeFileSync(svgPath, appIconSvg, "utf8");

    // Prefer rsvg-convert (crisp vector rendering); fallback to qlmanage
    const rsvgCheck = Bun.spawnSync(["which", "rsvg-convert"], { stdout: "pipe", stderr: "pipe" });
    if (rsvgCheck.exitCode === 0) {
      const rsvgBin = rsvgCheck.stdout.toString("utf8").trim();
      run([rsvgBin, "-w", "1024", "-h", "1024", svgPath, "-o", png1024], "rsvg-convert");
    } else {
      run(["/usr/bin/qlmanage", "-t", "-s", "1024", "-o", workDir, svgPath], "qlmanage");
      const qlOut = join(workDir, "AppIcon.svg.png");
      if (!existsSync(qlOut)) return false;
      cpSync(qlOut, png1024);
    }

    const iconsetDir = join(workDir, "AppIcon.iconset");
    mkdirSync(iconsetDir, { recursive: true });

    const sizes: Array<[string, number]> = [
      ["icon_16x16.png", 16],
      ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32],
      ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128],
      ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256],
      ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512],
      ["icon_512x512@2x.png", 1024],
    ];

    for (const [filename, px] of sizes) {
      run(
        ["/usr/bin/sips", "-z", String(px), String(px), png1024, "--out", join(iconsetDir, filename)],
        `sips ${filename}`
      );
    }

    const icnsOut = join(resourcesDir, "AppIcon.icns");
    run(["/usr/bin/iconutil", "-c", "icns", iconsetDir, "-o", icnsOut], "iconutil");
    return existsSync(icnsOut);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  if (process.platform !== "darwin") {
    throw new Error("mAIstro.app can only be built on macOS.");
  }
  if (!existsSync(SWIFT_SRC)) {
    throw new Error(`Missing Swift source: ${SWIFT_SRC}`);
  }

  const contentsDir = join(APP_BUNDLE, "Contents");
  const macosDir = join(contentsDir, "MacOS");
  const resourcesDir = join(contentsDir, "Resources");

  rmSync(APP_BUNDLE, { recursive: true, force: true });
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(resourcesDir, { recursive: true });

  const binaryOut = join(macosDir, APP_NAME);
  console.log(`[build:app] Compiling ${SWIFT_SRC} -> ${binaryOut}`);
  run(
    [
      "swiftc",
      "-O",
      "-target",
      "arm64-apple-macosx26.0",
      ...(sparkle ? ["-F", join(DIST_DIR, "sparkle"), "-framework", "Sparkle",
        "-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"] : []),
      "-parse-as-library",
      SWIFT_SRC,
      "-o",
      binaryOut,
      "-framework",
      "Cocoa",
      "-framework",
      "WebKit",
    ],
    "swiftc"
  );

  writeFileSync(join(contentsDir, "Info.plist"), buildInfoPlist(), "utf8");

  const builtIcon = buildAppIcon(resourcesDir);
  if (builtIcon) {
    console.log("[build:app] Generated AppIcon.icns from ui/assets/favicon.svg");
  }

  if (standalone) {
    for (const [name, entry] of [["maistro-cli", "bin/maistro.ts"], ["maistro-daemon", "src/daemon.ts"]] as const) {
      const output = join(macosDir, name);
      run([process.execPath, "build", "--compile", join(ROOT, entry), "--outfile", output,
        "--define", "process.env.MAISTRO_BUILD_ID=" + JSON.stringify(process.env.GITHUB_SHA || "local")], name);
      if (codesignIdentity) {
        run(
          [
            "/usr/bin/codesign",
            "--force",
            "--options",
            "runtime",
            "--timestamp",
            "--entitlements",
            BUN_ENTITLEMENTS,
            "--sign",
            codesignIdentity,
            output,
          ],
          `codesign ${name}`,
        );
      } else {
        run(["codesign", "--force", "--sign", "-", output], name);
      }
    }
    for (const asset of ["dist/ui", "skill", "starter-skills"]) {
      cpSync(join(ROOT, asset), join(resourcesDir, asset), { recursive: true });
    }
    if (sparkle) {
      run(["ditto", join(DIST_DIR, "sparkle/Sparkle.framework"), join(contentsDir, "Frameworks/Sparkle.framework")], "Sparkle");
    }
  }

  if (codesignIdentity) {
    const signHardened = (target: string, label: string, extraArgs: string[] = []) => {
      run(
        [
          "/usr/bin/codesign",
          "--force",
          "--options",
          "runtime",
          "--timestamp",
          ...extraArgs,
          "--sign",
          codesignIdentity,
          target,
        ],
        label,
      );
    };

    const sparkleFramework = join(contentsDir, "Frameworks", "Sparkle.framework");
    if (existsSync(sparkleFramework)) {
      const sparkleVersionDir = join(sparkleFramework, "Versions", "B");
      signHardened(
        join(sparkleVersionDir, "XPCServices", "Installer.xpc"),
        "codesign Sparkle Installer.xpc",
        ["--preserve-metadata=entitlements"],
      );
      signHardened(
        join(sparkleVersionDir, "XPCServices", "Downloader.xpc"),
        "codesign Sparkle Downloader.xpc",
        ["--preserve-metadata=entitlements"],
      );
      signHardened(join(sparkleVersionDir, "Autoupdate"), "codesign Sparkle Autoupdate");
      signHardened(join(sparkleVersionDir, "Updater.app"), "codesign Sparkle Updater.app");
      signHardened(sparkleFramework, "codesign Sparkle.framework");
    }

    signHardened(binaryOut, `codesign ${APP_NAME}`);
    signHardened(APP_BUNDLE, `codesign ${APP_NAME}.app`);
    run(["/usr/bin/codesign", "--verify", "--strict", "--deep", APP_BUNDLE], "codesign verify");
    console.log(`[build:app] Signed with ${codesignIdentity} (Hardened Runtime)`);
  } else {
    // Ad-hoc sign so LaunchServices registers maistro:// URL scheme cleanly
    run(["/usr/bin/codesign", "--force", "--sign", "-", APP_BUNDLE], "codesign");
  }
  console.log(`[build:app] Built ${APP_BUNDLE}`);

  if (shouldInstall) {
    const wasRunning = findRunningAppPids().length > 0;
    if (wasRunning) {
      console.log(`[build:app] Quitting running ${APP_NAME}.app before replacing bundle...`);
      await quitRunningApp();
    }

    mkdirSync(INSTALL_DIR, { recursive: true });
    rmSync(INSTALL_TARGET, { recursive: true, force: true });
    cpSync(APP_BUNDLE, INSTALL_TARGET, { recursive: true });

    const lsregister =
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
    if (existsSync(lsregister)) {
      Bun.spawnSync([lsregister, "-f", INSTALL_TARGET], { stdout: "ignore", stderr: "ignore" });
    }
    console.log(`[build:app] Installed to ${INSTALL_TARGET}`);

    if (wasRunning && !skipRelaunch) {
      let relaunched = false;
      let lastErr = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await Bun.sleep(300);
        const openRes = Bun.spawnSync(["/usr/bin/open", "-g", "-a", INSTALL_TARGET], {
          stdout: "pipe",
          stderr: "pipe",
        });
        if (openRes.exitCode !== 0) {
          lastErr = openRes.stderr.toString("utf8").trim() || `exit ${openRes.exitCode}`;
          continue;
        }
        for (let i = 0; i < 15; i++) {
          if (findRunningAppPids().length > 0) {
            relaunched = true;
            break;
          }
          await Bun.sleep(100);
        }
        if (relaunched) break;
      }
      if (relaunched) {
        console.log(`[build:app] Relaunched ${APP_NAME}.app`);
      } else {
        console.warn(
          `[build:app] Warning: failed to relaunch ${APP_NAME}.app${lastErr ? ` (${lastErr})` : ""}`,
        );
      }
    }
  }
}

main().catch((err) => {
  console.error(`[build:app] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
