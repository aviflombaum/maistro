#!/bin/bash
# Run only against a disposable clone. Never stop the supplied template.
set -euo pipefail
image=${1:?Pass a standalone DMG}
template=${2:-maistro-clean}
user=${TART_USER:-admin}
export TART_NO_AUTO_PRUNE=1
work=$(mktemp -d /tmp/maistro-durability.XXXXXXXX)
guest=maistro-test-${work##*.}
echo "Evidence in $work, disposable clone $guest"
mkdir "$work/share"
cp "$image" "$work/share/candidate.dmg"
shasum -a 256 "$work/share/candidate.dmg"
tart clone "$template" "$guest"
trap 'tart stop "$guest" >/dev/null 2>&1 || true' EXIT

remote() {
  local opts=(-F /dev/null -o ForwardAgent=no -o ConnectTimeout=8 -o ServerAliveInterval=2
    -o ServerAliveCountMax=2 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$work/hosts")
  if [[ -n ${SSHPASS:-} ]]; then
    sshpass -e ssh "${opts[@]}" -o PubkeyAuthentication=no "$user@$ip" "$@"
  else
    ssh "${opts[@]}" -o BatchMode=yes "$user@$ip" "$@"
  fi
}
boot() {
  tart run "$guest" --no-graphics --no-audio --no-clipboard --dir="qa:$work/share:ro" >>"$work/tart.log" 2>&1 &
  pid=$!
  ip=$(tart ip "$guest" --wait 90)
  for i in {1..45}; do
    if remote 'test "$(stat -f %Su /dev/console)" = "$USER"'; then return; fi
    sleep 2
  done
  echo "Guest login timed out" >&2
  exit 1
}
boot
remote /bin/bash -se <<'INSTALL'
sw_vers
test ! -e ~/.local/state/maistro
test ! -e ~/Applications/mAIstro.app
test ! -e /Applications/mAIstro.app
mkdir -p ~/Applications
cp "/Volumes/My Shared Files/qa/candidate.dmg" ~/candidate.dmg
hdiutil attach -quiet -nobrowse -readonly -mountpoint /tmp/candidate ~/candidate.dmg
ditto /tmp/candidate/mAIstro.app ~/Applications/mAIstro.app
hdiutil detach /tmp/candidate
~/Applications/mAIstro.app/Contents/MacOS/maistro-cli setup --omakase --no-open --no-starter-skills
INSTALL

for round in 1 2; do
  remote /bin/bash -se -- "$round" <<'WRITE' >"$work/round-$round"
set -o pipefail
api=http://127.0.0.1:4747/api
for i in {1..60}; do
  if curl -fs "$api/status" > status.json; then break; fi
  sleep 1
done
cat status.json; echo
test "$(plutil -extract sqlite.synchronous raw status.json)" = 2
test "$(plutil -extract sqlite.fullfsync raw status.json)" = 1
test "$(plutil -extract sqlite.journalMode raw status.json)" = wal
post() { curl -fsS -H 'Content-Type: application/json' "$@"; }
if [[ $1 = 2 ]]; then
  for i in {1..100}; do
    post "$api/screens" -o /dev/null -w '%{time_total}\n' -d '{"mode":"show","silent":true,"workspace":"qa","spec":{"title":"Warm","blocks":[{"kind":"card","id":"a","title":"Warm"}]}}'
  done | sort -n | awk 'NR==50 || NR==95 {print "POST /screens seconds rank", NR, $1}'
fi
screen=$(post "$api/screens" -d '{"mode":"ask","silent":true,"workspace":"qa","spec":{"title":"Recover","blocks":[{"kind":"choice","id":"engine","title":"Engine","options":[{"value":"sqlite","label":"SQLite"},{"value":"other","label":"Other"}]},{"kind":"task","id":"save","title":"Save"}]}}' | plutil -extract id raw -)
job=$(post "$api/screens/$screen/execute" -d '{"dispatchCmux":false,"selectedItems":["save"],"decisions":{"engine":"sqlite"}}' | plutil -extract jobId raw -)
echo "$screen $job"
WRITE
  tart stop "$guest"
  wait "$pid"
  cat "$work/round-$round"
  read -r screen job < <(tail -1 "$work/round-$round")
  [[ $screen =~ ^s_[a-z0-9_]+$ && $job =~ ^job_[a-z0-9_]+$ ]]
  boot
  remote /bin/bash -se -- "$screen" "$job" "$round" <<'CHECK'
db=$HOME/.local/state/maistro/palette.db
test "$(sqlite3 -readonly "$db" 'PRAGMA integrity_check')" = ok
test "$(sqlite3 -readonly "$db" "SELECT count(*) FROM screens s JOIN dispatch_jobs j ON j.screen_id=s.id
 WHERE s.id='$1' AND j.id='$2' AND s.status='answered' AND j.status='queued'
 AND json_extract(s.response_json,'$.decisions.engine')='sqlite'
 AND json_extract(s.item_states_json,'$.save.state')='queued'
 AND EXISTS (SELECT 1 FROM decisions WHERE screen_id=s.id AND block_id='engine' AND value='sqlite');")" = 1
if [[ $3 = 2 ]]; then
  test "$(sqlite3 -readonly "$db" "SELECT count(*) FROM screens WHERE workspace='qa' AND title='Warm';")" = 100
  echo "Recovered all 100 warm-up screens"
fi
echo "Recovered $1, indexed answer and queued job $2"
CHECK
done
remote 'sudo -n /sbin/shutdown -h now' || true
wait "$pid"
trap - EXIT
