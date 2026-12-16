# Contributing to mAIstro

Thanks for your interest in contributing to **mAIstro**!

mAIstro is an opinionated, local-first orchestration inbox built around a specific workflow. Keeping the project focused and cohesive is a priority.

## Prerequisites

- **macOS 13+** (Ventura or later — required for the native AppKit + `WKWebView` app and `launchd` integration)
- **[Ghostty](https://ghostty.org)**, **[Rex](https://www.superlogical.com/rex)**, and/or **[cmux](https://cmux.dev)** (used for Live Agents detection, pane/surface focus, and prompt dispatch)
- **[Bun](https://bun.sh)** (runtime, bundler, SQLite driver, and test runner)

## What PRs Are Welcome

- **Welcome directly:** Bug fixes, reliability improvements, macOS / `WKWebView` shell polish, skill/reference fixes, documentation updates, and self-contained community [terminal adapters](docs/terminal-adapters.md) (for Ghostty-based shells or terminals with CLI/IPC/AppleScript APIs — note that maintainer support covers Ghostty, Rex, and `cmux`).
- **Open an issue first:** New features, UI layout changes, new block primitives, or protocol changes. Because mAIstro has a strong product and design direction, please open an issue to discuss the idea before spending time on a PR that may not fit the roadmap.

## Local Development & Verification

After `bun install`, run `bun run dev` and open the printed URL. The command starts a local daemon on a free port, creates a sample screen in a temporary home, and watches `ui/`. Rebuilds go to `dist/dev-ui` and reload the development inbox. Live terminal access (Ghostty, Rex, and `cmux`) is disabled. Press Control-C to stop both processes and move temporary state to Trash.

The normal `build:ui` command below updates the installed inbox if it runs from this checkout.

```bash
# Install dependencies
bun install

# Rebuild the React + Tailwind v4 + shadcn/ui frontend (dist/ui/)
bun run build:ui

# Build the native macOS app shell (dist/mAIstro.app)
bun run build:app

# Type-check the TypeScript codebase
bun run typecheck

# Run the full integration test suite
bun test
```

Before opening a pull request, please ensure `bun run typecheck` and `bun test` pass with no failures, and rebuild `dist/ui/` (`bun run build:ui`) if you touched anything under `ui/`. Keep pull requests small, focused, and easy to review.

## Release maintenance

For user-visible changes, add an entry under Unreleased in [CHANGELOG.md](CHANGELOG.md) or update the current numbered candidate. Check CLI examples, README screenshots, the agent skill and the website against the new behavior.

The optional [changelog](maintainer-skills/maistro-changelog/SKILL.md) and [release](maintainer-skills/maistro-release/SKILL.md) skills are for maintainers. Use `bun run release:check` for a read-only consistency check and `bun run release:notes` to print the current version’s GitHub notes. Follow [distribution](docs/distribution.md) for the separate signing and rollout steps.

Run `bun scripts/install-maintainer-skills.ts` to install one copy of each maintainer skill under `~/.agents/skills` and link it into existing Claude, Gemini and Codex skill directories. Reruns compare the installed copies with the checkout. Review any differences before manually updating the canonical files. Existing customizations are never overwritten.
