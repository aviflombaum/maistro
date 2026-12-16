import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "maistro-dev-"));
const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = String(probe.port);
await probe.stop(true);
const env = {
  ...process.env,
  HOME: root,
  MAISTRO_STATE_DIR: root,
  MAISTRO_DB_FILE: join(root, "palette.db"),
  MAISTRO_PORT: port,
  MAISTRO_DEV: "1",
  MAISTRO_DISABLE_POLL: "1",
};

const start = (script: string) => Bun.spawn([process.execPath, script], {
  env, stdout: "inherit", stderr: "inherit",
});
const daemon = start("src/daemon.ts");
const watcher = start("scripts/watch-ui.ts");
function stop() {
  daemon.kill();
  watcher.kill();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
try {
  const url = "http://127.0.0.1:" + port;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (daemon.exitCode !== null || watcher.exitCode !== null) throw new Error("Dev process stopped");
    const status = await fetch(url + "/api/status").catch(() => null);
    if (status?.ok && (await status.json()).pid === daemon.pid && await Bun.file("dist/dev-ui/index.html").exists()) {
      const res = await fetch(url + "/api/screens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "show", silent: true, workspace: "dev",
          spec: { title: "Development inbox", blocks: [
            { kind: "card", id: "sample", summary: "Edit ui/ to see changes here. This ledger is temporary." },
          ] },
        }),
      });
      if (!res.ok) throw new Error("Sample creation failed");
      console.log("Development inbox ready at " + (await res.json()).url);
      await Promise.race([daemon.exited, watcher.exited]);
      break;
    }
    await Bun.sleep(100);
    if (attempt === 99) throw new Error("Dev startup timed out");
  }
} finally {
  stop();
  await Promise.all([daemon.exited, watcher.exited]);
  if (Bun.spawnSync(["/usr/bin/trash", root]).exitCode !== 0) console.warn("Temporary files remain in " + root);
}
