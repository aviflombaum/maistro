---
name: maistro-release
description: Prepare, rehearse and verify a mAIstro macOS release, including versioning, release PRs, Tart, ad hoc DMGs, Sparkle and Homebrew. Use for release readiness or a requested rollout.
---

# mAIstro release

For a read-only audit, inspect the existing checkout and use read-only GitHub queries. Skip fetches, worktree creation, builds and writes. Print the requested notes and mark missing evidence as unverified.

Run in aviflombaum/maistro. Read docs/distribution.md and docs/homebrew.md before choosing the phase. Default to preparation and a dry run. Obtain explicit authorization for external pushes, tagging, signing and publication that the user has not already authorized. A merged PR alone grants none of those release permissions.

## Prepare

1. Verify a clean current main against origin, last reachable stable tag and GitHub Releases. Inspect existing release branches, PRs, tags, artifacts and the live installer before retrying. Resume the same candidate if appropriate. Never move a tag or replace published assets.
2. Use maistro-changelog to reconcile the delta. Choose patch for compatible fixes, minor for compatible features or major for breaking changes. Explain compatibility and migration. Work in an isolated release worktree.
3. Set package.json version, core skill version and heading together. Promote the Unreleased section to `## [X.Y.Z] - Unreleased`. Use a real date only for release finalization. Review lockfile metadata without upgrading dependencies. Check CLI, UI, Swift bundle and daemon all consume the canonical version.
4. Run `bun install --frozen-lockfile`, `bun run release:check`, `bun run release:notes`, typecheck, UI build, native build and full tests. Follow the local rehearsal in docs/distribution.md. Inspect the reviewed notes, build identity, migration and rollback evidence. Dry runs stop before external changes.
5. Prepare a release PR with the delta, verification, open gates and explicit publication status. Require Linux and macOS CI plus Apple silicon (`arm64`) distribution checks. Verify the merged SHA and rerun checks if it changed. Keep the user's working installation intact. Test the candidate on a disposable Tart clone before promoting.

## Release only within approval

Finalize the date through review. Verify a clean exact main checkout and `bun scripts/release.ts --tag vX.Y.Z`. Confirm the tag is unused, then create and push the approved annotated tag. The tag starts macOS distribution. Verify the exact tag SHA, Apple silicon tests and increasing CFBundleVersion. Use the ad hoc binary from release-candidate. Run scripts/sign-release.sh with the release Mac’s Sparkle Keychain account as described in docs/distribution.md. Verify the update signature, hashes, URL, service ownership and VM recovery. Disclose the first-launch warning and test Gatekeeper with a browser download. Never substitute a rehearsal image or expose the private key to CI.

Use release-notes.md from the candidate as GitHub release notes. Verify the approved public download hashes, Sparkle appcasts and previous-version upgrade, generated cask and tap install, README and public installer pin against the release. Distinguish a missing channel from a failed check. Stop on partial publication and follow docs/distribution.md recovery. Report exact versions, URLs and remaining gates in mAIstro.
