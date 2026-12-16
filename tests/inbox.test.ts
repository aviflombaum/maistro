import { expect, test } from "bun:test";
import { PaletteStore } from "../src/store.ts";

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
