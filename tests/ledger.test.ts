import { expect, test } from "bun:test";
import { classifyBlocks } from "../src/blocks.ts";
import { PaletteStore } from "../src/store.ts";
import type { PaletteBlock } from "../src/types.ts";

test("export includes older answers and notes across batches in stable order", () => {
  const store = new PaletteStore({ path: ":memory:", persisted: false, isCanonicalDefault: false });
  try {
    for (let i = 0; i < 505; i++) {
      const screen = store.createScreen({
        id: "fixture-" + i, workspace: i === 1 ? "other" : "work", mode: "ask",
        createdAt: 1234, spec: { title: "Record " + i },
      });
      if (i < 204) store.answerScreen(screen.id, {
        decisions: {}, checklists: {}, comments: {}, note: "answer-" + i + ".",
      });
    }
    store.setArchived("fixture-2", true);
    store.updateScreen("fixture-0", { status: "done", notes: "oldest note" });
    const log = store.exportMarkdown("work");
    expect(log).toContain("oldest note");
    expect(log).toContain("answer-0.");
    expect(log).not.toContain("answer-1.");
    expect(log).not.toContain("answer-2.");
    expect(log.match(/answer-\d+\./g)).toHaveLength(202);
    expect(log.indexOf("answer-203.")).toBeLessThan(log.indexOf("answer-0."));
    expect(store.exportMarkdown()).toContain("answer-1.");
    expect(store.exportMarkdown("empty")).toContain("No recorded decisions");
  } finally {
    store.close();
  }
});

test("actionability honors overrides, explicit flags and the all-context fallback", () => {
  const blocks: PaletteBlock[] = [
    { id: "a", kind: "task" }, { id: "b", kind: "card", actionable: true }, { id: "c", kind: "card" },
  ];
  expect(classifyBlocks(blocks).tracked).toEqual(blocks.slice(0, 2));
  expect(classifyBlocks(blocks, { a: false, b: false })).toEqual({ actionable: [], tracked: blocks });
  expect(classifyBlocks(blocks, { a: false, b: false, c: true }).tracked).toEqual([blocks[2]!]);
});
