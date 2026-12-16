import { expect, test } from "bun:test";
import { version } from "../package.json";
import { renderCask } from "../scripts/cask.ts";

const arm = "a".repeat(64);

test("cask ties the Apple silicon release checksum and metadata", () => {
  const cask = renderCask(arm);
  expect(cask).toContain(`version "${version}"`);
  expect(cask).toContain(`sha256 "${arm}"`);
  expect(cask).toContain("depends_on arch: :arm64");
  expect(cask).toContain("releases/download/v#{version}/mAIstro-#{version}-arm64.dmg");
  expect(cask).toContain('binary "#{appdir}/mAIstro.app/Contents/MacOS/maistro-cli", target: "maistro"');
  expect(cask).toContain('["unregister"]');
  expect(cask).toContain("sudo:       false");
  expect(cask).not.toContain("purge");
});

test("cask rejects missing or malformed checksums", () => {
  expect(() => renderCask("")).toThrow();
  expect(() => renderCask("not-a-sha256")).toThrow();
});
