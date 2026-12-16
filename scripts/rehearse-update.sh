#!/bin/bash
# A throwaway key exercises the same feed generator without release credentials.
set -euo pipefail
umask 077
scratch=$(mktemp -d)
bun -e '
  const {generateKeyPairSync} = require("node:crypto");
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  for (const [file, key, type] of [["public", publicKey, "spki"], ["seed", privateKey, "pkcs8"]]) {
    const raw = key.export({format:"der",type}).subarray(-32);
    await Bun.write(process.argv[1] + "/" + file, raw.toString("base64"));
  }
' "$scratch"
SPARKLE_PUBLIC_KEY="$(cat "$scratch/public")" bun run build:app --standalone
bash scripts/dmg.sh
image="mAIstro-$(bun -p 'require("./package.json").version')-$(bun -p 'process.arch').dmg"
mkdir "$scratch/feed"
cp "dist/$image" "$scratch/feed/"
bun scripts/release.ts --html > "$scratch/feed/${image%.dmg}.html"
dist/sparkle/bin/generate_appcast --embed-release-notes --ed-key-file - --download-url-prefix https://example.invalid/ \
  -o "$scratch/feed/appcast.xml" "$scratch/feed" < "$scratch/seed"
grep -q 'sparkle:edSignature=' "$scratch/feed/appcast.xml"
grep -q '<description>' "$scratch/feed/appcast.xml"
