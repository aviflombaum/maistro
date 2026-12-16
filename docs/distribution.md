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

Use a clean checkout on each supported CPU. Run `bun install --frozen-lockfile`, `bun run build:ui`, `bun run build:app --standalone`, `bash scripts/dmg.sh` and `bash scripts/smoke-dmg.sh dist/*.dmg`. Local builds omit Sparkle unless the pinned framework and public key are supplied. Keep ad hoc images private. The CI-only installer rehearsal uses a disposable runner login and the real per-user LaunchAgent.

## Prepare a signed candidate

1. Protect release tags and restrict the GitHub **macos-release** environment to trusted release tags and reviewers. Configure variables DEVELOPER_ID, TEAM_ID and SPARKLE_PUBLIC_KEY. Set secrets APPLE_ID, NOTARY_PASSWORD (app-specific), CERTIFICATE_BASE64 (Developer ID Application PKCS#12), CERTIFICATE_PASSWORD and SPARKLE_PRIVATE_KEY. Back up the Sparkle key independently and keep it stable.
2. Bump package.json, merge through CI and tag that exact commit vX.Y.Z. Dispatch **macOS distribution** on that tag. Use a new, increasing workflow run number for each version. Confirm CFBundleVersion exceeds the last release and the two feeds refer to the expected architectures and version. The workflow returns a release-candidate artifact and never publishes.
3. Verify SHA256SUMS. Download through a browser from a private staging location on clean logged-in Macs with Gatekeeper enabled. Test both architectures, macOS 13 and current supported systems. Verify first launch offline without developer tools, permission denial and retry, login restart, deep links, a fresh terminal and a real cmux claim. Run the [local cask rehearsal](homebrew.md). Keep a copy of the previous signed app and service registration.
4. Test a prior signed build with a staging feed override, including skipped releases, invalid signatures, network loss and canceled installation. Confirm update deferral with queued, leased, poked and running jobs, then retry after drain. Check one service PID on HTTP and the private socket, persisted decisions, waiter recovery, user skills, custom port and CLI version. Test a failed switch and subsequent recovery. Do not ship untested CPUs or OS versions.
5. With release approval, stage the exact DMGs, checksums, installer and both appcast files on a draft GitHub release. Verify asset names and hashes, then make it the latest stable release. Sparkle reads appcast-arm64.xml or appcast-x64.xml from the latest release. Promote the cask and website afterward. Never rebuild published assets.

## Recovery

The bundled app keeps the existing per-user LaunchAgent model. It compares the running build, PID and private socket and attempts to restore the old plist on failed registration. A service too old to report job counts must be manually drained and unloaded before migration. Keep source checkouts and existing CLI links until the new install is verified. Use `type -a maistro` to resolve shadowing. Existing authored skills are preserved.

For a bad rollout, stop advertising it and point latest at the previous good release. Quit the app, confirm jobs have drained, unregister the bundled service with its own CLI and replace the app with the compatible previous version. Open the restored copy. Preserve live data. SQLite snapshots and prior plists under the state directory’s backups folder are for deliberate recovery only. Never copy an older database over newer decisions. If the old build cannot use the current schema, ship a forward fix.

## Candidate rehearsal in Tart

On an Apple silicon host with [Tart](https://github.com/openai/tart/blob/main/docs/quick-start.md), keep a clean, powered-off macOS template. Create it from an Apple restore image with `tart create --from-ipsw=latest maistro-clean`, finish Setup Assistant once with `tart run maistro-clean`, then shut it down. A prebuilt vanilla image is an alternative for automated smoke checks. Record the image and OS, verify no developer tools or prior install are present and use a disposable copy for each scenario.

```bash
tart clone maistro-clean maistro-candidate
tart run maistro-candidate
```

Test the package before installing any development tools. Check the version, CLI path, persistent inbox after restart and a real claim with cmux. Test a source install and migration in another clone. Never copy a real ledger, personal logins or signing keys to the guest. A local ad hoc build can test packaging. Only a browser download of the signed and notarized candidate tests the actual Gatekeeper experience.

### Verify ledger recovery before release

Run `bash scripts/test-durability.sh dist/mAIstro-1.2.0-arm64.dmg maistro-clean` with the candidate filename and a stopped, disposable-account template that supports automatic login, Remote Login and passwordless shutdown. Set `TART_USER` if the account differs from `admin`. Use a local SSH key or provide the test account password through `SSHPASS` with sshpass installed.

The script clones the template and installs the DMG inside that clone. It records acknowledged screen and job IDs on the host and abruptly stops only the clone, first after setup and again after 100 sequential writes. Each reboot must recover the screen, answer, decision index and queued dispatch with a clean integrity check. Hold the release on any missing acknowledgment. Review median and p95 request times for regressions. The printed evidence directory and stopped clone remain available for inspection. This exercises VM interruption, not physical drive power loss.

## Notes and version checks

Keep the current version in package.json. During preparation use a numbered changelog section marked Unreleased. Finalize its date before tagging. CI checks version metadata, and the protected job rejects a tag that does not match a dated top entry. Use the artifact’s release-notes.md for the GitHub release. Sparkle embeds the same entry as HTML. The workflow run number is the independent increasing build number.
