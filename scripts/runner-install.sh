#!/bin/bash
# Exercise launchd only on a disposable hosted VM, never a developer's login.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == macOS ]]
plist="$HOME/Library/LaunchAgents/dev.maistro.daemon.plist"
target="gui/$(id -u)/dev.maistro.daemon"
[[ ! -e "$plist" && ! -e "$HOME/.local/bin/maistro" && ! -e "$HOME/.local/state/maistro" ]]
if launchctl print "$target" >/dev/null 2>&1; then exit 1; fi
app="$HOME/Applications/mAIstro.app"
[[ ! -e "$app" ]]
mkdir -p "$HOME/Applications"
ditto dist/mAIstro.app "$app"
cli="$app/Contents/MacOS/maistro-cli"
export MAISTRO_PORT=51433
export MAISTRO_NO_OPEN=1
# Seed a source install, then switch ownership without recreating the ledger.
MAISTRO_BROWSER=1 bun bin/maistro.ts setup --omakase --no-open --no-starter-skills
echo '{"title":"Migration","blocks":[{"id":"saved","kind":"card","title":"Preserved"}]}' |
  bun bin/maistro.ts show --silent - > "$RUNNER_TEMP/saved.json"
id=$(plutil -extract id raw "$RUNNER_TEMP/saved.json")
if "$cli" install; then echo "Implicit takeover" >&2; exit 1; fi
"$cli" setup --omakase --migrate --no-open --no-starter-skills
export PATH="$HOME/.local/bin:/usr/bin:/bin"
maistro setup --omakase --no-open --no-starter-skills
maistro get "$id" --json | grep -q Preserved
maistro prepare-update
if launchctl print "$target" >/dev/null 2>&1; then exit 1; fi
maistro setup --omakase --no-open --no-starter-skills
maistro get "$id" --json | grep -q Preserved
maistro unregister
[[ ! -e "$plist" && -f "$HOME/.local/state/maistro/palette.db" ]]
