import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PaletteStore } from "../src/store.ts";
import type { ReplyUpdate } from "../src/replies.ts";
import type { DecisionEntry, ScreenRecord, StateBroadcast, WorkspaceSummary } from "../src/types.ts";

const DAEMON_PATH = join(import.meta.dir, "..", "src", "daemon.ts");
const PKG_VERSION = (
  JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }
).version;

interface AnsweredMessage {
  type: "answered";
  screenId: string;
  response: {
    action?: "submit" | "execute" | "execute_selected";
    selectedItems?: string[];
    starredItems?: string[];
    decisions: Record<string, string | string[] | null>;
    checklists: Record<string, string[]>;
    comments: Record<string, string>;
    note: string;
  };
}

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

function connectWs(url: string): Promise<{
  ws: WebSocket;
  nextMessage: <T = unknown>(predicate?: (msg: T) => boolean, timeoutMs?: number) => Promise<T>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue: unknown[] = [];
    const waiters: Array<{
      predicate: (msg: unknown) => boolean;
      resolve: (msg: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }> = [];

    ws.onmessage = (ev) => {
      const parsed = JSON.parse(String(ev.data)) as unknown;
      const idx = waiters.findIndex((w) => w.predicate(parsed));
      if (idx !== -1) {
        const [waiter] = waiters.splice(idx, 1);
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
        }
      } else {
        queue.push(parsed);
      }
    };

    ws.onerror = () => reject(new Error(`WebSocket error connecting to ${url}`));
    ws.onopen = () => {
      resolve({
        ws,
        nextMessage<T = unknown>(predicate: (msg: T) => boolean = () => true, timeoutMs = 4000): Promise<T> {
          const queuedIdx = queue.findIndex((m) => predicate(m as T));
          if (queuedIdx !== -1) {
            const [item] = queue.splice(queuedIdx, 1);
            return Promise.resolve(item as T);
          }
          return new Promise<T>((res, rej) => {
            const timer = setTimeout(() => {
              const wIdx = waiters.findIndex((w) => w.timer === timer);
              if (wIdx !== -1) waiters.splice(wIdx, 1);
              rej(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
            }, timeoutMs);
            waiters.push({
              predicate: predicate as (msg: unknown) => boolean,
              resolve: res as (msg: unknown) => void,
              reject: rej,
              timer,
            });
          });
        },
        close() {
          if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
          return new Promise<void>((res) => {
            ws.addEventListener("close", () => res(), { once: true });
            ws.close();
          });
        },
      });
    };
  });
}

async function spawnTestDaemon(port: number, extraEnv: Record<string, string> = {}): Promise<Subprocess> {
  const proc = Bun.spawn([process.execPath, DAEMON_PATH], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      MAISTRO_PORT: String(port),
      MAISTRO_DISABLE_POLL: "1",
      MAISTRO_NO_OPEN: "1",
      MAISTRO_DB_FILE: extraEnv.MAISTRO_STATE_FILE || extraEnv.MAISTRO_STATE_DIR ? undefined : "none",
      ...extraEnv,
    },
  });

  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(400) });
      if (res.ok) return proc;
    } catch {
      await Bun.sleep(50);
    }
  }
  proc.kill();
  throw new Error(`Test daemon failed to start on port ${port}`);
}

