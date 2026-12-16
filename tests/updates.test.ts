import { expect, test } from "bun:test";
import { nativeUpdater } from "../ui/lib/helpers.ts";

test("only a shell that registered the Sparkle handler can check for updates", () => {
  const posted: unknown[] = [];
  const packagedApp = { webkit: { messageHandlers: { maistroUpdate: { postMessage: (m: unknown) => posted.push(m) } } } };
  nativeUpdater(packagedApp)?.postMessage({});
  expect(posted).toEqual([{}]);

  // Source builds register the theme and drag handlers but no updater.
  expect(nativeUpdater({ webkit: { messageHandlers: { maistroTheme: { postMessage() {} } } } })).toBeNull();
  expect(nativeUpdater({ webkit: { messageHandlers: { maistroUpdate: {} } } })).toBeNull();
  expect(nativeUpdater({})).toBeNull();
  expect(nativeUpdater()).toBeNull();
});
