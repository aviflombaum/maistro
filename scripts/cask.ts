import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { version } from "../package.json";

export function renderCask(sha256: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a stable release version");
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Expected a valid SHA-256 hash for the arm64 DMG");
  }
  return `cask "maistro" do
  version "${version}"
  sha256 "${sha256}"

  url "https://github.com/aviflombaum/maistro/releases/download/v#{version}/mAIstro-#{version}-arm64.dmg"
  name "mAIstro"
  desc "Local inbox for coding agents"
  homepage "https://maistro.avi.nyc/"

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: ">= :tahoe"

  app "mAIstro.app"
  binary "#{appdir}/mAIstro.app/Contents/MacOS/maistro-cli", target: "maistro"

  uninstall quit:   "dev.maistro.app",
            script: {
              executable: "#{appdir}/mAIstro.app/Contents/MacOS/maistro-cli",
              args:       ["unregister"],
              sudo:       false,
            }
end
`;
}

async function checksum(directory: string) {
  const path = resolve(directory, `mAIstro-${version}-arm64.dmg`);
  execFileSync("/usr/bin/hdiutil", ["verify", path], { stdio: ["ignore", 2, 2] });
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest("hex");
}

if (import.meta.main) {
  const directory = process.argv[2];
  if (!directory || process.argv.length !== 3) throw new Error("Usage: bun scripts/cask.ts <release-directory>");
  process.stdout.write(renderCask(await checksum(directory)));
}