describe("maistro daemon", () => {
  let port = 0;
  let baseHttp = "";
  let baseWs = "";
  let daemonProc: Subprocess | null = null;
  let stoppedCleanly = false;

  beforeAll(async () => {
    port = await getFreePort();
    if (port === 4747) {
      port = 14749;
    }
    baseHttp = `http://127.0.0.1:${port}`;
    baseWs = `ws://127.0.0.1:${port}`;
    daemonProc = await spawnTestDaemon(port);
  });

  afterAll(async () => {
    if (daemonProc && !stoppedCleanly) {
      try {
        await fetch(`${baseHttp}/api/stop`, { method: "POST", signal: AbortSignal.timeout(500) });
      } catch {
        daemonProc.kill();
      }
      await daemonProc.exited;
    }
  });

  test("GET /api/status reports healthy initial state", async () => {
    const res = await fetch(`${baseHttp}/api/status`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      version: string;
      pid: number;
      uptimeMs: number;
      port: number;
      url: string;
      browserClients: number;
      screenCount: number;
      pendingCount: number;
      undeliveredCount: number;
      workspaceCount: number;
      persisted: boolean;
    };
    expect(body).toMatchObject({
      ok: true,
      version: PKG_VERSION,
      port,
      url: baseHttp,
      browserClients: 0,
      screenCount: 0,
      pendingCount: 0,
      undeliveredCount: 0,
      workspaceCount: 0,
      persisted: false,
    });
    expect(body.pid).toBeGreaterThan(0);
    expect(body.uptimeMs).toBeGreaterThanOrEqual(0);
  });

  test("restricts HTTP and WebSocket requests to the inbox origin", async () => {
    const status = (headers: HeadersInit) => fetch(`${baseHttp}/api/status`, { headers });
    expect((await status({ origin: baseHttp })).status).toBe(200);
    expect((await status({ host: `untrusted.invalid:${port}` })).status).toBe(403);
    expect((await status({ "sec-fetch-site": "same-site" })).status).toBe(403);
    const link = await fetch(`${baseHttp}/w/demo`, { headers: { "sec-fetch-site": "cross-site" } });
    expect(link.status).toBe(200);
    expect(link.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    for (const origin of ["null", "https://untrusted.invalid", "http://127.0.0.1:1234"]) {
      expect((await status({ origin })).status).toBe(403);
      const res = await fetch(`${baseHttp}/ws`, { headers: { origin, upgrade: "websocket" } });
      expect(res.status).toBe(403);
    }
  });

  test("POST /api/screens supports silent show and ask screens with workspace URLs", async () => {
    const showRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "show",
        silent: true,
        spec: {
          title: "Build Status",
          blocks: [{ kind: "card", id: "build", title: "All checks green", tone: "green" }],
        },
      }),
    });
    expect(showRes.status).toBe(200);
    const showData = (await showRes.json()) as {
      ok: boolean;
      id: string;
      workspace: string;
      url: string;
      reusedTab: boolean;
    };
    expect(showData.ok).toBe(true);
    expect(showData.id).toStartWith("s_");
    expect(showData.workspace).toBe("general");
    expect(showData.url).toBe(`${baseHttp}/w/general/${showData.id}`);
    expect(showData.reusedTab).toBe(false);

    const statusAfterShow = (await (await fetch(`${baseHttp}/api/status`)).json()) as {
      screenCount: number;
      pendingCount: number;
      workspaceCount: number;
    };
    expect(statusAfterShow.screenCount).toBe(1);
    expect(statusAfterShow.pendingCount).toBe(0);
    expect(statusAfterShow.workspaceCount).toBe(1);

    const askRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "ask",
        silent: true,
        workspace: "Enrollment Desk",
        branch: "feat/ledger",
        spec: {
          title: "Architecture Decision",
          blocks: [
            {
              kind: "choice",
              id: "storage",
              title: "Storage Engine",
              options: [
                { value: "sqlite", label: "SQLite", recommended: true },
                { value: "postgres", label: "Postgres" },
              ],
            },
          ],
        },
      }),
    });
    expect(askRes.status).toBe(200);
    const askData = (await askRes.json()) as { ok: boolean; id: string; workspace: string; url: string };
    expect(askData.ok).toBe(true);
    expect(askData.workspace).toBe("enrollment-desk");
    expect(askData.url).toBe(`${baseHttp}/w/enrollment-desk/${askData.id}`);

    const statusAfterAsk = (await (await fetch(`${baseHttp}/api/status`)).json()) as {
      screenCount: number;
      pendingCount: number;
      workspaceCount: number;
    };
    expect(statusAfterAsk.screenCount).toBe(2);
    expect(statusAfterAsk.pendingCount).toBe(1);
    expect(statusAfterAsk.workspaceCount).toBe(2);
  });

  test("browser WebSocket receives state updates, delivers answer, and wakes CLI waiter", async () => {
    const browser = await connectWs(`${baseWs}/ws?role=browser`);
    const initialState = await browser.nextMessage<StateBroadcast>((m) => m.type === "state");
    expect(initialState.version).toBe(PKG_VERSION);
    expect(initialState.soundEnabled).toBe(true);
    expect(initialState.screens.length).toBe(2);
    expect(initialState.workspaces.length).toBe(2);

    const postRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "ask",
        silent: true,
        workspace: "enrollment-desk",
        branch: "staging",
        spec: {
          title: "Release Checklist",
          blocks: [
            {
              kind: "choice",
              id: "target",
              title: "Deploy Target",
              options: [
                { value: "staging", label: "Staging", recommended: true },
                { value: "prod", label: "Production" },
              ],
            },
            {
              kind: "checklist",
              id: "gates",
              title: "Gates",
              items: [
                { id: "types", label: "Typecheck", checked: true },
                { id: "tests", label: "Tests", checked: true },
              ],
            },
          ],
        },
      }),
    });
    const created = (await postRes.json()) as { id: string; workspace: string; reusedTab: boolean };
    expect(created.reusedTab).toBe(true);

    const pushState = await browser.nextMessage<StateBroadcast>(
      (m) => m.type === "state" && m.focusId === created.id,
    );
    expect(pushState.focusWorkspace).toBe("enrollment-desk");
    expect(pushState.chimeMode).toBeUndefined();
    expect(pushState.screens.some((s) => s.id === created.id && s.status === "pending")).toBe(true);

    const cliWaiter = await connectWs(`${baseWs}/ws?role=cli&screenId=${encodeURIComponent(created.id)}`);

    const submittedResponse = {
      decisions: { target: "staging" },
      checklists: { gates: ["types", "tests"] },
      comments: { target: "Ship to staging first", "diff-1:L42": "Check null guard here" },
      note: "Looks good to go",
    };

    browser.ws.send(
      JSON.stringify({
        type: "answer",
        screenId: created.id,
        response: submittedResponse,
      }),
    );

    const answeredMsg = await cliWaiter.nextMessage<AnsweredMessage>(
      (m) => m.type === "answered" && m.screenId === created.id,
    );
    expect(answeredMsg).toEqual({
      type: "answered",
      screenId: created.id,
      response: submittedResponse,
    });

    const updatedState = await browser.nextMessage<StateBroadcast>(
      (m) =>
        m.type === "state" &&
        m.screens.some((s) => s.id === created.id && s.status === "answered"),
    );
    const updatedScreen = updatedState.screens.find((s) => s.id === created.id);
    expect(updatedScreen?.response).toEqual(submittedResponse);
    expect(updatedScreen?.deliveredAt).toBeGreaterThan(0);

    await cliWaiter.close();
    await browser.close();
  });

  test("workspace-scoped WebSocket isolation prevents cross-workspace focus hijack", async () => {
    const taxiTab = await connectWs(`${baseWs}/ws?role=browser&workspace=taxi`);
    await taxiTab.nextMessage<StateBroadcast>((m) => m.type === "state");

    // Push to enrollment-desk while only taxi tab is open -> reusedTab must be false
    const res1 = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "show",
        silent: true,
        workspace: "enrollment-desk",
        spec: { title: "Desk Only Push", blocks: [] },
      }),
    });
    const data1 = (await res1.json()) as { id: string; reusedTab: boolean };
    expect(data1.reusedTab).toBe(false);

    const taxiState1 = await taxiTab.nextMessage<StateBroadcast>(
      (m) => m.type === "state" && m.screens.some((s) => s.id === data1.id),
    );
    expect(taxiState1.focusId).toBeUndefined();
    expect(taxiState1.focusWorkspace).toBeUndefined();

    // Now also open enrollment-desk tab and wildcard (*) inbox tab
    const deskTab = await connectWs(`${baseWs}/ws?role=browser&workspace=enrollment-desk`);
    await deskTab.nextMessage<StateBroadcast>((m) => m.type === "state");
    const inboxTab = await connectWs(`${baseWs}/ws?role=browser&workspace=*`);
    await inboxTab.nextMessage<StateBroadcast>((m) => m.type === "state");

    const res2 = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "ask",
        silent: true,
        workspace: "enrollment-desk",
        spec: { title: "Desk Targeted Ask", blocks: [] },
      }),
    });
    const data2 = (await res2.json()) as { id: string; reusedTab: boolean };
    expect(data2.reusedTab).toBe(true);

    const [taxiState2, deskState2, inboxState2] = await Promise.all([
      taxiTab.nextMessage<StateBroadcast>((m) => m.type === "state" && m.screens.some((s) => s.id === data2.id)),
      deskTab.nextMessage<StateBroadcast>((m) => m.type === "state" && m.screens.some((s) => s.id === data2.id)),
      inboxTab.nextMessage<StateBroadcast>((m) => m.type === "state" && m.screens.some((s) => s.id === data2.id)),
    ]);

    expect(taxiState2.focusId).toBeUndefined();
    expect(deskState2.focusId).toBe(data2.id);
    expect(deskState2.focusWorkspace).toBe("enrollment-desk");
    expect(inboxState2.focusId).toBe(data2.id);
    expect(inboxState2.focusWorkspace).toBe("enrollment-desk");

    // Re-subscribe taxiTab to enrollment-desk and verify it receives state
    taxiTab.ws.send(JSON.stringify({ type: "subscribe", workspace: "enrollment-desk" }));
    const resubState = await taxiTab.nextMessage<StateBroadcast>((m) => m.type === "state");
    expect(resubState.screens.length).toBeGreaterThan(0);

    await taxiTab.close();
    await deskTab.close();
    await inboxTab.close();
  });

  test("undelivered answer recovery works via REST and CLI late-attach", async () => {
    const browser = await connectWs(`${baseWs}/ws?role=browser&workspace=*`);
    await browser.nextMessage<StateBroadcast>((m) => m.type === "state");

    // Create two ask screens without any CLI waiter attached
    const createAsk = async (title: string) => {
      const res = await fetch(`${baseHttp}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "ask",
          silent: true,
          workspace: "recovery-ws",
          spec: { title, blocks: [] },
        }),
      });
      return (await res.json()) as { id: string };
    };

    const s1 = await createAsk("Undelivered REST");
    const s2 = await createAsk("Undelivered Late CLI");

    browser.ws.send(
      JSON.stringify({
        type: "answer",
        screenId: s1.id,
        response: { decisions: { ok: "yes" }, checklists: {}, comments: {}, note: "REST ack" },
      }),
    );
    await browser.nextMessage<StateBroadcast>(
      (m) => m.type === "state" && m.screens.some((s) => s.id === s1.id && s.status === "answered"),
    );

    browser.ws.send(
      JSON.stringify({
        type: "answer",
        screenId: s2.id,
        response: { decisions: { ok: "yes" }, checklists: {}, comments: {}, note: "Late CLI ack" },
      }),
    );
    await browser.nextMessage<StateBroadcast>(
      (m) => m.type === "state" && m.screens.some((s) => s.id === s2.id && s.status === "answered"),
    );

    const undeliveredRes = await fetch(`${baseHttp}/api/screens?undelivered=1&workspace=recovery-ws`);
    expect(undeliveredRes.status).toBe(200);
    const undeliveredData = (await undeliveredRes.json()) as { ok: boolean; screens: ScreenRecord[] };
    expect(undeliveredData.screens.map((s) => s.id).sort()).toEqual([s1.id, s2.id].sort());

    // Mark s1 delivered via REST
    const delivRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(s1.id)}/delivered`, {
      method: "POST",
    });
    expect(delivRes.status).toBe(200);

    // Late-attach CLI waiter for s2: should receive answered immediately and mark delivered
    const lateCli = await connectWs(`${baseWs}/ws?role=cli&screenId=${encodeURIComponent(s2.id)}`);
    const lateMsg = await lateCli.nextMessage<AnsweredMessage>((m) => m.type === "answered");
    expect(lateMsg.screenId).toBe(s2.id);
    expect(lateMsg.response.note).toBe("Late CLI ack");
    await lateCli.close();

    // Now undelivered list for recovery-ws should be empty
    const afterRes = await fetch(`${baseHttp}/api/screens?undelivered=1&workspace=recovery-ws`);
    const afterData = (await afterRes.json()) as { screens: ScreenRecord[] };
    expect(afterData.screens.length).toBe(0);

    await browser.close();
  });

  test("archive/unarchive and Markdown export work end-to-end", async () => {
    const listRes = await fetch(`${baseHttp}/api/screens?workspace=enrollment-desk&status=answered`);
    const listData = (await listRes.json()) as { screens: ScreenRecord[] };
    expect(listData.screens.length).toBe(1);
    const targetId = listData.screens[0]!.id;

    // Export JSON format
    const exportJsonRes = await fetch(`${baseHttp}/api/export?workspace=enrollment-desk`);
    expect(exportJsonRes.status).toBe(200);
    const exportJson = (await exportJsonRes.json()) as { ok: boolean; markdown: string };
    expect(exportJson.ok).toBe(true);
    expect(exportJson.markdown).toContain("# mAIstro Decision Log");
    expect(exportJson.markdown).toContain("## Release Checklist");
    expect(exportJson.markdown).toContain("**Deploy Target:** staging");
    expect(exportJson.markdown).toContain("**Branch:** `staging`");
    expect(exportJson.markdown).toContain("Looks good to go");

    // Export raw Markdown format
    const exportMdRes = await fetch(`${baseHttp}/api/export?workspace=enrollment-desk&format=md`);
    expect(exportMdRes.status).toBe(200);
    expect(exportMdRes.headers.get("content-type")).toContain("text/markdown");
    const mdText = await exportMdRes.text();
    expect(mdText).toContain("## Release Checklist");

    // Archive the screen
    const archRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(targetId)}/archive`, {
      method: "POST",
    });
    expect(archRes.status).toBe(200);
    const archBody = (await archRes.json()) as { ok: boolean; screen: ScreenRecord };
    expect(archBody.screen.archivedAt).toBeGreaterThan(0);

    // Excluded by default, included with ?archived=1
    const defaultList = (await (await fetch(`${baseHttp}/api/screens?workspace=enrollment-desk&status=answered`)).json()) as {
      screens: ScreenRecord[];
    };
    expect(defaultList.screens.length).toBe(0);

    const withArchList = (await (
      await fetch(`${baseHttp}/api/screens?workspace=enrollment-desk&status=answered&archived=1`)
    ).json()) as { screens: ScreenRecord[] };
    expect(withArchList.screens.length).toBe(1);

    // Unarchive the screen
    const unarchRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(targetId)}/unarchive`, {
      method: "POST",
    });
    expect(unarchRes.status).toBe(200);
    const unarchBody = (await unarchRes.json()) as { ok: boolean; screen: ScreenRecord };
    expect(unarchBody.screen.archivedAt).toBeUndefined();

    const restoredList = (await (
      await fetch(`${baseHttp}/api/screens?workspace=enrollment-desk&status=answered`)
    ).json()) as { screens: ScreenRecord[] };
    expect(restoredList.screens.length).toBe(1);
  });

  test("sound mute toggle updates state and persists across connections", async () => {
    const browser = await connectWs(`${baseWs}/ws?role=browser`);
    const firstState = await browser.nextMessage<StateBroadcast>((m) => m.type === "state");
    expect(firstState.soundEnabled).toBe(true);

    browser.ws.send(JSON.stringify({ type: "set_sound", soundEnabled: false }));
    const mutedState = await browser.nextMessage<StateBroadcast>(
      (m) => m.type === "state" && m.soundEnabled === false,
    );
    expect(mutedState.soundEnabled).toBe(false);
    await browser.close();

    const browser2 = await connectWs(`${baseWs}/ws?role=browser`);
    const persistedState = await browser2.nextMessage<StateBroadcast>((m) => m.type === "state");
    expect(persistedState.soundEnabled).toBe(false);
    await browser2.close();
  });

  test("PATCH /api/screens/:id updates title, workspace, tags, status, and searchable/exportable notes", async () => {
    const createRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "ask",
        silent: true,
        workspace: "general",
        tag: "Initial-Tag",
        spec: {
          title: "Original Dispatch Spec",
          blocks: [],
        },
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string; workspace: string };
    expect(created.workspace).toBe("general");

    // 404 on unknown screen
    const missingRes = await fetch(`${baseHttp}/api/screens/s_does_not_exist`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(missingRes.status).toBe(404);

    // Rename, move general -> taxi, add/remove tags, mark superseded, add persistent notes
    const patchRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Taxi Dispatch v2",
        workspace: "Taxi",
        addTags: ["Pricing", "urgent", "initial-tag"],
        removeTags: ["initial-tag"],
        status: "superseded",
        supersededBy: "s_replacement_1",
        notes: "Replaced by dynamic surge model after Q4 review.",
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as { ok: boolean; screen: ScreenRecord };
    expect(patchBody.ok).toBe(true);
    expect(patchBody.screen.title).toBe("Taxi Dispatch v2");
    expect(patchBody.screen.workspace).toBe("taxi");
    expect(patchBody.screen.tags).toEqual(["pricing", "urgent"]);
    expect(patchBody.screen.status).toBe("superseded");
    expect(patchBody.screen.supersededBy).toBe("s_replacement_1");
    expect(patchBody.screen.notes).toBe("Replaced by dynamic surge model after Q4 review.");
    expect(patchBody.screen.updatedAt).toBeGreaterThanOrEqual(patchBody.screen.createdAt);

    // Filter by tag & status via GET /api/screens
    const byTagRes = await fetch(`${baseHttp}/api/screens?tag=pricing&status=superseded&workspace=taxi`);
    expect(byTagRes.status).toBe(200);
    const byTagData = (await byTagRes.json()) as { ok: boolean; screens: ScreenRecord[] };
    expect(byTagData.screens.some((s) => s.id === created.id)).toBe(true);

    // Notes searchable via GET /api/decisions?q=...
    const decRes = await fetch(
      `${baseHttp}/api/decisions?workspace=taxi&q=${encodeURIComponent("dynamic surge model")}`,
    );
    expect(decRes.status).toBe(200);
    const decData = (await decRes.json()) as { ok: boolean; decisions: DecisionEntry[] };
    expect(decData.decisions.length).toBe(1);
    expect(decData.decisions[0]).toMatchObject({
      screenId: created.id,
      workspace: "taxi",
      screenTitle: "Taxi Dispatch v2",
      kind: "screen_note",
      value: "Replaced by dynamic surge model after Q4 review.",
    });

    // Present in GET /api/export with [SUPERSEDED] badge and Notes section
    const exportRes = await fetch(`${baseHttp}/api/export?workspace=taxi`);
    expect(exportRes.status).toBe(200);
    const exportData = (await exportRes.json()) as { ok: boolean; markdown: string };
    expect(exportData.markdown).toContain("## Taxi Dispatch v2 [SUPERSEDED]");
    expect(exportData.markdown).toContain("### Notes");
    expect(exportData.markdown).toContain("Replaced by dynamic surge model after Q4 review.");

    // Switch to dismissed and clear notes -> removes screen_note from decisions, shows [DISMISSED] in export
    const patch2Res = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "dismissed",
        supersededBy: null,
        notes: "",
      }),
    });
    expect(patch2Res.status).toBe(200);
    const patch2Body = (await patch2Res.json()) as { ok: boolean; screen: ScreenRecord };
    expect(patch2Body.screen.status).toBe("dismissed");
    expect(patch2Body.screen.supersededBy).toBeUndefined();
    expect(patch2Body.screen.notes).toBe("");

    const decAfterClear = (await (
      await fetch(`${baseHttp}/api/decisions?workspace=taxi&q=${encodeURIComponent("dynamic surge model")}`)
    ).json()) as { decisions: DecisionEntry[] };
    expect(decAfterClear.decisions.length).toBe(0);

    const export2 = (await (await fetch(`${baseHttp}/api/export?workspace=taxi`)).json()) as { markdown: string };
    expect(export2.markdown).toContain("## Taxi Dispatch v2 [DISMISSED]");
  });

  test("POST /api/screens/bulk moves multiple screens, adds tag, and marks dismissed", async () => {
    const createScreen = async (title: string) => {
      const res = await fetch(`${baseHttp}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "ask",
          silent: true,
          workspace: "general",
          spec: { title, blocks: [] },
        }),
      });
      return (await res.json()) as { id: string };
    };

    const a = await createScreen("Bulk Candidate A");
    const b = await createScreen("Bulk Candidate B");

    const bulkRes = await fetch(`${baseHttp}/api/screens/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ids: [a.id, b.id, "s_nonexistent"],
        patch: {
          workspace: "taxi",
          addTags: ["triage-batch"],
          status: "dismissed",
        },
      }),
    });
    expect(bulkRes.status).toBe(200);
    const bulkData = (await bulkRes.json()) as { ok: boolean; updated: number; screens: ScreenRecord[] };
    expect(bulkData.ok).toBe(true);
    expect(bulkData.updated).toBe(2);
    expect(bulkData.screens.map((s) => s.id).sort()).toEqual([a.id, b.id].sort());
    for (const screen of bulkData.screens) {
      expect(screen.workspace).toBe("taxi");
      expect(screen.tags).toContain("triage-batch");
      expect(screen.status).toBe("dismissed");
    }

    const taxiFiltered = (await (
      await fetch(`${baseHttp}/api/screens?workspace=taxi&tag=triage-batch&status=dismissed`)
    ).json()) as { screens: ScreenRecord[] };
    expect(taxiFiltered.screens.map((s) => s.id).sort()).toEqual([a.id, b.id].sort());
  });

  test("WebSocket update_screen and bulk_update broadcast live to browsers", async () => {
    const browser1 = await connectWs(`${baseWs}/ws?role=browser&workspace=*`);
    const browser2 = await connectWs(`${baseWs}/ws?role=browser&workspace=*`);
    await Promise.all([
      browser1.nextMessage<StateBroadcast>((m) => m.type === "state"),
      browser2.nextMessage<StateBroadcast>((m) => m.type === "state"),
    ]);

    const mk = async (title: string) => {
      const res = await fetch(`${baseHttp}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "show",
          silent: true,
          workspace: "general",
          spec: { title, blocks: [] },
        }),
      });
      return (await res.json()) as { id: string };
    };

    const s1 = await mk("WS Screen One");
    const s2 = await mk("WS Screen Two");
    await Promise.all([
      browser1.nextMessage<StateBroadcast>((m) => m.type === "state" && m.screens.some((s) => s.id === s2.id)),
      browser2.nextMessage<StateBroadcast>((m) => m.type === "state" && m.screens.some((s) => s.id === s2.id)),
    ]);

    // Send update_screen from browser1 and observe broadcast on browser2
    browser1.ws.send(
      JSON.stringify({
        type: "update_screen",
        screenId: s1.id,
        patch: {
          title: "WS Renamed One",
          addTags: ["live-ws"],
          notes: "Updated via WebSocket",
        },
      }),
    );

    const stateAfterSingle = await browser2.nextMessage<StateBroadcast>(
      (m) =>
        m.type === "state" &&
        m.screens.some((s) => s.id === s1.id && s.title === "WS Renamed One"),
    );
    const updated1 = stateAfterSingle.screens.find((s) => s.id === s1.id);
    expect(updated1?.tags).toContain("live-ws");
    expect(updated1?.notes).toBe("Updated via WebSocket");

    // Send bulk_update from browser1 and observe broadcast on browser2 (including archived flag)
    browser1.ws.send(
      JSON.stringify({
        type: "bulk_update",
        ids: [s1.id, s2.id],
        patch: {
          workspace: "taxi",
          archived: true,
        },
      }),
    );

    const stateAfterBulk = await browser2.nextMessage<StateBroadcast>(
      (m) =>
        m.type === "state" &&
        m.screens.some((s) => s.id === s1.id && s.workspace === "taxi" && Boolean(s.archivedAt)) &&
        m.screens.some((s) => s.id === s2.id && s.workspace === "taxi" && Boolean(s.archivedAt)),
    );
    expect(stateAfterBulk.screens.find((s) => s.id === s1.id)?.archivedAt).toBeGreaterThan(0);
    expect(stateAfterBulk.screens.find((s) => s.id === s2.id)?.archivedAt).toBeGreaterThan(0);

    await browser1.close();
    await browser2.close();
  });

  test("provenance persistence and starredItems updates via PATCH", async () => {
    const createRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "show",
        silent: true,
        workspace: "prov-ws",
        provenance: {
          cwd: "/tmp/code/my-app",
          cmuxSurfaceId: "surface-42",
          model: "claude-opus-4-6",
        },
        spec: {
          title: "Provenance Audit",
          effort: "high",
          harness: "claude-code",
          blocks: [
            { kind: "card", id: "item-1", title: "First Item" },
            { kind: "card", id: "item-2", title: "Second Item" },
          ],
        },
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };

    const getRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`);
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as { ok: boolean; screen: ScreenRecord };
    expect(getData.screen.provenance).toEqual({
      cwd: "/tmp/code/my-app",
      cmuxSurfaceId: "surface-42",
      model: "claude-opus-4-6",
      effort: "high",
      harness: "claude-code",
    });
    expect(getData.screen.starredItems).toEqual([]);

    const patchRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        starredItems: ["item-1", "item-2", "item-1", "  "],
        notes: "Keep an eye on these two.",
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchData = (await patchRes.json()) as { ok: boolean; screen: ScreenRecord };
    expect(patchData.screen.starredItems).toEqual(["item-1", "item-2"]);

    const exportRes = await fetch(`${baseHttp}/api/export?workspace=prov-ws`);
    expect(exportRes.status).toBe(200);
    const exportData = (await exportRes.json()) as { ok: boolean; markdown: string };
    expect(exportData.markdown).toContain("`claude-opus-4-6`");
    expect(exportData.markdown).toContain("effort: `high`");
    expect(exportData.markdown).toContain("harness: `claude-code`");
  });

  test("live hasWaiter tracking reflects CLI waiter connect and disconnect", async () => {
    const browser = await connectWs(`${baseWs}/ws?role=browser&workspace=*`);
    await browser.nextMessage<StateBroadcast>((m) => m.type === "state");

    const createRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "ask",
        silent: true,
        workspace: "waiter-ws",
        spec: { title: "Waiter Tracking Test", blocks: [] },
      }),
    });
    const created = (await createRes.json()) as { id: string };

    // Before CLI waiter connects: hasWaiter is false
    const beforeRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`);
    const beforeData = (await beforeRes.json()) as { screen: ScreenRecord };
    expect(beforeData.screen.hasWaiter).toBe(false);

    // Connect CLI waiter -> browser receives broadcast with hasWaiter: true
    const cliWaiter = await connectWs(`${baseWs}/ws?role=cli&screenId=${encodeURIComponent(created.id)}`);
    const connectedState = await browser.nextMessage<StateBroadcast>(
      (m) => m.type === "state" && m.screens.some((s) => s.id === created.id && s.hasWaiter === true),
    );
    expect(connectedState.screens.find((s) => s.id === created.id)?.hasWaiter).toBe(true);

    const duringRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`);
    const duringData = (await duringRes.json()) as { screen: ScreenRecord };
    expect(duringData.screen.hasWaiter).toBe(true);

    // Disconnect CLI waiter -> browser receives broadcast with hasWaiter: false
    await cliWaiter.close();
    const disconnectedState = await browser.nextMessage<StateBroadcast>(
      (m) => m.type === "state" && m.screens.some((s) => s.id === created.id && s.hasWaiter === false),
    );
    expect(disconnectedState.screens.find((s) => s.id === created.id)?.hasWaiter).toBe(false);

    const afterRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`);
    const afterData = (await afterRes.json()) as { screen: ScreenRecord };
    expect(afterData.screen.hasWaiter).toBe(false);

    await browser.close();
  });

  test("GET /api/artifacts/read reads local markdown files and rejects missing paths", async () => {
    const tmpFile = join(tmpdir(), `maistro-http-artifact-${Date.now()}.md`);
    writeFileSync(tmpFile, "# Handoff Brief\n\nReady for Nathan.\n", "utf8");
    try {
      const readRes = await fetch(`${baseHttp}/api/artifacts/read?path=${encodeURIComponent(tmpFile)}`);
      expect(readRes.status).toBe(200);
      const readBody = (await readRes.json()) as { ok: boolean; content: string; binary: boolean };
      expect(readBody.ok).toBe(true);
      expect(readBody.binary).toBe(false);
      expect(readBody.content).toContain("Ready for Nathan.");

      const missingRes = await fetch(`${baseHttp}/api/artifacts/read?path=${encodeURIComponent(tmpFile + ".missing")}`);
      expect(missingRes.status).toBe(404);
    } finally {
      try {
        rmSync(tmpFile, { force: true });
      } catch {}
    }
  });

  test("POST /api/screens/prune-stale prunes disconnected pending screens but spares active waiters", async () => {
    const mkAsk = async (title: string) => {
      const res = await fetch(`${baseHttp}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "ask",
          silent: true,
          workspace: "prune-ws",
          spec: { title, blocks: [] },
        }),
      });
      return (await res.json()) as { id: string };
    };

    const disconnected = await mkAsk("Orphaned Ask");
    const active = await mkAsk("Live Ask");

    const cliWaiter = await connectWs(`${baseWs}/ws?role=cli&screenId=${encodeURIComponent(active.id)}`);
    // Ensure waiter is registered on daemon
    let registered = false;
    for (let i = 0; i < 20; i++) {
      const check = (await (await fetch(`${baseHttp}/api/screens/${encodeURIComponent(active.id)}`)).json()) as {
        screen: ScreenRecord;
      };
      if (check.screen.hasWaiter) {
        registered = true;
        break;
      }
      await Bun.sleep(20);
    }
    expect(registered).toBe(true);

    const pruneRes = await fetch(`${baseHttp}/api/screens/prune-stale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ minAgeMs: 0, workspace: "prune-ws" }),
    });
    expect(pruneRes.status).toBe(200);
    const pruneData = (await pruneRes.json()) as { ok: boolean; pruned: number; ids: string[] };
    expect(pruneData.ok).toBe(true);
    expect(pruneData.ids).toEqual([disconnected.id]);
    expect(pruneData.pruned).toBe(1);

    const disScreen = (await (await fetch(`${baseHttp}/api/screens/${encodeURIComponent(disconnected.id)}`)).json()) as {
      screen: ScreenRecord;
    };
    const actScreen = (await (await fetch(`${baseHttp}/api/screens/${encodeURIComponent(active.id)}`)).json()) as {
      screen: ScreenRecord;
    };
    expect(disScreen.screen.status).toBe("dismissed");
    expect(actScreen.screen.status).toBe("pending");

    await cliWaiter.close();
  });

  test("POST /api/screens/:id/execute wakes an active CLI waiter with selected items and comments", async () => {
    const createRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "ask",
        silent: true,
        workspace: "exec-ws",
        spec: {
          title: "Findings Triage",
          blocks: [
            { kind: "card", id: "fix-auth", title: "Fix auth guard" },
            { kind: "card", id: "fix-cache", title: "Fix cache key" },
          ],
        },
      }),
    });
    const created = (await createRes.json()) as { id: string };

    const cliWaiter = await connectWs(`${baseWs}/ws?role=cli&screenId=${encodeURIComponent(created.id)}`);
    for (let i = 0; i < 20; i++) {
      const check = (await (await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}`)).json()) as {
        screen: ScreenRecord;
      };
      if (check.screen.hasWaiter) break;
      await Bun.sleep(20);
    }

    const execRes = await fetch(`${baseHttp}/api/screens/${encodeURIComponent(created.id)}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "execute_selected",
        selectedItems: ["fix-auth"],
        starredItems: ["fix-auth"],
        comments: { "fix-auth": "Add unit test too" },
        note: "Prioritize auth fix first",
      }),
    });
    expect(execRes.status).toBe(200);
    const execData = (await execRes.json()) as { ok: boolean; dispatched: string; screen: ScreenRecord };
    expect(execData.ok).toBe(true);
    expect(execData.dispatched).toBe("waiter");
    expect(execData.screen.status).toBe("answered");
    expect(execData.screen.starredItems).toEqual(["fix-auth"]);

    const answeredMsg = await cliWaiter.nextMessage<AnsweredMessage>(
      (m) => m.type === "answered" && m.screenId === created.id,
    );
    expect(answeredMsg.response).toMatchObject({
      action: "execute_selected",
      selectedItems: ["fix-auth"],
      starredItems: ["fix-auth"],
      comments: { "fix-auth": "Add unit test too" },
      note: "Prioritize auth fix first",
    });

    await cliWaiter.close();
  });

  test("POST /api/screens returns 400 on malformed JSON without crashing", async () => {
    const badRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    expect(badRes.status).toBe(400);

    const statusRes = await fetch(`${baseHttp}/api/status`);
    expect(statusRes.status).toBe(200);
  });

  test("stage transitions auto-promote items and screens through running -> review -> done", async () => {
    const createRes = await fetch(`${baseHttp}/api/screens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "show",
        workspace: "stages-test",
        spec: {
          title: "Stage Pipeline Test",
          blocks: [
            { kind: "choice", id: "item_1", title: "Step 1", options: [{ value: "a", label: "A" }] },
            { kind: "choice", id: "item_2", title: "Step 2", options: [{ value: "b", label: "B" }] },
          ],
        },
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };
    const screenId = created.id;

    // Dispatch execute (no waiter, no cmux target) -> queued + prompt includes completion commands
    const execRes = await fetch(`${baseHttp}/api/screens/${screenId}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "execute_selected",
        selectedItems: ["item_1"],
        dispatchCmux: false,
      }),
    });
    expect(execRes.status).toBe(200);
    const execData = (await execRes.json()) as { ok: boolean; prompt: string };
    expect(execData.ok).toBe(true);
    expect(execData.prompt).toContain(`maistro review ${screenId} item_1`);
    expect(execData.prompt).toContain(`maistro done ${screenId} item_1`);

    // Mark item_1 as review and item_2 as done -> screen auto-promotes to "review"
    const revRes = await fetch(`${baseHttp}/api/screens/${screenId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemStates: {
          item_1: { state: "review", updatedAt: Date.now(), summary: "Implemented & tested" },
          item_2: { state: "done", updatedAt: Date.now(), summary: "Verified" },
        },
      }),
    });
    expect(revRes.status).toBe(200);
    const revData = (await revRes.json()) as { screen: ScreenRecord };
    expect(revData.screen.status).toBe("review");
    expect(revData.screen.itemStates?.item_1?.state).toBe("review");

    // Approve item_1 as done -> screen auto-promotes to "done"
    const doneRes = await fetch(`${baseHttp}/api/screens/${screenId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemStates: {
          item_1: { state: "done", updatedAt: Date.now(), summary: "Approved by reviewer" },
        },
      }),
    });
    expect(doneRes.status).toBe(200);
    const doneData = (await doneRes.json()) as { screen: ScreenRecord };
    expect(doneData.screen.status).toBe("done");

    // Reopen item_1 to running -> screen drops out of "done" back to "shown"
    const reopenRes = await fetch(`${baseHttp}/api/screens/${screenId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemStates: {
          item_1: { state: "running", updatedAt: Date.now() },
        },
      }),
    });
    expect(reopenRes.status).toBe(200);
    const reopenData = (await reopenRes.json()) as { screen: ScreenRecord };
    expect(reopenData.screen.status).toBe("shown");
  });

  test("POST /api/stop cleanly shuts down the test daemon", async () => {
    const res = await fetch(`${baseHttp}/api/stop`, { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; stopping: boolean };
    expect(body).toEqual({ ok: true, stopping: true });

    const exitCode = await daemonProc!.exited;
    stoppedCleanly = true;
    expect(exitCode).toBe(0);
  });
});

