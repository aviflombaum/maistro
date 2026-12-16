#!/bin/bash
# Sign the tested archives locally. Only the public verification key goes to CI.
set -euo pipefail
out=${1:?Pass the extracted release-candidate directory}
account=dev.maistro.updates
tools=dist/sparkle/bin
test "$("$tools/generate_keys" --account "$account" -p)" = "$(cat macos/SparklePublicKey.txt)"
version=$(bun -p 'require("./package.json").version')
bun scripts/release.ts --tag "v$version"
(cd "$out" && shasum -a 256 -c SHA256SUMS)
base="https://github.com/aviflombaum/maistro/releases/download/v$version"
for arch in arm64 x64; do
  image=mAIstro-$version-$arch.dmg
  work=$(mktemp -d)
  cp "$out/$image" "$work/"
  bun scripts/release.ts --html > "$work/${image%.dmg}.html"
  feed="$out/appcast-$arch.xml"
  "$tools/generate_appcast" --account "$account" --embed-release-notes \
    --download-url-prefix "$base/" -o "$work/feed.xml" "$work"
  attr() { xmllint --xpath "string(//enclosure/@*[local-name()='$1'])" "$work/feed.xml"; }
  test "$(attr url)" = "$base/$image"
  test "$(attr length)" = "$(stat -f %z "$out/$image")"
  signature=$(attr edSignature)
  test -n "$signature"
  "$tools/sign_update" --account "$account" --verify "$out/$image" "$signature"
  cp "$work/feed.xml" "$feed"
done
(cd "$out" && shasum -a 256 *.dmg *.xml *.rb *.sh *.md > SHA256SUMS)
