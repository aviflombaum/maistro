import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { version } from "../package.json";

export function renderCask(arm: string, intel: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a stable release version");
  if (arm === intel || ![arm, intel].every((hash) => /^[a-f0-9]{64}$/.test(hash))) {
    throw new Error("Expected distinct SHA-256 hashes for the two DMGs");
  }
  return `cask "maistro" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${arm}",
         intel: "${intel}"

  url "https://github.com/aviflombaum/maistro/releases/download/v#{version}/mAIstro-#{version}-#{arch}.dmg"
  name "mAIstro"
  desc "Local inbox for coding agents"
  homepage "https://maistro.avi.nyc/"

  auto_updates true
  depends_on macos: :ventura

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

async function checksum(directory: string, arch: "arm64" | "x64") {
  const path = resolve(directory, `mAIstro-${version}-${arch}.dmg`);
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", path], { stdio: ["ignore", 2, 2] });
  execFileSync("/usr/bin/xcrun", ["stapler", "validate", path], { stdio: ["ignore", 2, 2] });
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest("hex");
}

if (import.meta.main) {
  const directory = process.argv[2];
  if (!directory || process.argv.length !== 3) throw new Error("Usage: bun scripts/cask.ts <release-directory>");
  process.stdout.write(renderCask(await checksum(directory, "arm64"), await checksum(directory, "x64")));
}
