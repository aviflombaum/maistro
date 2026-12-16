# Rehearse a Homebrew release

The cask installs the same ad hoc DMG as the direct download. Homebrew owns the CLI link. Use a disposable logged-in Mac for each architecture. Start from a clean snapshot with Homebrew available and no existing mAIstro installation.

## Generate the candidate

Use the release checkout with both tested release images in `dist/`. The generator reads the stable version from `package.json` and checks each disk image for corruption before hashing. Verify the Sparkle signatures separately. Homebrew can flag a missing Developer ID or notarization. Keep normal quarantine checks enabled. The two filenames must be `mAIstro-<version>-arm64.dmg` and `mAIstro-<version>-x64.dmg`. Never replace a published image in place.

```bash
set -eu
bun scripts/cask.ts dist > dist/maistro.rb
ruby -c dist/maistro.rb
```

## Exercise a local tap

Use a directory without spaces for the local fixture. The following changes only the fixture’s URL. Keep the generated GitHub release URL in the candidate.

```bash
images="$(pwd)/dist"
fixture="$(mktemp -d)"
mkdir "$fixture/Casks"
sed 's|https://github.com/aviflombaum/maistro/releases/download/v#{version}|file://'"$images"'|' \
  dist/maistro.rb > "$fixture/Casks/maistro.rb"
git -C "$fixture" init -q
git -C "$fixture" add Casks/maistro.rb
git -C "$fixture" -c user.name=Fixture -c user.email=test@example.invalid commit -qm Fixture
brew tap local/maistro-test "$fixture"
brew trust --cask local/maistro-test/maistro
brew readall --arch=all local/maistro-test
brew install --cask local/maistro-test/maistro
type -a maistro
maistro version
open -a mAIstro
```

Complete first launch. Confirm one CLI, one daemon, a working deep link and a saved inbox item. Run `brew reinstall --cask local/maistro-test/maistro` then reopen and confirm the item remains. Check that an active job blocks removal. After jobs drain, run `brew uninstall --cask local/maistro-test/maistro`. Verify the CLI link and managed service disappear while the ledger survives.

Repeat with the previous version first, then change the fixture to the new version, commit it and run `brew update` followed by `brew upgrade --cask local/maistro-test/maistro`. Repeat after an in-app update and on a snapshot with a legacy shell install. Check for stale CLI links and duplicate services after each transition.

## Publication gate

After approval and GitHub asset publication, place the unmodified candidate in the proposed `aviflombaum/homebrew-tap` checkout as `Casks/maistro.rb`. On a fresh runner, tap that local checkout and run `brew audit --cask --online aviflombaum/tap/maistro` and `brew install --cask aviflombaum/tap/maistro`. Publish the tap only after both architectures pass. See the [Cask Cookbook](https://docs.brew.sh/Cask-Cookbook) for the architecture and binary link conventions.
