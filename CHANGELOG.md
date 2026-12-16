# Changelog

All notable changes to **mAIstro** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-16

### Added
- **3-Pane Triage UI:** Workspace-scoped React 19 + Tailwind v4 + shadcn/ui inbox (`/w/<workspace>/<screenId>`) with 10 structured block primitives (`card`, `task`, `choice`, `checklist`, `flow`, `diff`, `code`, `table`, `metrics`, `compare`), `@pierre/diffs` line-level commenting, Mermaid diagram rendering, inline item Q&A threads, Research / Review / Skill drawers, faceted filtering, priority sorting, and keyboard navigation.
- **Native macOS App & Menu Bar (`mAIstro.app`):** Lightweight AppKit + `WKWebView` shell (`macos/MaistroApp.swift`) with a frameless unified titlebar, live dark/light theme sync, Dock badge counter, `maistro://` deep links, clickable Notification Center routing, and a menu bar `NSStatusItem` with quick-jump views.
- **`cmux` Integration:** Live Agents sidebar polling active `cmux` sessions, 1-click jump to workspace/pane/surface, and prompt dispatch with auto-injected `maistro review` / `maistro done` completion instructions.
- **SQLite Decision Ledger & Stage Pipeline:** Durable WAL-mode SQLite store at `~/.local/state/maistro/palette.db` tracking screens and items through `Inbox → Queued → In Progress → To Review → Waiting / Filed / Done`, with automatic stage promotion, additive artifact and PR attachments, Markdown export, full-text search, and crash-safe `wait` / `get` recovery.
- **Omakase `maistro setup` & `maistro doctor`:** One-command interactive/omakase installer (`Omakase` defaults vs `Configure` customization) managing `~/.config/maistro/config.json`, LaunchAgent (`dev.maistro.daemon`), native app installation, skill symlinks, and environment diagnostics.
- **Bundled Skill & Starter Companion Skills:** Ready-to-use `skill/` definition plus MIT-licensed starter companion skills (`starter-skills/delegate-claude` and `starter-skills/delegate-codex`).
