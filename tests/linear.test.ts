import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mergeLinearIssues,
  normalizeLinearIssues,
  PaletteStore,
  parseLinearUrlMeta,
} from "../src/store.ts";
import { validateSpec } from "../src/validate.ts";
import type { ScreenRecord } from "../src/types.ts";

const DAEMON_PATH = join(import.meta.dir, "..", "src", "daemon.ts");
const CLI_PATH = join(import.meta.dir, "..", "bin", "maistro.ts");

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

async function waitForDaemon(port: number): Promise<void> {
  const url = `http://127.0.0.1:${port}/api/status`;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await Bun.sleep(50);
  }
  throw new Error(`Test daemon on port ${port} did not become ready`);
}

describe("Linear helpers & validation", () => {
  test("parseLinearUrlMeta extracts uppercase identifier and preserves URLs", () => {
    expect(parseLinearUrlMeta("https://linear.app/acme/issue/eng-870/add-linear-support")).toEqual({
      identifier: "ENG-870",
      url: "https://linear.app/acme/issue/eng-870/add-linear-support",
    });
    expect(parseLinearUrlMeta("eng-42")).toEqual({ identifier: "ENG-42" });
    expect(parseLinearUrlMeta("  FS2-109  ")).toEqual({ identifier: "FS2-109" });
    expect(parseLinearUrlMeta("https://linear.app/acme/custom-link")).toEqual({
      url: "https://linear.app/acme/custom-link",
    });
    expect(parseLinearUrlMeta("   ")).toEqual({});
  });

  test("normalizeLinearIssues & mergeLinearIssues deduplicate by (identifier, blockId) and upsert fields", () => {
    const initial = normalizeLinearIssues(
      [
        "eng-870",
        {
          url: "https://linear.app/acme/issue/ENG-870/my-ticket",
          title: "First-class Linear support",
          state: "In Progress",
          stateType: "started",
          priority: 2,
          parentIdentifier: "eng-800",
          addedBy: "claude",
        },
        {
          identifier: "eng-870",
          blockId: "task-1",
          title: "Block-scoped copy",
        },
      ],
      1_700_000_000_000,
    );

    expect(initial).toHaveLength(2);
    const screenLevel = initial.find((l) => !l.blockId)!;
    expect(screenLevel.id).toMatch(/^lin_/);
    expect(screenLevel.identifier).toBe("ENG-870");
    expect(screenLevel.url).toBe("https://linear.app/acme/issue/ENG-870/my-ticket");
    expect(screenLevel.title).toBe("First-class Linear support");
    expect(screenLevel.state).toBe("In Progress");
    expect(screenLevel.stateType).toBe("started");
    expect(screenLevel.priority).toBe(2);
    expect(screenLevel.parentIdentifier).toBe("ENG-800");
    expect(screenLevel.addedBy).toBe("claude");

    const blockLevel = initial.find((l) => l.blockId === "task-1")!;
    expect(blockLevel.identifier).toBe("ENG-870");
    expect(blockLevel.title).toBe("Block-scoped copy");

    // Merge updates existing screen-level entry without duplicating
    const merged = mergeLinearIssues(
      initial,
      [{ identifier: "ENG-870", state: "Done", stateType: "completed" }],
      1_700_000_005_000,
    );
    expect(merged).toHaveLength(2);
    const updatedScreenLevel = merged.find((l) => !l.blockId)!;
    expect(updatedScreenLevel.id).toBe(screenLevel.id);
    expect(updatedScreenLevel.state).toBe("Done");
    expect(updatedScreenLevel.stateType).toBe("completed");
    expect(updatedScreenLevel.title).toBe("First-class Linear support");
  });

  test("validateSpec validates spec.linearIssues and block.linearIssues arrays", () => {
    expect(
      validateSpec({
        title: "Valid",
        linearIssues: ["ENG-1"],
        blocks: [{ kind: "task", id: "t1", title: "Do it", linearIssue: "ENG-2", linearIssues: ["ENG-3"] }],
      }).ok,
    ).toBe(true);

    const badSpec = validateSpec({
      title: "Bad",
      linearIssues: "ENG-1" as unknown as string[],
      blocks: [{ kind: "task", id: "t1", title: "Do it", linearIssues: "ENG-2" as unknown as string[] }],
    });
    expect(badSpec.ok).toBe(false);
    expect(badSpec.issues.some((i) => i.path === "$.linearIssues")).toBe(true);
    expect(badSpec.issues.some((i) => i.path === "$.blocks[0].linearIssues")).toBe(true);
  });
});

