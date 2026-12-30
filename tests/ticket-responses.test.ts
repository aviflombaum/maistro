import { expect, test } from "bun:test";
import {
  canEditResponses,
  formatLinearIssueLabel,
  getLinearStateTone,
  resolveLinearIssueUrl,
  STATUS_META,
} from "../ui/lib/helpers.ts";

test("open, pending, answered, waiting, and review tickets accept responses", () => {
  expect(STATUS_META.shown.label).toBe("Open");
  for (const status of ["shown", "pending", "answered", "waiting", "review"] as const) {
    expect(canEditResponses({ status })).toBe(true);
  }
});

test("closed and archived responses stay locked", () => {
  for (const status of ["done", "dismissed", "superseded", "filed", "deferred"] as const) {
    expect(canEditResponses({ status })).toBe(false);
  }
  expect(canEditResponses({ status: "shown", archivedAt: 1 })).toBe(false);
  expect(canEditResponses({ status: "answered", archivedAt: 1 })).toBe(false);
  expect(canEditResponses({ status: "review", archivedAt: 1 })).toBe(false);
});

test("Linear UI helpers format labels and map state tones", () => {
  expect(formatLinearIssueLabel({ identifier: "ENG-870" })).toBe("ENG-870");
  expect(
    formatLinearIssueLabel({
      identifier: "",
      url: "https://linear.app/acme/issue/eng-42/some-slug",
    }),
  ).toBe("ENG-42");

  expect(getLinearStateTone("completed").dot).toContain("emerald");
  expect(getLinearStateTone(undefined, "Done").dot).toContain("emerald");
  expect(getLinearStateTone("started").dot).toContain("amber");
  expect(getLinearStateTone(undefined, "In Review").dot).toContain("amber");
  expect(getLinearStateTone("canceled").dot).toContain("rose");
  expect(getLinearStateTone("backlog").dot).toContain("slate");

  expect(resolveLinearIssueUrl({ identifier: "ENG-870" }, "acme")).toBe(
    "https://linear.app/acme/issue/ENG-870",
  );
  expect(
    resolveLinearIssueUrl(
      { identifier: "ENG-870", url: "https://linear.app/other/issue/ENG-870/slug" },
      "acme",
    ),
  ).toBe("https://linear.app/other/issue/ENG-870/slug");
  expect(resolveLinearIssueUrl({ identifier: "ENG-870" })).toBeUndefined();
});
