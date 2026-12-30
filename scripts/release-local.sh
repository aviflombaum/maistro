#!/bin/bash
# Build, Developer ID sign, Apple notarize, staple, smoke-test, and Sparkle-sign
# a macOS release candidate from a clean detached git worktree at a release tag.
#
# Usage:
#   bash scripts/release-local.sh [vX.Y.Z] [--publish]
#
# Environment variables:
#   CODESIGN_IDENTITY  Developer ID Application identity (auto-detected if unset)
#   NOTARY_PROFILE     xcrun notarytool keychain profile (default: avi-notary)
#   BUILD_NUMBER       CFBundleVersion / sparkle:version (default: max(latest appcast, 25) + 1)
set -euo pipefail

PUBLISH=0
TAG=""

usage() {
  cat <<'EOF'
Usage: bash scripts/release-local.sh [vX.Y.Z] [--publish]

Options:
  vX.Y.Z      Git release tag to build (default: v<package.json version>)
  --publish   Publish the verified GitHub Release after signing (default: dry-run)
  -h, --help  Show this help message

Environment:
  CODESIGN_IDENTITY  Developer ID Application certificate (auto-detected from Keychain if unset)
  NOTARY_PROFILE     notarytool keychain profile (default: avi-notary)
  BUILD_NUMBER       Numeric CFBundleVersion (default: max(latest GitHub appcast, 25) + 1)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --publish)
      PUBLISH=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -n "$TAG" ]]; then
        echo "error: unexpected extra argument: $1" >&2
        usage >&2
        exit 1
      fi
      TAG="$1"
      shift
      ;;
  esac
done

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

if [[ -z "$TAG" ]]; then
  TAG="v$(bun -p 'require("./package.json").version')"
fi

if [[ ! "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "error: expected release tag in vX.Y.Z format, got: $TAG" >&2
  exit 1
fi

if ! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "error: git tag '$TAG' does not exist locally (fetch or create it first)" >&2
  exit 1
fi

VERSION="${TAG#v}"
TAG_SHA="$(git rev-list -n 1 "$TAG")"

if [[ -z "${CODESIGN_IDENTITY:-}" ]]; then
  CODESIGN_IDENTITY="$(
    security find-identity -v -p codesigning 2>/dev/null \
      | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' \
      | head -n 1
  )"
  if [[ -z "$CODESIGN_IDENTITY" ]]; then
    echo "error: no 'Developer ID Application' identity found in Keychain." >&2
    echo "Set CODESIGN_IDENTITY explicitly or install your Developer ID Application certificate." >&2
    exit 1
  fi
fi

NOTARY_PROFILE="${NOTARY_PROFILE:-avi-notary}"

if [[ -z "${BUILD_NUMBER:-}" ]]; then
  latest_build="$(
    curl -fsSL "https://github.com/aviflombaum/maistro/releases/latest/download/appcast-arm64.xml" 2>/dev/null \
      | bun -e '
          const xml = await Bun.stdin.text();
          const nums = [
            ...xml.matchAll(/<sparkle:version>(\d+)<\/sparkle:version>/g),
            ...xml.matchAll(/sparkle:version="(\d+)"/g),
          ].map((m) => Number(m[1])).filter((n) => Number.isFinite(n));
          console.log(nums.length ? Math.max(...nums) : 0);
        ' 2>/dev/null || echo 0
  )"
  latest_build="${latest_build:-0}"
  if (( latest_build < 25 )); then
    BUILD_NUMBER=26
  else
    BUILD_NUMBER=$((latest_build + 1))
  fi
fi