describe("PaletteStore Linear persistence, FTS5 & migrations", () => {
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "maistro-linear-store-"));
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("createScreen collects spec.linearIssues, input.linearIssues, and inline block.linearIssue/linearIssues", () => {
    const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
    try {
      const screen = store.createScreen({
        mode: "show",
        workspace: "eng",
        linearIssues: [{ url: "https://linear.app/acme/issue/ENG-100/epic", title: "Epic" }],
        spec: {
          title: "Sprint Plan",
          linearIssues: ["ENG-101"],
          blocks: [
            {
              kind: "task",
              id: "t1",
              title: "Subtask A",
              linearIssue: { identifier: "eng-102", parentIdentifier: "eng-100", title: "Sub A" },
            },
            {
              kind: "task",
              id: "t2",
              title: "Subtask B",
              linearIssues: ["https://linear.app/acme/issue/ENG-103/sub-b"],
            },
          ],
        },
      });

      expect(screen.linearIssues).toHaveLength(4);
      expect(screen.linearIssues?.find((l) => l.identifier === "ENG-100")?.blockId).toBeUndefined();
      expect(screen.linearIssues?.find((l) => l.identifier === "ENG-101")?.blockId).toBeUndefined();
      const t1Issue = screen.linearIssues?.find((l) => l.identifier === "ENG-102");
      expect(t1Issue?.blockId).toBe("t1");
      expect(t1Issue?.parentIdentifier).toBe("ENG-100");
      const t2Issue = screen.linearIssues?.find((l) => l.identifier === "ENG-103");
      expect(t2Issue?.blockId).toBe("t2");
      expect(t2Issue?.url).toBe("https://linear.app/acme/issue/ENG-103/sub-b");

      // Reload from DB
      const fetched = store.getScreen(screen.id)!;
      expect(fetched.linearIssues).toHaveLength(4);

      // Remove by case-insensitive identifier, URL, and id
      const afterRemoveId = store.updateScreen(screen.id, {
        removeLinearIssueIds: ["eng-101", "https://linear.app/acme/issue/ENG-103/sub-b", t1Issue!.id],
      })!;
      expect(afterRemoveId.linearIssues?.map((l) => l.identifier)).toEqual(["ENG-100"]);

      // Clear with null
      const cleared = store.updateScreen(screen.id, { linearIssues: null })!;
      expect(cleared.linearIssues).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("FTS5 search finds screens by Linear identifier and title, and migrates legacy screens_fts without linear_issues", () => {
    const dbPath = join(tmpDir, "legacy-fts.db");

    // Seed a DB with an older schema (missing linear_issues_json and screens_fts without linear_issues)
    const rawDb = new Database(dbPath, { create: true });
    rawDb.run(`
      CREATE TABLE workspaces (
        slug TEXT PRIMARY KEY,
        repo_path TEXT,
        last_active_at INTEGER NOT NULL,
        archived_at INTEGER
      );
      CREATE TABLE screens (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        repo_path TEXT,
        branch TEXT,
        tag TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        priority TEXT,
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        prs_json TEXT NOT NULL DEFAULT '[]',
        starred_items_json TEXT NOT NULL DEFAULT '[]',
        provenance_json TEXT,
        notes TEXT NOT NULL DEFAULT '',
        superseded_by TEXT,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        spec_json TEXT NOT NULL,
        response_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT 0,
        answered_at INTEGER,
        delivered_at INTEGER,
        archived_at INTEGER
      );
      CREATE VIRTUAL TABLE screens_fts USING fts5(
        screen_id UNINDEXED,
        title,
        body,
        notes,
        tags,
        prs,
        artifacts,
        workspace,
        branch,
        tokenize='porter unicode61'
      );
      INSERT INTO workspaces (slug, last_active_at) VALUES ('acme', 1700000000000);
      INSERT INTO screens (id, workspace, mode, status, title, spec_json, created_at, updated_at)
      VALUES ('s_legacy', 'acme', 'show', 'shown', 'Legacy Screen Alpha', '{"title":"Legacy Screen Alpha"}', 1700000000000, 1700000000000);
      INSERT INTO screens_fts (screen_id, title, body, notes, tags, prs, artifacts, workspace, branch)
      VALUES ('s_legacy', 'Legacy Screen Alpha', '', '', '', '', '', 'acme', '');
    `);
    rawDb.close();

    // Opening PaletteStore should migrate screens + recreate & backfill screens_fts with linear_issues
    const store = new PaletteStore({ path: dbPath, persisted: true, isCanonicalDefault: false });
    try {
      // Legacy row backfilled into recreated FTS5
      expect(store.searchScreens("Legacy Screen Alpha").map((s) => s.id)).toContain("s_legacy");

      // Attach a Linear issue and search by identifier & title
      store.updateScreen("s_legacy", {
        addLinearIssues: [
          {
            url: "https://linear.app/acme/issue/ENG-870/quantum-cache",
            title: "Quantum Cache Invalidation",
          },
        ],
      });

      const byKey = store.searchScreens("ENG-870");
      expect(byKey.map((s) => s.id)).toContain("s_legacy");

      const byTitle = store.searchScreens("Quantum Cache");
      expect(byTitle.map((s) => s.id)).toContain("s_legacy");
    } finally {
      store.close();
    }
  });

  test("exportMarkdown includes linked PRs and Linear issues with blockId", () => {
    const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
    try {
      const screen = store.createScreen({
        mode: "show",
        workspace: "acme",
        prs: [{ url: "https://github.com/acme/app/pull/42", title: "Fix cache", status: "open" }],
        linearIssues: [
          {
            identifier: "ENG-870",
            url: "https://linear.app/acme/issue/ENG-870/cache",
            title: "Cache bug",
            state: "In Progress",
            parentIdentifier: "ENG-800",
            blockId: "task-1",
          },
        ],
        spec: { title: "Cache Investigation", blocks: [] },
      });
      store.updateScreen(screen.id, { notes: "Verified fix" });

      const md = store.exportMarkdown("acme");
      expect(md).toContain("**PRs:** [#42 Fix cache](https://github.com/acme/app/pull/42) (open)");
      expect(md).toContain(
        "**Linear Issues:** [ENG-870](https://linear.app/acme/issue/ENG-870/cache) Cache bug (In Progress) ↳ parent `ENG-800` [block: `task-1`]",
      );
    } finally {
      store.close();
    }
  });
});

describe("Daemon & CLI: Linear commands, actor attribution, and review guard", () => {
  let port = 0;
  let tmpDir = "";
  let dbPath = "";
  let daemonProc: Subprocess | null = null;
  let cliEnv: Record<string, string> = {};

  function runCli(args: string[], stdin?: string): { exitCode: number; stdout: string; stderr: string } {
    const res = Bun.spawnSync([process.execPath, CLI_PATH, ...args], {
      env: cliEnv,
      stdin: stdin !== undefined ? new TextEncoder().encode(stdin) : undefined,
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: res.exitCode,
      stdout: new TextDecoder().decode(res.stdout),
      stderr: new TextDecoder().decode(res.stderr),
    };
  }

  beforeAll(async () => {
    port = await getFreePort();
    tmpDir = mkdtempSync(join(tmpdir(), "maistro-linear-cli-"));
    dbPath = join(tmpDir, "palette.db");
    const stateDir = join(tmpDir, "state");
    cliEnv = {
      ...process.env,
      MAISTRO_PORT: String(port),
      MAISTRO_DB_FILE: dbPath,
      MAISTRO_STATE_DIR: stateDir,
      MAISTRO_NO_OPEN: "1",
      MAISTRO_DISABLE_POLL: "1",
    };

    daemonProc = Bun.spawn([process.execPath, DAEMON_PATH], {
      stdio: ["ignore", "pipe", "pipe"],
      env: cliEnv,
    });
    await waitForDaemon(port);
  });

  afterAll(async () => {
    if (daemonProc) {
      daemonProc.kill();
      await daemonProc.exited.catch(() => {});
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("maistro linear add/remove CLI with --block, --parent, --status, --state-type", async () => {
    const createRes = runCli(
      ["show", "--workspace", "acme", "--silent", "--linear", "ENG-500"],
      JSON.stringify({
        title: "Linear CLI Test",
        blocks: [{ kind: "task", id: "sub-1", title: "Implement backend" }],
      }),
    );
    expect(createRes.exitCode).toBe(0);
    const created = JSON.parse(createRes.stdout) as { id: string };

    const addRes = runCli([
      "linear",
      "add",
      created.id,
      "https://linear.app/acme/issue/eng-501/backend-subtask",
      "--title",
      "Backend Subtask",
      "--status",
      "In Progress",
      "--state-type",
      "started",
      "--parent",
      "eng-500",
      "--block",
      "sub-1",
    ]);
    expect(addRes.exitCode).toBe(0);

    const getRes = await fetch(`http://127.0.0.1:${port}/api/screens/${created.id}`);
    const { screen } = (await getRes.json()) as { screen: ScreenRecord };
    expect(screen.linearIssues).toHaveLength(2);

    const sub = screen.linearIssues?.find((l) => l.identifier === "ENG-501")!;
    expect(sub.url).toBe("https://linear.app/acme/issue/eng-501/backend-subtask");
    expect(sub.title).toBe("Backend Subtask");
    expect(sub.state).toBe("In Progress");
    expect(sub.stateType).toBe("started");
    expect(sub.parentIdentifier).toBe("ENG-500");
    expect(sub.blockId).toBe("sub-1");

    const rmRes = runCli(["linear", "remove", created.id, "eng-501"]);
    expect(rmRes.exitCode).toBe(0);

    const getRes2 = await fetch(`http://127.0.0.1:${port}/api/screens/${created.id}`);
    const { screen: afterRm } = (await getRes2.json()) as { screen: ScreenRecord };
    expect(afterRm.linearIssues?.map((l) => l.identifier)).toEqual(["ENG-500"]);
  });

  test("CLI PATCH calls record actor = 'agent' in screen_events while direct UI PATCH defaults to 'user'", async () => {
    const createRes = runCli(
      ["show", "--workspace", "acme", "--silent"],
      JSON.stringify({
        title: "Actor Attribution Test",
        blocks: [{ kind: "task", id: "t1", title: "Task 1" }],
      }),
    );
    expect(createRes.exitCode).toBe(0);
    const { id } = JSON.parse(createRes.stdout) as { id: string };

    // CLI update -> should record actor = "agent"
    const updRes = runCli(["update", id, "--status", "review"]);
    expect(updRes.exitCode).toBe(0);

    // Direct PATCH without X-Maistro-Actor -> should record actor = "user"
    const patchRes = await fetch(`http://127.0.0.1:${port}/api/screens/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    expect(patchRes.ok).toBe(true);

    const db = new Database(dbPath, { readonly: true });
    try {
      const events = db
        .query<{ field: string; from_value: string | null; to_value: string | null; actor: string }, [string]>(
          "SELECT field, from_value, to_value, actor FROM screen_events WHERE screen_id = ? ORDER BY id ASC",
        )
        .all(id);
      const reviewEvt = events.find((e) => e.field === "status" && e.to_value === "review");
      const doneEvt = events.find((e) => e.field === "status" && e.to_value === "done");
      expect(reviewEvt?.actor).toBe("agent");
      expect(doneEvt?.actor).toBe("user");
    } finally {
      db.close();
    }
  });

  test("maistro review guard refuses unanswered choice screens without started work, allows --force / started / answered / non-choice", async () => {
    const choiceSpec = JSON.stringify({
      title: "Architecture Choice",
      blocks: [
        {
          kind: "choice",
          id: "db",
          title: "Database",
          options: [
            { value: "sqlite", label: "SQLite" },
            { value: "postgres", label: "Postgres" },
          ],
        },
      ],
    });

    // 1. Fresh unanswered choice screen with empty itemStates -> refused
    const c1 = JSON.parse(runCli(["show", "--workspace", "acme", "--silent"], choiceSpec).stdout) as { id: string };
    const refused = runCli(["review", c1.id, "--note", "Accidental review"]);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain(`Refusing to mark ${c1.id} as review`);
    expect(refused.stderr).toContain("--force");

    // 2. Same screen with --force -> allowed
    const forced = runCli(["review", c1.id, "--force", "--note", "Intentional"]);
    expect(forced.exitCode).toBe(0);

    // 3. Choice screen with started work (itemStates non-empty) -> allowed
    const c2 = JSON.parse(runCli(["show", "--workspace", "acme", "--silent"], choiceSpec).stdout) as { id: string };
    expect(runCli(["start", c2.id]).exitCode).toBe(0);
    expect(runCli(["review", c2.id, "--note", "Work finished"]).exitCode).toBe(0);

    // 4. Choice screen with answered decision (via browser WS answer, with empty itemStates) -> allowed
    const c3 = JSON.parse(runCli(["show", "--workspace", "acme", "--silent"], choiceSpec).stdout) as { id: string };
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=browser`);
      ws.onerror = () => reject(new Error("WS error"));
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: "answer",
            screenId: c3.id,
            response: {
              action: "submit",
              decisions: { db: "sqlite" },
              checklists: {},
              comments: {},
              note: "",
            },
          }),
        );
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type?: string; screens?: ScreenRecord[] };
        if (msg.type === "state" && msg.screens?.some((s) => s.id === c3.id && s.status === "answered")) {
          ws.close();
          resolve();
        }
      };
    });
    expect(runCli(["review", c3.id, "--note", "Implemented chosen option"]).exitCode).toBe(0);

    // 5. Screen without choice blocks -> allowed immediately
    const nonChoice = JSON.parse(
      runCli(
        ["show", "--workspace", "acme", "--silent"],
        JSON.stringify({
          title: "Task Only",
          blocks: [{ kind: "task", id: "t1", title: "Ship feature" }],
        }),
      ).stdout,
    ) as { id: string };
    expect(runCli(["review", nonChoice.id, "--note", "Ready"]).exitCode).toBe(0);
  });
});
