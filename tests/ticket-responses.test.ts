import { expect, test } from "bun:test";
import { canEditResponses, STATUS_META } from "../ui/lib/helpers.ts";

test("open, pending, answered, and waiting tickets accept responses", () => {
  expect(STATUS_META.shown.label).toBe("Open");
  for (const status of ["shown", "pending", "answered", "waiting"] as const) {
    expect(canEditResponses({ status })).toBe(true);
  }
});

test("closed and archived responses stay locked", () => {
  for (const status of ["done", "dismissed", "superseded", "review", "filed", "deferred"] as const) {
    expect(canEditResponses({ status })).toBe(false);
  }
  expect(canEditResponses({ status: "shown", archivedAt: 1 })).toBe(false);
  expect(canEditResponses({ status: "answered", archivedAt: 1 })).toBe(false);
});
