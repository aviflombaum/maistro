import { expect, test } from "bun:test";
import { version } from "../package.json";
import { renderCask } from "../scripts/cask.ts";

const arm = "a".repeat(64);
const intel = "b".repeat(64);

test("cask ties each release checksum to the correct architecture", () => {
  const cask = renderCask(arm, intel);
  expect(cask).toContain(`version "${version}"`);
  expect(cask).toContain('arch arm: "arm64", intel: "x64"');
  expect(cask).toContain(`sha256 arm:   "${arm}",\n         intel: "${intel}"`);
  expect(cask).toContain("releases/download/v#{version}/mAIstro-#{version}-#{arch}.dmg");
  expect(cask).toContain('binary "#{appdir}/mAIstro.app/Contents/MacOS/maistro-cli", target: "maistro"');
  expect(cask).toContain('["unregister"]');
  expect(cask).toContain("sudo:       false");
  expect(cask).not.toContain("purge");
});

test("cask rejects duplicate artifacts or missing checksums", () => {
  expect(() => renderCask(arm, arm)).toThrow();
  expect(() => renderCask(arm, "")).toThrow();
});
