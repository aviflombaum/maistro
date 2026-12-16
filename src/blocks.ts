import type { PaletteBlock } from "./types.ts";

export function isActionableBlock(
  block: PaletteBlock,
  overrides?: Record<string, boolean>,
): boolean {
  if (overrides && typeof overrides[block.id] === "boolean") return overrides[block.id]!;
  if (typeof block.actionable === "boolean") return block.actionable;
  return (
    block.kind === "task" ||
    block.kind === "choice" ||
    block.kind === "checklist" ||
    block.kind === "diff"
  );
}

export function classifyBlocks(blocks: PaletteBlock[], overrides?: Record<string, boolean>) {
  const actionable = blocks.filter(block => isActionableBlock(block, overrides));
  return { actionable, tracked: actionable.length ? actionable : blocks };
}