test("standalone Q&A requires matching consent before writing or sending", async () => {
  const home = mkdtempSync(join(tmpdir(), "maistro-qa-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}/api/screens`;
  const config = join(home, ".config", "maistro");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(home, "claude"), `#!/bin/sh
/usr/bin/head -c 1048576 /dev/zero >&2
printf mock-
/bin/sleep 0.4
echo answer
`, { mode: 0o700 });
  const proc = await spawnTestDaemon(port, { HOME: home, PATH: home });
  try {
    const created = await fetch(base, {
      method: "POST",
      body: JSON.stringify({ mode: "show", silent: true, spec: {
        title: "Private", blocks: [{ kind: "card", id: "item", title: "Question" }],
      } }),
    });
    const { id } = await created.json() as { id: string };
    const ask = (mode = "auto", confirmedProvider?: string) => fetch(`${base}/${id}/ask-item`, {
      method: "POST",
      body: JSON.stringify({ itemId: "item", question: "Hello", mode, confirmedProvider }),
    });
    const thread = async () => {
      const { screen } = await (await fetch(`${base}/${id}`)).json() as { screen: ScreenRecord };
      return screen.itemThreads?.item ?? [];
    };
    expect(await (await ask()).json()).toMatchObject({ ok: false, confirmProvider: "claude" });
    expect((await ask("standalone", "codex")).status).toBe(409);
    writeFileSync(join(config, "config.json"), '{"standaloneQA":false}');
    expect((await ask("standalone", "claude")).status).toBe(409);
    expect(await thread()).toHaveLength(0);
    writeFileSync(join(config, "config.json"), '{}');
    const url = `ws://127.0.0.1:${port}/ws?role=browser`;
    const client = await connectWs(url);
    expect((await ask("standalone", "claude")).status).toBe(200);
    const update = await client.nextMessage<ReplyUpdate>(m => m.type === "reply");
    expect(update).toMatchObject({ screenId: id, itemId: "item", message: { text: "mock-", streaming: true } });
    expect(update).not.toHaveProperty("screens");
    await client.close();
    const reconnect = await connectWs(url);
    const state = await reconnect.nextMessage<StateBroadcast>(m => m.type === "state");
    expect(state.screens[0]?.itemThreads?.item?.at(-1)?.text).toBe("mock-");
    await reconnect.close();
    for (let i = 0; i < 40 && !(await thread()).some(m => m.text === "mock-answer"); i++) {
      await Bun.sleep(25);
    }
    expect((await thread()).map(m => m.text)).toEqual(["Hello", "mock-answer"]);
  } finally {
    proc.kill();
    await proc.exited;
    rmSync(home, { recursive: true, force: true });
  }
});

describe("maistro SQLite persistence and decision ledger", () => {
  test("applies durable WAL settings to every file-backed writer, including reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "maistro-durability-"));
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const store = new PaletteStore({ path: join(dir, "ledger.db"), persisted: true, isCanonicalDefault: false });
        try {
          expect(store.sqliteDiagnostics()).toMatchObject({
            version: expect.stringMatching(/^3\./),
            sourceId: expect.stringMatching(/.+/),
            journalMode: "wal",
            synchronous: 2,
            ...(process.platform === "darwin" ? { fullfsync: 1 } : {}),
          });
        } finally {
          store.close();
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists screens and normalized decisions across daemon restarts", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "maistro-test-"));
    const stateFile = join(tempDir, "state.json");
    const port1 = await getFreePort();
    const base1 = `http://127.0.0.1:${port1}`;

    let proc1: Subprocess | undefined;
    let proc2: Subprocess | undefined;
    try {
      proc1 = await spawnTestDaemon(port1, { MAISTRO_STATE_FILE: stateFile });

      const createRes = await fetch(`${base1}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "ask",
          silent: true,
          workspace: "ledger-repo",
          branch: "main",
          spec: {
            title: "Database Migration Plan",
            blocks: [
              {
                kind: "choice",
                id: "engine",
                title: "Ledger Engine",
                options: [
                  { value: "bun-sqlite", label: "bun:sqlite", recommended: true },
                  { value: "json", label: "Flat JSON" },
                ],
              },
              {
                kind: "diff",
                id: "schema-diff",
                title: "Schema Diff",
                diff: "+ CREATE TABLE decisions (...)",
              },
            ],
          },
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as { id: string; workspace: string };

      const browser1 = await connectWs(`ws://127.0.0.1:${port1}/ws?role=browser&workspace=ledger-repo`);
      await browser1.nextMessage<StateBroadcast>((m) => m.type === "state");
      browser1.ws.send(
        JSON.stringify({
          type: "answer",
          screenId: created.id,
          response: {
            decisions: { engine: "bun-sqlite" },
            checklists: { rollout: ["wal-mode", "indexes"] },
            comments: {
              engine: "Zero external deps",
              "schema-diff:L12": "Add composite index on workspace and created_at",
            },
            note: "Ship in v2.0.0",
          },
        }),
      );
      await browser1.nextMessage<StateBroadcast>(
        (m) => m.type === "state" && m.screens.some((s) => s.id === created.id && s.status === "answered"),
      );
      await browser1.close();

      await fetch(`${base1}/api/stop`, { method: "POST" });
      await proc1.exited;
      proc1 = undefined;

      // Restart daemon on a fresh port pointing to the same state file
      const port2 = await getFreePort();
      const base2 = `http://127.0.0.1:${port2}`;
      proc2 = await spawnTestDaemon(port2, { MAISTRO_STATE_FILE: stateFile });

      const status = (await (await fetch(`${base2}/api/status`)).json()) as {
        screenCount: number;
        persisted: boolean;
        workspaceCount: number;
      };
      expect(status.persisted).toBe(true);
      expect(status).toMatchObject({ sqlite: { journalMode: "wal", synchronous: 2 } });
      expect(status.screenCount).toBe(1);
      expect(status.workspaceCount).toBe(1);

      const wsRes = (await (await fetch(`${base2}/api/workspaces`)).json()) as {
        ok: boolean;
        workspaces: WorkspaceSummary[];
      };
      expect(wsRes.workspaces[0]?.slug).toBe("ledger-repo");

      // Search normalized decisions across restart
      const searchAll = (await (await fetch(`${base2}/api/decisions?workspace=ledger-repo`)).json()) as {
        ok: boolean;
        decisions: DecisionEntry[];
      };
      expect(searchAll.ok).toBe(true);
      expect(searchAll.decisions.length).toBe(5);
      expect(searchAll.decisions.some((d) => d.kind === "choice" && d.value === "bun-sqlite")).toBe(true);
      expect(searchAll.decisions.some((d) => d.kind === "checklist" && d.value === "wal-mode, indexes")).toBe(true);
      expect(searchAll.decisions.some((d) => d.kind === "comment" && d.value === "Zero external deps")).toBe(true);
      expect(
        searchAll.decisions.some(
          (d) => d.kind === "line_comment" && d.blockId === "schema-diff:L12" && d.value.includes("composite index"),
        ),
      ).toBe(true);
      expect(searchAll.decisions.some((d) => d.kind === "note" && d.value === "Ship in v2.0.0")).toBe(true);

      const queryFiltered = (await (
        await fetch(`${base2}/api/decisions?q=${encodeURIComponent("composite index")}`)
      ).json()) as { decisions: DecisionEntry[] };
      expect(queryFiltered.decisions.length).toBe(1);
      expect(queryFiltered.decisions[0]?.kind).toBe("line_comment");

      const browser2 = await connectWs(`ws://127.0.0.1:${port2}/ws?role=browser`);
      const state = await browser2.nextMessage<StateBroadcast>((m) => m.type === "state");
      expect(state.screens[0]?.spec.title).toBe("Database Migration Plan");
      await browser2.close();

      await fetch(`${base2}/api/stop`, { method: "POST" });
      await proc2.exited;
      proc2 = undefined;
    } finally {
      try {
        proc1?.kill();
      } catch {}
      try {
        proc2?.kill();
      } catch {}
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("additive migration upgrades v2.0.0 palette.db schema and backfills updated_at", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "maistro-migrate-"));
    const dbPath = join(tempDir, "palette.db");
    try {
      // Create an older v2.0.0 schema without tags_json, notes, superseded_by, updated_at
      const legacyDb = new Database(dbPath, { create: true });
      legacyDb.run(`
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
          mode TEXT NOT NULL,
          status TEXT NOT NULL,
          title TEXT NOT NULL,
          spec_json TEXT NOT NULL,
          response_json TEXT,
          created_at INTEGER NOT NULL,
          answered_at INTEGER,
          delivered_at INTEGER,
          archived_at INTEGER
        );
      `);
      legacyDb.run(
        `INSERT INTO workspaces (slug, repo_path, last_active_at, archived_at) VALUES ('general', NULL, 1700000000000, NULL)`,
      );
      legacyDb.run(
        `INSERT INTO screens (id, workspace, repo_path, branch, tag, mode, status, title, spec_json, response_json, created_at, answered_at, delivered_at, archived_at)
         VALUES ('s_legacy_1', 'general', NULL, NULL, 'legacy', 'show', 'shown', 'Legacy Screen', '{"title":"Legacy Screen"}', NULL, 1700000000000, NULL, NULL, NULL)`,
      );
      legacyDb.close();

      // Open with PaletteStore -> should run additive migration cleanly
      const store = new PaletteStore({ path: dbPath, persisted: true, isCanonicalDefault: false });
      try {
        const rec = store.getScreen("s_legacy_1");
        expect(rec).not.toBeNull();
        expect(rec?.title).toBe("Legacy Screen");
        expect(rec?.tags).toEqual([]);
        expect(rec?.starredItems).toEqual([]);
        expect(rec?.notes).toBe("");
        expect(rec?.updatedAt).toBe(1700000000000);

        const updated = store.updateScreen("s_legacy_1", {
          addTags: ["migrated"],
          starredItems: ["block-a", "block-a"],
          notes: "Still works after migration",
        });
        expect(updated?.tags).toEqual(["migrated"]);
        expect(updated?.starredItems).toEqual(["block-a"]);
        expect(updated?.notes).toBe("Still works after migration");
        expect(updated!.updatedAt).toBeGreaterThan(1700000000000);
      } finally {
        store.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("marking a screen done closes lingering running/queued/review itemStates", () => {
    const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
    try {
      const created = store.createScreen({
        workspace: "test",
        mode: "ask",
        spec: {
          title: "Done Transition Test",
          blocks: [
            { kind: "card", id: "b-run", title: "Running" },
            { kind: "card", id: "b-queue", title: "Queued" },
            { kind: "card", id: "b-rev", title: "Review" },
            { kind: "card", id: "b-def", title: "Deferred" },
            { kind: "card", id: "b-fail", title: "Failed" },
          ],
        },
      });
      const t0 = Date.now() - 1000;
      store.updateScreen(created.id, {
        itemStates: {
          "b-run": { state: "running", updatedAt: t0 },
          "b-queue": { state: "queued", updatedAt: t0 },
          "b-rev": { state: "review", updatedAt: t0 },
          "b-def": { state: "deferred", updatedAt: t0 },
          "b-fail": { state: "failed", updatedAt: t0 },
        },
      });

      const done = store.updateScreen(created.id, { status: "done" });
      expect(done?.status).toBe("done");
      expect(done?.itemStates?.["b-run"]?.state).toBe("done");
      expect(done?.itemStates?.["b-queue"]?.state).toBe("done");
      expect(done?.itemStates?.["b-rev"]?.state).toBe("done");
      expect(done?.itemStates?.["b-def"]?.state).toBe("deferred");
      expect(done?.itemStates?.["b-fail"]?.state).toBe("failed");
    } finally {
      store.close();
    }
  });

  test("task block kind, actionableOverrides, and itemAttachments persist cleanly", () => {
    const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
    try {
      const created = store.createScreen({
        workspace: "test",
        mode: "ask",
        spec: {
          title: "Tasks vs Context",
          blocks: [
            { kind: "task", id: "t-fix", title: "Fix Comfy 500", priority: "p1" },
            { kind: "card", id: "c-info", title: "Background Info" },
          ],
        },
      });

      const promoted = store.updateScreen(created.id, {
        actionableOverrides: { "c-info": true },
        itemAttachments: {
          "t-fix": [
            {
              id: "att_1",
              filename: "att_1.png",
              path: "/tmp/att_1.png",
              url: "/api/attachments/att_1.png",
              mimeType: "image/png",
              createdAt: Date.now(),
            },
          ],
        },
      });
      expect(promoted?.actionableOverrides).toEqual({ "c-info": true });
      expect(promoted?.itemAttachments?.["t-fix"]?.[0]?.filename).toBe("att_1.png");

      // Both t-fix and promoted c-info must be done before screen auto-promotes to done
      const partial = store.updateScreen(created.id, {
        itemStates: { "t-fix": { state: "done", updatedAt: Date.now() } },
      });
      expect(partial?.status).not.toBe("done");

      const allDone = store.updateScreen(created.id, {
        itemStates: { "c-info": { state: "done", updatedAt: Date.now() } },
      });
      expect(allDone?.status).toBe("done");
    } finally {
      store.close();
    }
  });

  test("notifications persist, dismiss individually, and clear all", () => {
    const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
    try {
      const n1 = store.addNotification({
        kind: "created",
        screenId: "s_1",
        workspace: "maistro",
        title: "First Screen",
        message: "New decision screen waiting",
        author: "antigravity",
        createdAt: 1000,
      });
      const n2 = store.addNotification({
        kind: "review",
        screenId: "s_2",
        workspace: "servers",
        title: "Second Screen",
        message: "Ready for your review",
        author: "codex",
        createdAt: 2000,
      });

      const list = store.listNotifications();
      expect(list.map((n) => n.id)).toEqual([n2.id, n1.id]);

      expect(store.dismissNotification(n2.id)).toBe(true);
      expect(store.listNotifications().map((n) => n.id)).toEqual([n1.id]);

      expect(store.clearNotifications()).toBe(1);
      expect(store.listNotifications()).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("screen-level priority, waiting/filed statuses, and linked artifacts CRUD", async () => {
    const tmpFile = join(tmpdir(), `maistro-artifact-test-${Date.now()}.md`);
    writeFileSync(tmpFile, "# Handoff Brief\n\nReady for Nathan.\n", "utf8");
    const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
    try {
      const created = store.createScreen({
        mode: "show",
        workspace: "enrollment-desk",
        priority: "p1",
        artifacts: [{ path: tmpFile, title: "Nathan Handoff" }],
        spec: {
          title: "Lightfield Cutover",
          blocks: [{ kind: "task", id: "t-1", title: "Draft brief" }],
        },
      });
      expect(created.priority).toBe("p1");
      expect(created.artifacts?.length).toBe(1);
      expect(created.artifacts?.[0]?.path).toBe(tmpFile);
      expect(created.artifacts?.[0]?.title).toBe("Nathan Handoff");
      expect(created.artifacts?.[0]?.kind).toBe("markdown");

      // Transition to waiting and add a second artifact + dedup first
      const waiting = store.updateScreen(created.id, {
        status: "waiting",
        priority: "p0",
        addArtifacts: [
          tmpFile,
          { path: "https://example.com/spec", title: "External Spec", blockId: "t-1" },
        ],
      });
      expect(waiting?.status).toBe("waiting");
      expect(waiting?.priority).toBe("p0");
      expect(waiting?.artifacts?.length).toBe(2);
      expect(waiting?.artifacts?.[1]?.kind).toBe("url");
      expect(waiting?.artifacts?.[1]?.blockId).toBe("t-1");

      // Transition to filed, clear priority, and remove first artifact by id
      const firstId = waiting!.artifacts![0]!.id;
      const filed = store.updateScreen(created.id, {
        status: "filed",
        priority: null,
        removeArtifactIds: [firstId],
      });
      expect(filed?.status).toBe("filed");
      expect(filed?.priority).toBeUndefined();
      expect(filed?.artifacts?.length).toBe(1);
      expect(filed?.artifacts?.[0]?.path).toBe("https://example.com/spec");
    } finally {
      store.close();
      try {
        rmSync(tmpFile, { force: true });
      } catch {}
    }
  });

  test("POST /api/screens/:id/execute dispatches codex via cmux paste --submit and claude via cmux agent message", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "maistro-cmux-dispatch-"));
    const logPath = join(tmpDir, "cmux-calls.jsonl");
    const fakeCmuxPath = join(tmpDir, "cmux");
    const fakeCmuxScript = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "tree" || args[0] === "sessions") {
  console.log("{}");
  process.exit(0);
}
const stdin = args.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, stdin }) + "\\n");
process.exit(0);
`;
    writeFileSync(fakeCmuxPath, fakeCmuxScript, "utf8");
    chmodSync(fakeCmuxPath, 0o755);

    const testPort = await getFreePort();
    const proc = await spawnTestDaemon(testPort, {
      MAISTRO_STATE_DIR: tmpDir,
      PATH: `${tmpDir}:${process.env.PATH ?? ""}`,
    });

    try {
      const url = `http://127.0.0.1:${testPort}`;

      const codexCreate = await fetch(`${url}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: "dispatch-test",
          mode: "show",
          provenance: {
            harness: "codex",
            cmuxWorkspaceId: "WS-CODEX",
            cmuxSurfaceId: "SURF-CODEX",
          },
          spec: {
            title: "Codex dispatch test",
            blocks: [{ kind: "task", id: "t1", title: "Fix auth" }],
          },
        }),
      });
      const codexScreen = (await codexCreate.json()) as { id: string };

      const codexExec = await fetch(`${url}/api/screens/${codexScreen.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["t1"] }),
      });
      expect(codexExec.status).toBe(200);
      const codexExecBody = (await codexExec.json()) as { ok: boolean; jobId?: string; dispatched: string };
      expect(codexExecBody.ok).toBe(true);
      expect(codexExecBody.dispatched).toBe("cmux");
      expect(typeof codexExecBody.jobId).toBe("string");

      const claudeCreate = await fetch(`${url}/api/screens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: "dispatch-test",
          mode: "show",
          provenance: {
            harness: "claude",
            cmuxWorkspaceId: "WS-CLAUDE",
            cmuxSurfaceId: "SURF-CLAUDE",
          },
          spec: {
            title: "Claude dispatch test",
            blocks: [{ kind: "task", id: "t2", title: "Review UI" }],
          },
        }),
      });
      const claudeScreen = (await claudeCreate.json()) as { id: string };

      const claudeExec = await fetch(`${url}/api/screens/${claudeScreen.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "execute_selected", selectedItems: ["t2"] }),
      });
      expect(claudeExec.status).toBe(200);
      const claudeExecBody = (await claudeExec.json()) as { ok: boolean; jobId?: string; dispatched: string };
      expect(claudeExecBody.ok).toBe(true);
      expect(claudeExecBody.dispatched).toBe("cmux");

      const calls = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { args: string[]; stdin: string });

      expect(calls.length).toBe(2);
      expect(calls[0]!.args).toEqual([
        "paste",
        "--workspace",
        "WS-CODEX",
        "--surface",
        "SURF-CODEX",
        "--submit",
        "-",
      ]);
      // PTY paste sends a single-line atomic `maistro claim <jobId>` wake command (no multi-line markdown!)
      expect(calls[0]!.stdin).not.toContain("\n");
      expect(calls[0]!.stdin).toContain(`maistro claim ${codexExecBody.jobId}`);

      // Claiming the job returns the full multi-line execution instructions cleanly over HTTP/UDS
      const claimRes = await fetch(`${url}/api/jobs/${codexExecBody.jobId}/claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pid: process.pid }),
      });
      expect(claimRes.status).toBe(200);
      const claimedBody = (await claimRes.json()) as { ok: boolean; job: { status: string; prompt: string } };
      expect(claimedBody.ok).toBe(true);
      expect(claimedBody.job.status).toBe("running");
      expect(claimedBody.job.prompt).toContain("Codex dispatch test");
      expect(claimedBody.job.prompt).toContain(`maistro done ${codexScreen.id} t1`);

      expect(calls[1]!.args.slice(0, 6)).toEqual([
        "agent",
        "message",
        "SURF-CLAUDE",
        "--from",
        "maistro",
        "--",
      ]);
      expect(calls[1]!.args[6]).toContain("Claude dispatch test");
      expect(calls[1]!.args[6]).toContain(`maistro done ${claudeScreen.id} t2`);
    } finally {
      try {
        await fetch(`http://127.0.0.1:${testPort}/api/shutdown`, { method: "POST" });
      } catch {}
      proc.kill();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

test("slow cmux requests share one poll without blocking status, and failed Trash retains files", async () => {
  const home = mkdtempSync(join(tmpdir(), "maistro-poll-"));
  const folder = join(home, ".maistro", "deferred");
  mkdirSync(folder, { recursive: true });
  const filePath = join(folder, "item.md");
  writeFileSync(filePath, "keep");
  writeFileSync(join(home, "trash"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(home, "cmux"), `#!/bin/sh
echo "$1" >> "$HOME/calls"
if [ "$1" = tree ]; then
  while [ ! -f "$HOME/ready" ]; do /bin/sleep 0.02; done
fi
echo '{}'
`, { mode: 0o700 });
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = await spawnTestDaemon(port, { HOME: home, PATH: home });
  try {
    const requests = Promise.all([fetch(base + "/api/live-agents"), fetch(base + "/api/live-agents")]);
    for (let i = 0; i < 50 && !await Bun.file(join(home, "calls")).exists(); i++) await Bun.sleep(10);
    expect((await fetch(base + "/api/status", { signal: AbortSignal.timeout(800) })).ok).toBe(true);
    writeFileSync(join(home, "ready"), "");
    expect((await requests).every(res => res.ok)).toBe(true);
    expect(readFileSync(join(home, "calls"), "utf8").trim().split("\n")).toEqual(["tree", "sessions"]);
    const remove = (path: string) => fetch(base + "/api/deferred/delete", {
      method: "POST", body: JSON.stringify({ filePath: path }),
    });
    expect((await remove(filePath)).status).toBe(500);
    expect(readFileSync(filePath, "utf8")).toBe("keep");
    expect((await remove(join(folder, "gone.md"))).ok).toBe(true);
  } finally {
    proc.kill();
    await proc.exited;
    rmSync(home, { recursive: true, force: true });
  }
});
