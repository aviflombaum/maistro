import { expect, test } from "bun:test";
import { releaseNotes } from "../scripts/release.ts";

const candidate = "## [1.2.0] - Unreleased\n\n### Fixed\n- Prompt\n\n## [1.1.0] - 2026-12-16\n- Prior";
test("release exports one reviewed section and never includes earlier notes", () => {
  expect(releaseNotes(candidate, "1.2.0")).toBe("### Fixed\n- Prompt\n");
  expect(releaseNotes("## [Unreleased]\n- Future\n" + candidate, "1.2.0")).not.toContain("Future");
  expect(() => releaseNotes(candidate + "\n" + candidate, "1.2.0")).toThrow();
  expect(() => releaseNotes(candidate, "2.0.0")).toThrow();
});
test("only matching, finalized versions may be tagged", () => {
  const final = candidate.replace("Unreleased", "2026-12-16");
  expect(() => releaseNotes(candidate, "1.2.0", "v1.2.0")).toThrow();
  expect(() => releaseNotes(final, "1.2.0", "v1.1.0")).toThrow();
  expect(() => releaseNotes(final.replace("12-16", "02-31"), "1.2.0", "v1.2.0")).toThrow();
  expect(releaseNotes(final, "1.2.0", "v1.2.0")).toContain("Prompt");
});
