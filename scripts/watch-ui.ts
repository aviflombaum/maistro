#!/usr/bin/env bun
import { watch } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const UI_DIR = join(ROOT, "ui");
const BUILD_SCRIPT = join(ROOT, "scripts", "build-ui.ts");

let building = false;
let queued = false;

async function rebuild() {
  if (building) {
    queued = true;
    return;
  }
  building = true;
  try {
    const proc = Bun.spawn([process.execPath, "run", BUILD_SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, MAISTRO_UI_DEV: "1" },
      stdio: ["ignore", "inherit", "inherit"],
    });
    await proc.exited;
  } finally {
    building = false;
    if (queued) {
      queued = false;
      void rebuild();
    }
  }
}

await rebuild();
console.log(`[watch-ui] watching ${UI_DIR} for changes (browser tabs hot-reload automatically)...`);

let timer: ReturnType<typeof setTimeout> | null = null;
watch(UI_DIR, { recursive: true }, (_event, filename) => {
  if (!filename || filename.endsWith(".DS_Store")) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    console.log(`[watch-ui] changed: ${filename} -> rebuilding...`);
    void rebuild();
  }, 80);
});
