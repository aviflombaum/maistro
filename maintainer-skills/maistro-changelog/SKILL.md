---
name: maistro-changelog
description: Reconcile mAIstro changes since a tag, maintain CHANGELOG.md and update user-facing docs, CLI examples and release notes. Use for release audits and documenting merged features.
---

# mAIstro changelog

For a read-only audit, inspect the existing checkout and use read-only GitHub queries. Skip fetches, worktree creation, builds and writes. Print the requested notes and mark missing evidence as unverified.

Run from the aviflombaum/maistro checkout. Establish the requested range with `git fetch origin main --tags`, `git describe --tags --abbrev=0 origin/main`, `gh release list` and `bun run release:check`. Compare package.json, tags and published assets separately. Explain missing releases or a local branch behind main. Use the previous tag when auditing an already tagged version. Respect any requested range.

Read `git log --first-parent --reverse <base>..HEAD` and `git diff --stat <base>..HEAD`, then inspect the relevant implementations, tests and PRs. Include uncommitted changes only when requested. Track each change by PR or commit and user outcome. Combine follow-up fixes into one accurate entry. Reconcile the existing top section before adding bullets. On a repeated run, leave equivalent entries alone. Leave past releases intact.

- Use one `## [Unreleased]` section above the last release for ongoing work. If a numbered candidate already exists, update its `## [X.Y.Z] - Unreleased` section instead. Never claim a publication date based on a merge.
- Group by Added, Changed, Fixed, Security or Removed as needed. State compatibility, migration steps, limitations and recovery in plain language. Include absolute Markdown PR links so notes work outside GitHub. Exclude internal refactors without user impact.
- Compare README and CONTRIBUTING with CLI help, setup flags, defaults, agent skill examples and product screenshots. Inspect docs/distribution.md, docs/homebrew.md and the separate maistro-site checkout for stale public claims. Compare live download bytes without executing them. Make in-scope corrections and flag external or visual changes that need separate work.
- Run the release check, validate affected commands in isolation and inspect the diff. For a numbered candidate, `bun run release:notes` emits the exact Markdown for GitHub. Sparkle embeds the same content during packaging. Do not tag, publish or deploy as part of a changelog pass.

Return the range, docs changed, unresolved differences and verification. Use the maistro-release skill when preparing a version.
