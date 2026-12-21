# 07 — Settings & Feature Flags (Web + macOS App)

## What We Learned

### 1. Current Configuration Is Fragmented Across 3 Stores with Zero UI
- **`~/.config/maistro/config.json`** (`src/config.ts`): Stores `userName`, `extraSkillDirs`, `port`, `standaloneQA`, `openBehavior`. Read on-demand by `src/daemon.ts` and once at launch by `macos/MaistroApp.swift` (for `port` only). **No HTTP API (`GET/PATCH /api/config`) and no CLI `maistro config` command exist.**
- **SQLite `settings` table** (`src/store.ts:942-964`): Stores only `soundEnabled` (mutated via WS `{ type: "set_sound" }`) and `custom_skill_targets`.
- **Browser `localStorage`**: Stores `maistro:theme`, `maistro:sidebar-sections:v1`, and `maistro:draft:<screenId>`.
  - **Important architectural gotcha:** `mAIstro.app`'s `WKWebView` uses its own `WKWebsiteDataStore`, completely separate from Safari/Chrome `localStorage`! Storing view/feature settings in `localStorage` would cause the macOS app and browser UI to drift out of sync.

### 2. Real Bug Spotted During Audit
- **`userName` is silently dropped in the WebSocket client (`ui/lib/ws.ts:687-700`):** `src/daemon.ts:1121` sends `userName` in `StateBroadcast`, and `ui/app.tsx:279` tries to read it, but `PaletteWsClient.onmessage` constructs `normalized: StateBroadcast` without forwarding `msg.userName` — so the UI always displays `"You"` instead of the configured `userName`.

### 3. Native macOS App (`macos/MaistroApp.swift`) Readiness
- **No `Settings…` (`Cmd+,`) menu item** exists in `buildMainMenu()` (`macos/MaistroApp.swift:952-1035`) or `buildStatusItem()` (`macos/MaistroApp.swift:299-354`).
- **Bridge pattern already exists:** `MaistroApp.swift` already injects a `WKUserScript` setting `document.documentElement.dataset.maistroNative = "1"` and registers `WKScriptMessageHandler`s (`maistroTheme`, `maistroDrag`, `maistroUpdate`).
- **Native-to-Web routing already exists:** `navigate(to:)` (`macos/MaistroApp.swift:671-695`) uses `history.pushState` + `popstate`, which `ui/app.tsx:243-249` already listens to, and `src/daemon.ts:3255-3265` serves the SPA for any non-`/api/` path — so `/settings` works in both browser and `mAIstro.app` immediately.

---

## Recommendations

### 1. Single Source of Truth in `~/.config/maistro/config.json` + Daemon API
Extend `MaistroConfig` (`src/config.ts`) with typed, additive-default `features` and `views` sections so **CLI, Daemon, Browser UI, and `mAIstro.app` all stay 100% in sync**:

```ts
export interface MaistroFeaturesConfig {
  reviewStage: boolean;        // To Review stage + agent review prompt (default: false or true)
  aiReviewDrawer: boolean;     // Cross-model AI Critique drawer on blocks (default: false)
  researchDrawer: boolean;     // Deep Research drawer on blocks (default: false)
  createSkillDrawer: boolean;  // Create Skill drawer on blocks (default: false)
  standaloneQA: boolean;       // Existing flag: allow claude -p / codex exec fallback
  sweepDone: boolean;          // Sweep Done button in sidebar (default: true)
  liveAgents: boolean;         // Live Agents sidebar section & terminal polling (default: true)
}

export interface MaistroViewsConfig {
  hidden: string[];            // Sidebar route keys to hide, e.g. ["starred", "queued", "waiting", "filed", "stale"]
  hideEmptySecondary: boolean; // Auto-hide non-core views when count === 0 (default: true)
  defaultSort: "pending" | "priority" | "newest" | "oldest";
}
```

- **Daemon endpoints (`src/daemon.ts`):**
  - `GET /api/config` → returns `ResolvedMaistroConfig`, `inspectConfigFile()` health, active env overrides (e.g., `MAISTRO_PORT`), and detected terminal adapters (`Ghostty`, `Rex`, `cmux`).
  - `PATCH /api/config` → validates partial patch, calls `saveConfig(patch)`, invalidates `cachedSkillsIndex` if `extraSkillDirs` changed, and calls `broadcastState()` so all open browser tabs and `mAIstro.app` update live.
- **WebSocket broadcast (`src/types.ts` + `ui/lib/ws.ts`):**
  - Include `config` (or `features`, `views`, `openBehavior`, `standaloneQA`, `userName`) in `StateBroadcast` and **fix `ui/lib/ws.ts:687-700`** so `userName` and `config` are forwarded properly.

### 2. Shared Web `/settings` Screen (Works Identically in Browser & `mAIstro.app`)
Add a `{ kind: "settings" }` route at `/settings` accessible from:
- A gear icon (`Settings`) in the Sidebar footer (next to Sound / Theme).
- `CommandPalette` (`⌘K` → "Settings").
- Global keyboard shortcut **`Cmd+,`** in `ui/app.tsx`.

Organize `/settings` into 4 clean sections:
1. **Features (Turn On / Off):** Toggles for `To Review stage`, `AI Critique (ReviewDrawer)`, `Research Drawer`, `Create Skill Drawer`, `Standalone Q&A`, `Sweep Done`, `Live Agents`.
2. **Sidebar & Views:** Checkboxes for each view (`Inbox`, `In Progress`, `Backlog / Deferred`, `To Review`, `Waiting`, `Filed`, `Queued`, `Starred`, `Finished`, `Decisions`, `Stale`, `Archived`) + `"Auto-hide empty secondary views"` toggle + default list sort.
3. **General & Behavior:** `Display Name` (`userName`), `Open Behavior` (`ask` / `always` / `manual`), `Sound Effects` (`soundEnabled`), `Theme` (`dark` / `light`), `Extra Skill Directories`, `Port` (with restart notice).
4. **macOS App** *(shown only when `document.documentElement.dataset.maistroNative === "1"`)*: `Launch at Login` toggle, `Check for Updates…` button, and menu bar quick-links sync.

### 3. Native macOS App Integration (`macos/MaistroApp.swift`)
Avoid building a separate duplicated SwiftUI Settings window — reuse the exact same `/settings` web view with a tiny native bridge:
- Add **`Settings…`** (`keyEquivalent: ","`) to `appMenu` (`buildMainMenu`) and `statusMenu` (`buildStatusItem`), wired to `navigate(to: baseURL + "/settings")` + `showAndFocusWindow()`.
- Add a **`maistroNative` `WKScriptMessageHandler`** (mirroring `maistroUpdate`) so `/settings` can read and toggle `SMAppService.mainApp` (`Launch at Login`) natively.
- Update `buildStatusItem()` so the menu bar view jumps reflect the user's enabled views (e.g., hide `To Review` from the menu bar when `features.reviewStage` is off).
