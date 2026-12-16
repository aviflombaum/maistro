#!/bin/bash
# Only run on a disposable release runner, after building the standalone app.
set -euo pipefail
: "${DEVELOPER_ID:?}" "${CERTIFICATE_BASE64:?}" "${CERTIFICATE_PASSWORD:?}" "${APPLE_ID:?}" "${TEAM_ID:?}" "${NOTARY_PASSWORD:?}" "${SPARKLE_PRIVATE_KEY:?}"
umask 077
tmp=$(mktemp -d)
keychain="$tmp/release.keychain-db"
password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
trap 'security delete-keychain "$keychain"' EXIT
security unlock-keychain -p "$password" "$keychain"
security list-keychains -d user -s "$keychain"
printf %s "$CERTIFICATE_BASE64" | base64 -D > "$tmp/signing.p12"
security import "$tmp/signing.p12" -k "$keychain" -P "$CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
sign() {
  codesign --force --options runtime --timestamp --sign "$DEVELOPER_ID" "$@"
}
app=dist/mAIstro.app
test "$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")" = "$GITHUB_RUN_NUMBER"
framework=$app/Contents/Frameworks/Sparkle.framework
nested=$framework/Versions/B
for item in "$nested"/XPCServices/*.xpc "$nested/Autoupdate" "$nested/Updater.app" "$framework"; do
  sign "$item"
done
for helper in "$app"/Contents/MacOS/maistro-*; do
  sign --entitlements macos/Bun.entitlements "$helper"
done
sign "$app"
codesign --verify --deep --strict "$app"
bash scripts/dmg.sh
image=$(echo dist/mAIstro-*.dmg)
codesign --force --timestamp --sign "$DEVELOPER_ID" "$image"
xcrun notarytool submit "$image" --apple-id "$APPLE_ID" --team-id "$TEAM_ID" --password "$NOTARY_PASSWORD" --wait
xcrun stapler staple "$image"
xcrun stapler validate "$image"
mkdir release
mv "$image" release/
arch=$(bun -p 'process.arch')
notes="release/$(basename "$image" .dmg).html"
bun scripts/release.ts --html > "$notes"
printf %s "$SPARKLE_PRIVATE_KEY" | dist/sparkle/bin/generate_appcast --embed-release-notes --ed-key-file - \
  --download-url-prefix "https://github.com/$GITHUB_REPOSITORY/releases/download/$GITHUB_REF_NAME/" \
  -o "release/appcast-$arch.xml" release
grep -q 'sparkle:edSignature=' "release/appcast-$arch.xml"
grep -q '<description>' "release/appcast-$arch.xml"
