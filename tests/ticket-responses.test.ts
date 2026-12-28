import { expect, test } from "bun:test";
import { canEditResponses, STATUS_META } from "../ui/lib/helpers.ts";

test("open boards and pending tickets accept responses", () => {
  expect(STATUS_META.shown.label).toBe("Open");
  expect(canEditResponses({ status: "shown" })).toBe(true);
  expect(canEditResponses({ status: "pending" })).toBe(true);
});

test("closed and archived responses stay locked", () => {
  for (const status of ["answered", "done", "dismissed", "superseded", "review"] as const) {
    expect(canEditResponses({ status })).toBe(false);
  }
  expect(canEditResponses({ status: "shown", archivedAt: 1 })).toBe(false);
});