if [[ ! "$BUILD_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "error: BUILD_NUMBER must be a positive integer, got: $BUILD_NUMBER" >&2
  exit 1
fi

WORKTREE="$ROOT/.worktrees/release-$VERSION"
CANDIDATE_DIR="$ROOT/dist/candidate-$VERSION"

if [[ -e "$WORKTREE" ]]; then
  echo "error: worktree path already exists: $WORKTREE" >&2
  echo "Remove it first with: git worktree remove --force \"$WORKTREE\"" >&2
  exit 1
fi

echo "==> Release configuration"
echo "    Tag:          $TAG ($TAG_SHA)"
echo "    Version:      $VERSION (build $BUILD_NUMBER)"
echo "    Identity:     $CODESIGN_IDENTITY"
echo "    Notary:       $NOTARY_PROFILE"
echo "    Mode:         $([[ $PUBLISH -eq 1 ]] && echo 'publish' || echo 'dry-run')"
echo "    Worktree:     $WORKTREE"
echo "    Candidate:    $CANDIDATE_DIR"

mkdir -p "$ROOT/.worktrees"

cleanup() {
  cd "$ROOT"
  if [[ -d "$WORKTREE" ]]; then
    echo "==> Cleaning up worktree $WORKTREE"
    git worktree remove --force "$WORKTREE" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

git worktree add --detach "$WORKTREE" "$TAG"
cd "$WORKTREE"

echo "==> Installing dependencies & building UI"
bun install --frozen-lockfile
bun run build:ui

if [[ -d "$ROOT/dist/sparkle/Sparkle.framework" && -x "$ROOT/dist/sparkle/bin/generate_appcast" ]]; then
  echo "==> Reusing cached Sparkle from $ROOT/dist/sparkle"
  mkdir -p "$WORKTREE/dist"
  ditto "$ROOT/dist/sparkle" "$WORKTREE/dist/sparkle"
else
  echo "==> Downloading Sparkle"
  bash scripts/sparkle.sh
fi

echo "==> Validating release metadata for $TAG"
bun scripts/release.ts --tag "$TAG"

echo "==> Building & Developer ID signing mAIstro.app"
export SPARKLE_PUBLIC_KEY="$(cat macos/SparklePublicKey.txt)"
export BUILD_NUMBER
export CODESIGN_IDENTITY
export GITHUB_SHA="$TAG_SHA"
bun run build:app --standalone

echo "==> Creating & signing DMG"
DMG_PATH="$(bash scripts/dmg.sh)"
/usr/bin/codesign --force --timestamp --sign "$CODESIGN_IDENTITY" "$DMG_PATH"
/usr/bin/codesign --verify --strict "$DMG_PATH"

echo "==> Submitting DMG for Apple notarization (profile: $NOTARY_PROFILE)"
xcrun notarytool submit "$DMG_PATH" --keychain-profile "$NOTARY_PROFILE" --wait

echo "==> Stapling & validating notarization ticket"
xcrun stapler staple "$DMG_PATH"
xcrun stapler validate "$DMG_PATH"

echo "==> Verifying Gatekeeper assessment"
spctl -a -t open --context context:primary-signature -v "$DMG_PATH"

echo "==> Running DMG smoke test"
bash scripts/smoke-dmg.sh "$DMG_PATH"

echo "==> Assembling candidate in $CANDIDATE_DIR"
mkdir -p "$ROOT/dist"
if [[ -d "$CANDIDATE_DIR" ]]; then
  if command -v trash >/dev/null 2>&1; then
    trash "$CANDIDATE_DIR"
  else
    rm -rf "$CANDIDATE_DIR"
  fi
fi
mkdir -p "$CANDIDATE_DIR"

DMG_NAME="mAIstro-$VERSION-arm64.dmg"
cp "$DMG_PATH" "$CANDIDATE_DIR/$DMG_NAME"
bun scripts/cask.ts "$CANDIDATE_DIR" > "$CANDIDATE_DIR/maistro.rb"
ruby -c "$CANDIDATE_DIR/maistro.rb"
sed "s/^SOURCE_REVISION=''$/SOURCE_REVISION='$TAG_SHA'/" scripts/install.sh > "$CANDIDATE_DIR/install.sh"
bash -n "$CANDIDATE_DIR/install.sh"
bun scripts/release.ts --notes > "$CANDIDATE_DIR/release-notes.md"
(cd "$CANDIDATE_DIR" && shasum -a 256 *.dmg *.rb *.sh *.md > SHA256SUMS)

echo "==> Signing Sparkle appcast & refreshing SHA256SUMS"
bash scripts/sign-release.sh "$CANDIDATE_DIR"

echo ""
echo "==> Candidate ready: $CANDIDATE_DIR"
cat "$CANDIDATE_DIR/SHA256SUMS"
echo ""

if [[ $PUBLISH -eq 1 ]]; then
  echo "==> Publishing GitHub Release $TAG"
  gh release create "$TAG" \
    "$CANDIDATE_DIR/$DMG_NAME" \
    "$CANDIDATE_DIR/appcast-arm64.xml" \
    "$CANDIDATE_DIR/maistro.rb" \
    "$CANDIDATE_DIR/install.sh" \
    "$CANDIDATE_DIR/release-notes.md" \
    "$CANDIDATE_DIR/SHA256SUMS" \
    --title "mAIstro $TAG" \
    --notes-file "$CANDIDATE_DIR/release-notes.md"
else
  cat <<EOF
Dry-run complete. No external changes were made.

To publish the GitHub Release:
  gh release create "$TAG" \\
    "$CANDIDATE_DIR/$DMG_NAME" \\
    "$CANDIDATE_DIR/appcast-arm64.xml" \\
    "$CANDIDATE_DIR/maistro.rb" \\
    "$CANDIDATE_DIR/install.sh" \\
    "$CANDIDATE_DIR/release-notes.md" \\
    "$CANDIDATE_DIR/SHA256SUMS" \\
    --title "mAIstro $TAG" \\
    --notes-file "$CANDIDATE_DIR/release-notes.md"
EOF
fi

cat <<EOF

To update Homebrew tap (aviflombaum/homebrew-tap):
  TAP_DIR="\$(mktemp -d)"
  git clone git@github.com:aviflombaum/homebrew-tap.git "\$TAP_DIR"
  cp "$CANDIDATE_DIR/maistro.rb" "\$TAP_DIR/Casks/maistro.rb"
  git -C "\$TAP_DIR" add Casks/maistro.rb
  git -C "\$TAP_DIR" commit -m "maistro $VERSION"
  git -C "\$TAP_DIR" push origin main
EOF
