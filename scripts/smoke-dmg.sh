#!/bin/bash
# Test a detached copy with no Bun, checkout, user state or registered agent.
set -euo pipefail
image=${1:?Pass a DMG path}
expected=$(basename "$image" | sed -E 's/^mAIstro-([0-9]+\.[0-9]+\.[0-9]+)-(arm64|x64)\.dmg$/\1/')
case "$image" in
  *-arm64.dmg) arch=arm64; cpu=arm64 ;;
  *-x64.dmg) arch=x64; cpu=x86_64 ;;
  *) exit 1 ;;
esac
test "$(uname -m)" = "$cpu"
work=$(mktemp -d /tmp/maistro.XXXXXXXX)
mount=$work/mount
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount"' EXIT
ditto "$mount/mAIstro.app" "$work/mAIstro.app"
hdiutil detach "$mount"
trap - EXIT
cd "$work"
codesign --verify --strict --deep mAIstro.app
export HOME="$work" PATH=/usr/bin:/bin MAISTRO_PORT=$((48000 + RANDOM % 10000))
export MAISTRO_NO_OPEN=1 MAISTRO_DISABLE_POLL=1 MAISTRO_STATE_DIR="$work/state"
bin="$work/mAIstro.app/Contents/MacOS"
if [[ -n ${SPARKLE_PUBLIC_KEY:-} ]]; then
  info=mAIstro.app/Contents/Info.plist
  test "$(plutil -extract SUPublicEDKey raw -o - "$info")" = "$SPARKLE_PUBLIC_KEY"
  test "$(plutil -extract CFBundleVersion raw -o - "$info")" = "$BUILD_NUMBER"
  test "$(plutil -extract SUFeedURL raw -o - "$info")" = "https://github.com/aviflombaum/maistro/releases/latest/download/appcast-$arch.xml"
  for file in mAIstro maistro-daemon maistro-cli; do
    lipo -verify_arch "$cpu" "$bin/$file"
  done
fi
ln -s "$bin/maistro-cli" "$work/maistro"
test "$(./maistro version)" = "$expected"
test "$(plutil -extract CFBundleShortVersionString raw mAIstro.app/Contents/Info.plist)" = "$expected"
./maistro setup --omakase --dry-run --no-open | grep 'Preview only'
"$bin/maistro-daemon" > daemon.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; cat daemon.log' EXIT
url=http://127.0.0.1:$MAISTRO_PORT
for i in {1..50}; do
  if curl -fs "$url/api/status" > status.json; then break; fi
  sleep .1
done
test "$(plutil -extract pid raw status.json)" = "$pid"
test "$(plutil -extract version raw status.json)" = "$(./maistro version)"
curl -fsS "$url/" | grep -q 'app\.'
socket=$work/state/maistro-$MAISTRO_PORT.sock
curl --unix-socket "$socket" -fsS "$url/api/status" > socket.json
test "$(plutil -extract pid raw socket.json)" = "$pid"
echo '{"title":"Smoke","blocks":[{"id":"ok","kind":"card","title":"Installed"}]}' | ./maistro show - --silent --workspace smoke > screen.json
id=$(plutil -extract id raw screen.json)
test "$(plutil -extract url raw screen.json)" = "$url/w/smoke/$id"
./maistro get "$id" --json | grep -q Installed
curl --unix-socket "$socket" -fsS -X POST "$url/api/prepare-update"
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$url/api/reload")" = 503
