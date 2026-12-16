# Contributing to mAIstro

Thanks for your interest in contributing to **mAIstro**!

mAIstro is an opinionated, local-first orchestration inbox built around a specific workflow. Keeping the project focused and cohesive is a priority.

## Prerequisites

- **macOS 13+** (Ventura or later — required for the native AppKit + `WKWebView` app and `launchd` integration)
- **[cmux](https://cmux.dev)** (used for Live Agents detection, surface focus, and prompt dispatch)
- **[Bun](https://bun.sh)** (runtime, bundler, SQLite driver, and test runner)

## What PRs Are Welcome

- **Welcome directly:** Bug fixes, reliability improvements, macOS / `WKWebView` shell polish, skill/reference fixes, and documentation updates.
- **Open an issue first:** New features, UI layout changes, new block primitives, or protocol changes. Because mAIstro has a strong product and design direction, please open an issue to discuss the idea before spending time on a PR that may not fit the roadmap.

## Local Development & Verification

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
