import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOpenUiArgs, toMaistroDeepLink } from "../src/open-ui.ts";
import { removePromptRoutingBlocks, upsertPromptRoutingBlock } from "../src/setup.ts";
import { PaletteStore } from "../src/store.ts";
import { validateSpec } from "../src/validate.ts";

const ROOT = join(import.meta.dir, "..");
const CLI_PATH = join(ROOT, "bin", "maistro.ts");
const DAEMON_PATH = join(ROOT, "src", "daemon.ts");

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to resolve ephemeral port")));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

describe("audit fixes (code, speed & DX)", () => {
  test("toMaistroDeepLink and buildOpenUiArgs pass background (-g & bg=1) flags for passive show screens", () => {
    const fgLink = toMaistroDeepLink("http://127.0.0.1:4747/w/maistro/s_1");
    expect(fgLink).not.toContain("bg=1");
    const bgLink = toMaistroDeepLink("http://127.0.0.1:4747/w/maistro/s_1", { background: true });
    expect(bgLink).toContain("&bg=1");
    const bgArgs = buildOpenUiArgs("http://127.0.0.1:4747/w/maistro/s_1", { background: true });
    expect(bgArgs[0]).toBe("-g");
  });

  test("upsertPromptRoutingBlock and removePromptRoutingBlocks manage global instruction markers idempotently", () => {
    const tmpHome = mkdtempSync(join(tmpdir(), "maistro-prompt-routing-"));
    try {
      const claudeFile = join(tmpHome, ".claude", "CLAUDE.md");
      writeFileSync(join(tmpHome, ".claude"), "", { flag: "wx" });
    } catch {}
    rmSync(join(tmpHome, ".claude"), { recursive: true, force: true });
    try {
      const claudeFile = join(tmpHome, ".claude", "CLAUDE.md");
      expect(upsertPromptRoutingBlock(claudeFile)).toBe("added");
      expect(upsertPromptRoutingBlock(claudeFile)).toBe("unchanged");
      const content = readFileSync(claudeFile, "utf8");
      expect(content).toContain("<!-- maistro:start -->");
      expect(content).toContain("maistro start <screenId>");

      writeFileSync(claudeFile, `# Existing Rules\n\nKeep clean.\n\n${content}`, "utf8");
      expect(removePromptRoutingBlocks(tmpHome)).toBe(1);
      const afterRemove = readFileSync(claudeFile, "utf8");
      expect(afterRemove).toContain("# Existing Rules");
      expect(afterRemove).not.toContain("<!-- maistro:start -->");
    } finally {
      rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  test("maistro ask --help, show --help, and start --help print usage and exit 0 without waiting on stdin", () => {
    for (const sub of ["ask", "show", "start", "pr"]) {
      const res = Bun.spawnSync([process.execPath, CLI_PATH, sub, "--help"], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 4000,
      });
      expect(res.exitCode).toBe(0);
      expect(res.stdout.toString("utf8")).toContain(`maistro ${sub}`);
    }
  });

  test("validateSpec emits 1-turn LLM self-correction hints for common schema mistakes", () => {
    const bad = validateSpec({
      title: "Test",
      blocks: [
        { type: "choice", id: "c1", choices: [{ value: "a", label: "A" }] },
        { kind: "choice", id: "c2", choices: [{ value: "a", label: "A" }] },
        { kind: "flow", id: "f1", title: "Empty flow" },
      ],
    });
    expect(bad.ok).toBe(false);
    const messages = bad.issues.map((i) => i.message).join("\n");
    expect(messages).toContain('rename "type" to "kind"');
    expect(messages).toContain('rename to "options"');
    expect(messages).toContain('requires a non-empty "nodes" array and/or a "mermaid"');
  });

  test("recordExecution clears deleted comments for executed items without wiping other items", () => {
    const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
    try {
      const created = store.createScreen({
        workspace: "comments-ws",
        mode: "show",
        spec: {
          title: "Review tasks",
          blocks: [
            { kind: "task", id: "t1", title: "Task 1" },
            { kind: "task", id: "t2", title: "Task 2" },
          ],
        },
      });
      store.recordExecution(created.id, {
        action: "execute_selected",
        selectedItems: ["t1", "t2"],
        decisions: {},
        checklists: {},
        comments: { t1: "Old comment on t1", "t1:L10": "Line note", t2: "Keep t2 comment" },
        note: "",
      });

      // Re-executing t1 with empty comments clears t1 & t1:L10 while preserving t2
      const after = store.recordExecution(created.id, {
        action: "execute_selected",
        selectedItems: ["t1"],
        decisions: {},
        checklists: {},
        comments: {},
        note: "",
      });
      expect(after?.response?.comments).toEqual({ t2: "Keep t2 comment" });
    } finally {
      store.close();
    }
  });

  test("dismissing a pending screen closes active CLI waiters and hashed chunks return immutable Cache-Control", async () => {
    const port = await getFreePort();
    const proc = Bun.spawn([process.execPath, DAEMON_PATH], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        MAISTRO_PORT: String(port),
        MAISTRO_DISABLE_POLL: "1",
        MAISTRO_NO_OPEN: "1",
        MAISTRO_DB_FILE: "none",
      },
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(300) });
          if (r.ok) break;
        } catch {
          await Bun.sleep(50);
        }
      }

      // 1. Check Cache-Control on index.html vs hashed entry JS
      const indexRes = await fetch(`${base}/`);
      expect(indexRes.headers.get("cache-control")).toBe("no-store");
      const html = await indexRes.text();
      const entryMatch = html.match(/\.\/(app\.[a-z0-9]+\.js)/i);
      if (entryMatch?.[1]) {
        const jsRes = await fetch(`${base}/${entryMatch[1]}`);
        expect(jsRes.status).toBe(200);
        expect(jsRes.headers.get("cache-control")).toContain("immutable");
      }

      // 2. Create pending ask screen, attach CLI waiter, then dismiss screen -> waiter receives { type: "closed" }
      const createRes = await fetch(`${base}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "ask",
          workspace: "waiter-close-ws",
          silent: true,
          spec: { title: "Dismiss me", blocks: [{ kind: "task", id: "t1", title: "Work" }] },
        }),
      });
      const created = (await createRes.json()) as { id: string };

      let patchPromise: Promise<Response> | undefined;
      const closedMsg = await new Promise<{ type: string; status: string }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=cli&screenId=${encodeURIComponent(created.id)}`);
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error("Timed out waiting for waiter close event"));
        }, 4000);
        ws.onopen = () => {
          patchPromise = fetch(`${base}/api/screens/${created.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "dismissed" }),
          });
        };
        ws.onmessage = (ev) => {
          const msg = JSON.parse(String(ev.data)) as { type: string; status: string };
          if (msg.type === "closed") {
            clearTimeout(timer);
            ws.close();
            resolve(msg);
          }
        };
      });
      await patchPromise;
      expect(closedMsg.type).toBe("closed");
      expect(closedMsg.status).toBe("dismissed");
    } finally {
      proc.kill();
    }
  });

  test("execute refuses cmux paste --submit when target terminal surface has no live agent", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "maistro-cmux-guard-"));
    const logPath = join(tmpDir, "cmux-paste.log");
    const fakeCmuxPath = join(tmpDir, "cmux");
    writeFileSync(
      fakeCmuxPath,
      `#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "tree") {
  console.log(JSON.stringify({
    windows: [{
      workspaces: [{
        id: "WS-SHELL",
        title: "ShellOnly",
        selected: true,
        panes: [{ surfaces: [{ id: "SURF-SHELL", type: "terminal", tty: "/dev/ttys999" }] }]
      }]
    }]
  }));
  process.exit(0);
}
if (args[0] === "sessions") {
  console.log(JSON.stringify({
    sessions: [{
      session_id: "sess-old",
      agent: "codex",
      workspace_id: "WS-SHELL",
      surface_id: "SURF-SHELL",
      stored_pid_exists: false
    }]
  }));
  process.exit(0);
}
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");
process.exit(0);
`,
      "utf8",
    );
    chmodSync(fakeCmuxPath, 0o755);

    const port = await getFreePort();
    const proc = Bun.spawn([process.execPath, DAEMON_PATH], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        MAISTRO_PORT: String(port),
        MAISTRO_DISABLE_POLL: "1",
        MAISTRO_NO_OPEN: "1",
        MAISTRO_STATE_DIR: tmpDir,
        PATH: `${tmpDir}:${process.env.PATH ?? ""}`,
      },
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(300) });
          if (r.ok) break;
        } catch {
          await Bun.sleep(50);
        }
      }

      const createRes = await fetch(`${base}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: "shell-guard-test",
          mode: "show",
          silent: true,
          provenance: {
            harness: "codex",
            cmuxWorkspaceId: "WS-SHELL",
            cmuxSurfaceId: "SURF-SHELL",
          },
          spec: { title: "Guard test", blocks: [{ kind: "task", id: "t1", title: "Run task" }] },
        }),
      });
      const created = (await createRes.json()) as { id: string };

      const execRes = await fetch(`${base}/api/screens/${created.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["t1"] }),
      });
      expect(execRes.status).toBe(200);
      const execBody = (await execRes.json()) as { ok: boolean; dispatched: string; warning?: string };
      expect(execBody.ok).toBe(true);
      expect(execBody.dispatched).toBe("queued");
      expect(execBody.warning).toContain("no longer running");

      let pasted = "";
      try {
        pasted = readFileSync(logPath, "utf8");
      } catch {}
      expect(pasted).toBe("");
    } finally {
      proc.kill();
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  });
});
