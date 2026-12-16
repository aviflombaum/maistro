import { expect, test } from "bun:test";
import { PaletteStore } from "../src/store.ts";
import type { ScreenRecord } from "../src/types.ts";
import { pickDefaultActiveScreen } from "../ui/lib/helpers.ts";

function makeScreen(
  id: string,
  status: ScreenRecord["status"],
  updatedAt: number,
  tags: string[] = [],
): ScreenRecord {
  return {
    id,
    workspace: "maistro",
    title: id,
    tags,
    starredItems: [],
    notes: "",
    mode: status === "shown" ? "show" : "ask",
    status,
    createdAt: updatedAt - 1000,
    updatedAt,
    spec: { title: id, blocks: [] },
  };
}

test("pickDefaultActiveScreen skips filed, waiting, done, and stale screens in Inbox/workspace Active view", () => {
  const screens: ScreenRecord[] = [
    makeScreen("s_filed_newest", "filed", 5000, ["architecture"]),
    makeScreen("s_done_newer", "done", 4500, ["roadmap"]),
    makeScreen("s_waiting_newer", "waiting", 4200),
    makeScreen("s_superseded_newer", "superseded", 4100),
    makeScreen("s_shown_active", "shown", 3000, ["research"]),
    makeScreen("s_review_older", "review", 2000),
  ];

  // Inbox & Workspace routes auto-select the top active screen (never a filed/done/waiting/stale screen)
  expect(pickDefaultActiveScreen(screens, { routeKind: "inbox" })?.id).toBe("s_shown_active");
  expect(pickDefaultActiveScreen(screens, { routeKind: "workspace" })?.id).toBe("s_shown_active");

  // Pending screens still float above newer shown/review screens
  const withPending = [...screens, makeScreen("s_pending_oldest", "pending", 1000)];
  expect(pickDefaultActiveScreen(withPending, { routeKind: "inbox" })?.id).toBe("s_pending_oldest");

  // Explicit Filed / Waiting / Finished / Stale views still auto-select their own screens
  expect(
    pickDefaultActiveScreen(
      screens.filter((s) => s.status === "filed"),
      { routeKind: "filed" },
    )?.id,
  ).toBe("s_filed_newest");
  expect(
    pickDefaultActiveScreen(
      screens.filter((s) => s.status === "done"),
      { routeKind: "finished" },
    )?.id,
  ).toBe("s_done_newer");
  expect(
    pickDefaultActiveScreen(
      screens.filter((s) => s.status === "superseded"),
      { routeKind: "stale" },
    )?.id,
  ).toBe("s_superseded_newer");

  // Active tag filter is respected when picking the default screen
  expect(pickDefaultActiveScreen(screens, { routeKind: "inbox", activeTag: "architecture" })).toBeNull();
  expect(pickDefaultActiveScreen(screens, { routeKind: "inbox", activeTag: "research" })?.id).toBe("s_shown_active");
});

test("inbox keeps older pending asks and recent edits while history pages across timestamp ties", () => {
  const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
  try {
    for (let i = 0; i < 405; i++) {
      store.createScreen({
        id: "s" + i,
        mode: i < 2 ? "ask" : "show",
        createdAt: 1000,
        spec: { title: "Test " + i },
      });
    }
    store.setArchived("s1", true);
    store.updateScreen("s2", { notes: "Edited from a direct link" });
    const live = store.listInboxScreens();
    expect(live.filter((s) => !s.archivedAt && s.status === "pending").map((s) => s.id)).toEqual(["s0"]);
    expect(live.find((s) => s.id === "s2")?.notes).toBe("Edited from a direct link");
    expect(live.at(-200)?.id).toBe("s205");
    expect(live.some((s) => s.id === "s3")).toBe(false);
    expect(store.getScreen("s3")?.title).toBe("Test 3");

    const first = store.listInboxHistory("s205");
    expect(first.hasMore).toBe(true);
    store.createScreen({ id: "new", mode: "show", spec: { title: "Arrived between pages" } });
    const second = store.listInboxHistory(first.screens.at(-1)!.id);
    expect(second.hasMore).toBe(true);
    const third = store.listInboxHistory(second.screens.at(-1)!.id);
    expect(third.hasMore).toBe(false);
    expect([...first.screens, ...second.screens, ...third.screens].map((s) => s.id))
      .toEqual(Array.from({ length: 205 }, (_, i) => "s" + (204 - i)));
  } finally {
    store.close();
  }
});
