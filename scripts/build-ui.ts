#!/usr/bin/env bun
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { getDefaultPort } from "../src/config.ts";

const ROOT = join(import.meta.dir, "..");
const DIST = join(ROOT, "dist", process.env.MAISTRO_DEV === "1" ? "dev-ui" : "ui");

mkdirSync(DIST, { recursive: true });
for (const entry of readdirSync(DIST)) {
  rmSync(join(DIST, entry), { recursive: true, force: true });
}

// 1. Compile Tailwind CSS v4
const tw = Bun.spawnSync(
  [
    join(ROOT, "node_modules", ".bin", "tailwindcss"),
    "-i",
    join(ROOT, "ui", "styles", "globals.css"),
    "-o",
    join(DIST, "app.css"),
    "--minify",
  ],
  { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] },
);
if (tw.exitCode !== 0) {
  throw new Error(`Tailwind CSS build failed with exit code ${tw.exitCode}`);
}

// 2. Bundle React + shadcn UI with Bun.build (code-split so mermaid/shiki don't block initial paint)
const nodeEnv = process.env.MAISTRO_UI_DEV === "1" ? "development" : "production";
const build = await Bun.build({
  entrypoints: [join(ROOT, "ui", "app.tsx")],
  outdir: DIST,
  target: "browser",
  format: "esm",
  splitting: true,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify(nodeEnv),
  },
  naming: {
    entry: "app.[hash].js",
    chunk: "chunk.[hash].js",
    asset: "asset.[hash].[ext]",
  },
});

if (!build.success) {
  for (const log of build.logs) {
    console.error(log);
  }
  throw new Error("Bun.build failed");
}

const entryOut = build.outputs.find((o) => o.kind === "entry-point");
if (!entryOut) {
  throw new Error("No entry-point output generated");
}
const entryName = entryOut.path.split("/").pop()!;

const faviconSrc = join(ROOT, "ui", "assets", "favicon.svg");
if (existsSync(faviconSrc)) {
  copyFileSync(faviconSrc, join(DIST, "favicon.svg"));
}

const html = `<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <base href="/" />
  <title>mAIstro</title>
  <link rel="icon" type="image/svg+xml" href="./favicon.svg" />
  <link rel="stylesheet" href="./app.css" />
  <script type="module" src="./${entryName}"></script>
</head>
<body class="bg-background text-foreground antialiased">
  <div id="root"></div>
</body>
</html>
`;

writeFileSync(join(DIST, "index.html"), html, "utf8");
console.log(`[build-ui] built ${build.outputs.length} JS/asset files + app.css -> ${DIST}/ (entry: ${entryName})`);

// Deterministically notify running local daemon to hot-reload connected browser tabs
const port = getDefaultPort();
try {
  const res = await fetch(`http://127.0.0.1:${port}/api/reload`, {
    method: "POST",
    signal: AbortSignal.timeout(500),
  });
  if (res.ok) {
    const info = (await res.json()) as { notified?: number };
    console.log(`[build-ui] hot-reloaded ${info.notified ?? 0} browser tab(s)`);
  }
} catch {}
