# macOS distribution

## Source installer

The website is a separate deployment. To ship a shell-only repair, select the tested commit on main and run the following from a clean checkout. Use the resulting file as `public/install.sh` in maistro-site. Verify staging before updating production. After deployment compare the public bytes and restore the last known-good installer if they differ.

```bash
mkdir -p dist
sed "s/^SOURCE_REVISION=''$/SOURCE_REVISION='$(git rev-parse HEAD)'/" scripts/install.sh > dist/install.sh
bash -n dist/install.sh
curl -fsSL https://maistro.avi.nyc/install.sh | cmp dist/install.sh -
```

## Build and verify

Use a clean checkout on Apple silicon (`arm64`). Run `bun install --frozen-lockfile`, `bun run build:ui`, `bun run build:app --standalone`, `bash scripts/dmg.sh` and `bash scripts/smoke-dmg.sh dist/*.dmg`. Unsigned local dev builds omit `CODESIGN_IDENTITY` (using ad-hoc `--sign -`) and omit Sparkle unless the pinned framework and public key are supplied. CI (`macOS distribution`) exercises this unsigned build and a disposable runner login with the real per-user LaunchAgent on PRs and tags.

## Release a signed & notarized Mac build

Published macOS releases are signed with an Apple **Developer ID Application** certificate (Hardened Runtime with Bun JIT entitlements in `macos/bun-entitlements.plist`, plus inside-out signing of `Sparkle.framework`) and notarized + stapled via Apple's notary service (`xcrun notarytool` + `xcrun stapler`). Gatekeeper accepts published releases without a first-launch override. Ad-hoc signing is used only for unsigned local dev builds and CI verification.

1. Keep the Sparkle signing key in the release Mac’s Keychain under account `dev.maistro.updates`, the Developer ID Application certificate in the login Keychain, and an `xcrun notarytool` Keychain profile (default `avi-notary`). Back keys up securely outside the repository. Never regenerate the Sparkle key for an existing update channel. CI embeds only `macos/SparklePublicKey.txt`.
2. Finalize the changelog through a PR. Check the clean merged revision with `bun scripts/release.ts --tag vX.Y.Z`. Push its annotated version tag (`git tag -a vX.Y.Z -m "vX.Y.Z" && git push origin vX.Y.Z`).
3. On the release Mac, run the dry-run release script:
   ```bash
   bun run release:local vX.Y.Z
   ```
   Supported environment variables: `CODESIGN_IDENTITY` (auto-detects the first `Developer ID Application` identity if unset), `NOTARY_PROFILE` (defaults to `avi-notary`), and `BUILD_NUMBER` (defaults to `max(latest GitHub appcast sparkle:version, 25) + 1`).
   The script builds inside a clean detached git worktree under `.worktrees/release-<version>` at the tag (leaving the main working tree untouched and cleaning up on exit). It installs dependencies, builds the UI, reuses or downloads Sparkle, validates the tag, builds and Developer ID signs `mAIstro.app`, builds and signs the DMG, submits to Apple notarization (`xcrun notarytool submit --wait`), staples and validates the ticket, checks Gatekeeper (`spctl`), runs `scripts/smoke-dmg.sh`, generates `maistro.rb`, `install.sh`, `release-notes.md`, and `SHA256SUMS`, and runs `scripts/sign-release.sh` into `dist/candidate-<version>/`. Do not edit a DMG after verification.
4. Test the candidate in the disposable guest below. For migration, exercise login, source handoff, retained decisions, CLI paths and active-job deferral. Test an upgrade from the previous packaged version when available.
5. Publish the GitHub Release by running the printed `gh release create` command (or re-running with `bun run release:local vX.Y.Z --publish`). Verify the public feed and download hashes afterward. Never replace a published asset.
6. Rehearse the [Homebrew cask](homebrew.md) before promoting `aviflombaum/homebrew-tap` (using the printed tap commands). Roll out the website separately after staging. Check both first launch and updates on supported Macs.

## Recovery

The bundled app keeps the existing per-user LaunchAgent model. It compares the running build, PID and private socket and attempts to restore the old plist on failed registration. A service too old to report job counts must be manually drained and unloaded before migration. Keep source checkouts and existing CLI links until the new install is verified. Use `type -a maistro` to resolve shadowing. Existing authored skills are preserved.

For a bad rollout, stop advertising it and point latest at the previous good release. Quit the app, confirm jobs have drained, unregister the bundled service with its own CLI and replace the app with the compatible previous version. Open the restored copy. Preserve live data. SQLite snapshots and prior plists under the state directory’s backups folder are for deliberate recovery only. Never copy an older database over newer decisions. If the old build cannot use the current schema, ship a forward fix.

## Candidate rehearsal in Tart

On an Apple silicon host with [Tart](https://github.com/openai/tart/blob/main/docs/quick-start.md), keep a clean, powered-off macOS template. Create it from an Apple restore image with `tart create --from-ipsw=latest maistro-clean`, finish Setup Assistant once with `tart run maistro-clean`, then shut it down. A prebuilt vanilla image is an alternative for automated smoke checks. Record the image and OS, verify no developer tools or prior install are present and use a disposable copy for each scenario.

```bash
tart clone maistro-clean maistro-candidate
tart run maistro-candidate
```

Test the package before installing any development tools. Check the version, CLI path, persistent inbox after restart and a real claim with Ghostty, Rex, or cmux. Test a source install and migration in another clone. Never copy a real ledger, personal logins or signing keys to the guest. An unsigned local ad-hoc build can test packaging, while a browser download of the signed and notarized release DMG verifies Gatekeeper accepts it cleanly.

### Verify ledger recovery before release

Run `bash scripts/test-durability.sh dist/mAIstro-1.2.1-arm64.dmg maistro-clean` with the candidate filename and a stopped, disposable-account template that supports automatic login, Remote Login and passwordless shutdown. Set `TART_USER` if the account differs from `admin`. Use a local SSH key or provide the test account password through `SSHPASS` with sshpass installed.

The script clones the template and installs the DMG inside that clone. It records acknowledged screen and job IDs on the host and abruptly stops only the clone, first after setup and again after 100 sequential writes. Each reboot must recover the screen, answer, decision index and queued dispatch with a clean integrity check. Hold the release on any missing acknowledgment. Review median and p95 request times for regressions. The printed evidence directory and stopped clone remain available for inspection. This exercises VM interruption, not physical drive power loss.

## Notes and version checks

Keep the current version in package.json. During preparation use a numbered changelog section marked Unreleased. Finalize its date before tagging. CI checks version metadata, and `scripts/release.ts --tag` rejects a tag that does not match a dated top entry. Use the candidate’s `release-notes.md` for the GitHub release. Sparkle embeds the same entry as HTML. `BUILD_NUMBER` (auto-incremented from the latest GitHub appcast `sparkle:version` in `scripts/release-local.sh`, or supplied explicitly) is the independent increasing build number.
