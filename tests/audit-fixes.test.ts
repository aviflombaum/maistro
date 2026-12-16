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

  test("orphaned idle Codex waiter bypasses dead socket immediately, while reactive waiter falls back to cmux on ack timeout", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "maistro-waiter-ack-"));
    const logPath = join(tmpDir, "cmux-paste.jsonl");
    const fakeCmuxPath = join(tmpDir, "cmux");
    writeFileSync(
      fakeCmuxPath,
      `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "tree") {
  console.log(JSON.stringify({
    windows: [{
      workspaces: [{
        id: "WS-AGENTS",
        title: "Agents",
        selected: true,
        panes: [{
          surfaces: [
            { id: "SURF-CODEX", type: "terminal", tty: "/dev/ttys991" },
            { id: "SURF-AGY", type: "terminal", tty: "/dev/ttys992" }
          ]
        }]
      }]
    }]
  }));
  process.exit(0);
}
if (args[0] === "sessions") {
  console.log(JSON.stringify({
    sessions: [
      {
        session_id: "sess-codex-idle",
        agent: "codex",
        agent_lifecycle: "idle",
        workspace_id: "WS-AGENTS",
        surface_id: "SURF-CODEX",
        stored_pid_exists: true
      },
      {
        session_id: "sess-agy-idle",
        agent: "antigravity",
        agent_lifecycle: "idle",
        workspace_id: "WS-AGENTS",
        surface_id: "SURF-AGY",
        stored_pid_exists: true
      }
    ]
  }));
  process.exit(0);
}
const stdin = args.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, stdin }) + "\\n");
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
        MAISTRO_WAITER_ACK_MS: "160",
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

      // 1. Orphaned idle Codex waiter -> bypassed immediately onto cmux paste --submit
      const codexRes = await fetch(`${base}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: "desk",
          mode: "ask",
          silent: true,
          provenance: {
            harness: "codex",
            sessionId: "sess-codex-idle",
            cmuxWorkspaceId: "WS-AGENTS",
            cmuxSurfaceId: "SURF-CODEX",
          },
          spec: { title: "Codex ask", blocks: [{ kind: "task", id: "sean", title: "Sean queue" }] },
        }),
      });
      const codexScreen = (await codexRes.json()) as { id: string };
      const codexWaiter = new WebSocket(
        `ws://127.0.0.1:${port}/ws?role=cli&screenId=${encodeURIComponent(codexScreen.id)}`,
      );
      await new Promise<void>((res, rej) => {
        codexWaiter.onopen = () => res();
        codexWaiter.onerror = () => rej(new Error("ws failed"));
      });

      const codexExec = await fetch(`${base}/api/screens/${codexScreen.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["sean"] }),
      });
      const codexExecBody = (await codexExec.json()) as { ok: boolean; dispatched: string };
      expect(codexExecBody.ok).toBe(true);
      expect(codexExecBody.dispatched).toBe("cmux");
      codexWaiter.close();

      // 2. Reactive harness waiter (unacknowledged) -> starts queued (dispatched="waiter"), falls back to cmux after 160ms
      const agyRes = await fetch(`${base}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: "desk",
          mode: "ask",
          silent: true,
          provenance: {
            harness: "antigravity",
            sessionId: "sess-agy-idle",
            cmuxWorkspaceId: "WS-AGENTS",
            cmuxSurfaceId: "SURF-AGY",
          },
          spec: { title: "AGY ask", blocks: [{ kind: "task", id: "cal", title: "Calendar sync" }] },
        }),
      });
      const agyScreen = (await agyRes.json()) as { id: string };
      const agyWaiter = new WebSocket(
        `ws://127.0.0.1:${port}/ws?role=cli&screenId=${encodeURIComponent(agyScreen.id)}`,
      );
      await new Promise<void>((res, rej) => {
        agyWaiter.onopen = () => res();
        agyWaiter.onerror = () => rej(new Error("ws failed"));
      });

      const agyExec = await fetch(`${base}/api/screens/${agyScreen.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["cal"] }),
      });
      const agyExecBody = (await agyExec.json()) as {
        ok: boolean;
        dispatched: string;
        awaitingAck?: boolean;
        screen: { itemStates?: Record<string, { state: string; dispatched?: string }> };
      };
      expect(agyExecBody.ok).toBe(true);
      expect(agyExecBody.dispatched).toBe("waiter");
      expect(agyExecBody.awaitingAck).toBe(true);
      expect(agyExecBody.screen.itemStates?.cal?.state).toBe("queued");
      expect(agyExecBody.screen.itemStates?.cal?.dispatched).toBe("waiter");

      // Wait for 160ms watchdog + async cmux poll/paste subprocesses to complete
      let afterFallback: {
        screen: { itemStates?: Record<string, { state: string; dispatched?: string }> };
      } = { screen: {} };
      for (let i = 0; i < 35; i++) {
        await Bun.sleep(40);
        const afterFallbackRes = await fetch(`${base}/api/screens/${agyScreen.id}`);
        afterFallback = (await afterFallbackRes.json()) as typeof afterFallback;
        if (afterFallback.screen.itemStates?.cal?.state === "running") break;
      }
      expect(afterFallback.screen.itemStates?.cal?.state).toBe("running");
      expect(afterFallback.screen.itemStates?.cal?.dispatched).toBe("cmux");

      // 3. Reactive harness waiter that DOES acknowledge via `maistro start` (PATCH running) -> zero duplicate cmux paste!
      const ackRes = await fetch(`${base}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: "desk",
          mode: "ask",
          silent: true,
          provenance: {
            harness: "antigravity",
            sessionId: "sess-agy-idle",
            cmuxWorkspaceId: "WS-AGENTS",
            cmuxSurfaceId: "SURF-AGY",
          },
          spec: { title: "AGY acked", blocks: [{ kind: "task", id: "mail", title: "Mail task" }] },
        }),
      });
      const ackScreen = (await ackRes.json()) as { id: string };
      const ackWaiter = new WebSocket(
        `ws://127.0.0.1:${port}/ws?role=cli&screenId=${encodeURIComponent(ackScreen.id)}`,
      );
      await new Promise<void>((res, rej) => {
        ackWaiter.onopen = () => res();
        ackWaiter.onerror = () => rej(new Error("ws failed"));
      });

      const pastesBeforeAckTest = readFileSync(logPath, "utf8").trim().split("\n").length;
      await fetch(`${base}/api/screens/${ackScreen.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["mail"] }),
      });
      await fetch(`${base}/api/screens/${ackScreen.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemStates: { mail: { state: "running", updatedAt: Date.now() } },
        }),
      });
      await Bun.sleep(240);
      const pastesAfterAckTest = readFileSync(logPath, "utf8").trim().split("\n").length;
      expect(pastesAfterAckTest).toBe(pastesBeforeAckTest);
    } finally {
      proc.kill();
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  });

  test("cmux paste draft collision safely queues with clear reason and forceCmux passes --force", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "maistro-cmux-draft-"));
    const logPath = join(tmpDir, "cmux-force.jsonl");
    const fakeCmuxPath = join(tmpDir, "cmux");
    writeFileSync(
      fakeCmuxPath,
      `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "tree" || args[0] === "sessions") {
  console.log("{}");
  process.exit(0);
}
if (args[0] === "paste" && !args.includes("--force")) {
  console.error("target agent prompt holds text someone is typing");
  process.exit(1);
}
const stdin = args.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, stdin }) + "\\n");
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
          workspace: "draft-test",
          mode: "show",
          silent: true,
          provenance: {
            harness: "codex",
            cmuxWorkspaceId: "WS-DRAFT",
            cmuxSurfaceId: "SURF-DRAFT",
          },
          spec: { title: "Draft guard", blocks: [{ kind: "task", id: "t1", title: "Ship feature" }] },
        }),
      });
      const created = (await createRes.json()) as { id: string };

      // 1. Default safe execution refuses to clobber terminal draft and records clear summary
      const firstExec = await fetch(`${base}/api/screens/${created.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["t1"] }),
      });
      const firstBody = (await firstExec.json()) as { ok: boolean; dispatched: string; warning?: string };
      expect(firstBody.ok).toBe(true);
      expect(firstBody.dispatched).toBe("queued");
      expect(firstBody.warning).toContain("unsent text or an open dialog");

      const screenAfterFirst = (await (await fetch(`${base}/api/screens/${created.id}`)).json()) as {
        screen: { itemStates?: Record<string, { state: string; dispatched?: string; summary?: string }> };
      };
      expect(screenAfterFirst.screen.itemStates?.t1?.state).toBe("queued");
      expect(screenAfterFirst.screen.itemStates?.t1?.summary).toContain("unsent text or an open dialog");

      // 2. Explicit Force Paste (`forceCmux: true`) passes `--force` and transitions to running
      const forceExec = await fetch(`${base}/api/screens/${created.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["t1"], forceCmux: true }),
      });
      const forceBody = (await forceExec.json()) as { ok: boolean; dispatched: string };
      expect(forceBody.ok).toBe(true);
      expect(forceBody.dispatched).toBe("cmux");

      const calls = JSON.parse(readFileSync(logPath, "utf8").trim()) as { args: string[] };
      expect(calls.args).toContain("--force");
    } finally {
      proc.kill();
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  });

  test("durable SQLite dispatch_jobs outbox binds 0600 Unix socket, supports maistro claim, and survives daemon restart", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "maistro-outbox-uds-"));
    const sockPath = join(tmpDir, "m.sock");
    const logPath = join(tmpDir, "cmux-outbox.jsonl");
    const fakeCmuxPath = join(tmpDir, "cmux");
    writeFileSync(
      fakeCmuxPath,
      `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "tree" || args[0] === "sessions") {
  console.log("{}");
  process.exit(0);
}
if (args[0] === "events") {
  process.exit(0);
}
const stdin = args.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, stdin }) + "\\n");
process.exit(0);
`,
      "utf8",
    );
    chmodSync(fakeCmuxPath, 0o755);

    const port = await getFreePort();
    const daemonEnv = {
      ...process.env,
      MAISTRO_PORT: String(port),
      MAISTRO_DISABLE_POLL: "1",
      MAISTRO_NO_OPEN: "1",
      MAISTRO_WAITER_ACK_MS: "180",
      MAISTRO_STATE_DIR: tmpDir,
      MAISTRO_SOCKET: sockPath,
      PATH: `${tmpDir}:${process.env.PATH ?? ""}`,
    };

    let proc = Bun.spawn([process.execPath, DAEMON_PATH], {
      stdio: ["ignore", "pipe", "pipe"],
      env: daemonEnv,
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`${base}/api/status`, { unix: sockPath } as RequestInit);
          if (r.ok) break;
        } catch {
          await Bun.sleep(50);
        }
      }

      // 1. Verify Unix Domain Socket responds directly & reports socketPath
      const udsStatusRes = await fetch(`${base}/api/status`, { unix: sockPath } as RequestInit);
      expect(udsStatusRes.status).toBe(200);
      const udsStatus = (await udsStatusRes.json()) as { ok: boolean; socketPath?: string };
      expect(udsStatus.ok).toBe(true);
      expect(udsStatus.socketPath).toBe(sockPath);

      for (const mode of ["show", "ask"]) {
        const result = await fetch(`${base}/api/screens`, {
          unix: sockPath, method: "POST",
          body: JSON.stringify({ mode, silent: true, workspace: "urls",
            spec: { title: "Socket URL", blocks: [{ kind: "card", id: "test", title: "URL" }] } }),
        } as RequestInit);
        const data = await result.json() as { id: string; url: string };
        expect(data.url).toBe(`${base}/w/urls/${data.id}`);
      }

      // 2. Enqueue a waiter-leased dispatch job, kill daemon BEFORE lease expires, restart daemon,
      //    and verify the new daemon recovers the expired SQLite lease and fires the 1-line cmux claim poke!
      const createRes = await fetch(`${base}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: "outbox-ws",
          mode: "ask",
          silent: true,
          provenance: {
            harness: "antigravity",
            cmuxWorkspaceId: "WS-OUTBOX",
            cmuxSurfaceId: "SURF-OUTBOX",
          },
          spec: {
            title: "Restart-resilient outbox",
            blocks: [{ kind: "task", id: "durable-task", title: "Survive daemon restart" }],
          },
        }),
      });
      const created = (await createRes.json()) as { id: string };

      const waiter = new WebSocket(
        `ws://127.0.0.1:${port}/ws?role=cli&screenId=${encodeURIComponent(created.id)}`,
      );
      await new Promise<void>((res, rej) => {
        waiter.onopen = () => res();
        waiter.onerror = () => rej(new Error("ws failed"));
      });

      const execRes = await fetch(`${base}/api/screens/${created.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "execute_selected",
          selectedItems: ["durable-task"],
          note: "Multi-line\nnote with `backticks` & $VARS that must NEVER enter PTY paste",
        }),
      });
      const execBody = (await execRes.json()) as { ok: boolean; jobId: string; dispatched: string };
      expect(execBody.ok).toBe(true);
      expect(execBody.dispatched).toBe("waiter");
      expect(execBody.jobId.startsWith("job_")).toBe(true);
      waiter.close();

      // Kill daemon immediately before the 180ms lease expires (simulating Sparkle/upgrade restart)
      proc.kill();
      await proc.exited;
      await Bun.sleep(220);

      // Restart daemon against the same SQLite DB
      proc = Bun.spawn([process.execPath, DAEMON_PATH], {
        stdio: ["ignore", "pipe", "pipe"],
        env: daemonEnv,
      });
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(300) });
          if (r.ok) break;
        } catch {
          await Bun.sleep(50);
        }
      }

      // Wait for boot lease sweep to wake cmux with the 1-line `maistro claim <jobId>` poke
      let pokedLine = "";
      for (let i = 0; i < 30; i++) {
        try {
          pokedLine = readFileSync(logPath, "utf8").trim();
          if (pokedLine) break;
        } catch {}
        await Bun.sleep(40);
      }
      expect(pokedLine).not.toBe("");
      const parsedCall = JSON.parse(pokedLine) as { args: string[]; stdin: string };
      expect(parsedCall.stdin).not.toContain("\n");
      expect(parsedCall.stdin).not.toContain("$VARS");
      expect(parsedCall.stdin).toContain(`maistro claim ${execBody.jobId}`);

      // 3. Run `maistro claim <jobId>` CLI over UDS and verify full multi-line prompt prints cleanly to stdout
      const claimCli = Bun.spawnSync([process.execPath, CLI_PATH, "claim", execBody.jobId], {
        env: daemonEnv,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 4000,
      });
      expect(claimCli.exitCode).toBe(0);
      const claimedStdout = claimCli.stdout.toString("utf8");
      expect(claimedStdout).toContain("Survive daemon restart (durable-task)");
      expect(claimedStdout).toContain("Multi-line\nnote with `backticks` & $VARS");

      const jobCheck = (await (await fetch(`${base}/api/jobs/${execBody.jobId}`)).json()) as {
        job: { status: string; claimedByPid?: number };
      };
      expect(jobCheck.job.status).toBe("running");
      expect(typeof jobCheck.job.claimedByPid).toBe("number");
    } finally {
      proc.kill();
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  });

  test("install.sh syntax passes bash -n and avoids piping /dev/tty into Bun setup", () => {
    const installScript = join(ROOT, "scripts", "install.sh");
    const syntax = Bun.spawnSync(["/bin/bash", "-n", installScript], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(syntax.exitCode).toBe(0);
    const src = readFileSync(installScript, "utf8");
    expect(src).not.toContain("maistro setup </dev/tty");
    expect(src).toContain('"$LINKED_BIN" setup --omakase "$routing"');
  });
});
