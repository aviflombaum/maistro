import { expect, test } from "bun:test";
import { assertIdle } from "../src/packaged-service.ts";

test("replacement requires affirmative idle counts, including on older daemons", () => {
  expect(() => assertIdle({})).toThrow("older daemon");
  expect(() => assertIdle({ activeJobCount: 1, queuedJobCount: 0 })).toThrow("pending jobs");
  expect(() => assertIdle({ activeJobCount: 0, queuedJobCount: 1 })).toThrow("pending jobs");
  expect(() => assertIdle({ activeJobCount: 0, queuedJobCount: 0 })).not.toThrow();
});
