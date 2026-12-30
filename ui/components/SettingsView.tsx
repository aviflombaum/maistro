import { useEffect, useState } from "react";
import {
  Check,
  Eye,
  FolderOpen,
  Laptop,
  RefreshCw,
  Settings,
  Shield,
  Sliders,
  Sparkles,
  Volume2,
  VolumeX,
  Sun,
  Moon,
} from "lucide-react";
import type { UiConfigSnapshot } from "../../src/types.ts";
import { nativeUpdater } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { fetchConfig, updateConfig, type ConfigResponse } from "../lib/ws.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx";

interface SettingsViewProps {
  config: UiConfigSnapshot;
  theme: "dark" | "light";
  soundEnabled: boolean;
  onToggleTheme: () => void;
  onToggleSound: () => void;
  onConfigUpdated: (next: UiConfigSnapshot) => void;
}

const FEATURE_ITEMS: Array<{
  key: keyof UiConfigSnapshot["features"] | "standaloneQA";
  label: string;
  description: string;
}> = [
  {
    key: "reviewStage",
    label: "To Review Stage",
    description:
      "Add a human sign-off stage between In Progress and Done, and ask agents to report via `maistro review` instead of `maistro done`.",
  },
  {
    key: "aiReviewDrawer",
    label: "AI Critique Drawer",
    description: "Show the Cross-Model Critique action on task items (Claude / Codex / Gemini).",
  },
  {
    key: "researchDrawer",
    label: "Deep Research Drawer",
    description: "Show the Deep Research launcher on task items.",
  },
  {
    key: "createSkillDrawer",
    label: "Create Skill Drawer",
    description: "Show the Create Skill scaffolder on task items.",
  },
  {
    key: "standaloneQA",
    label: "Standalone Q&A Fallback",
    description: "Allow spawning read-only `claude -p` or `codex exec` when asking a question with no live agent.",
  },
  {
    key: "sweepDone",
    label: "Sweep Done Button",
    description: "Show the quick Sweep Done housekeeping button in the sidebar.",
  },
  {
    key: "liveAgents",
    label: "Live Agents Section",
    description: "Show running terminal agent sessions (Ghostty / Rex / cmux) in the sidebar.",
  },
  {
    key: "linear",
    label: "Linear Issues",
    description: "Show the Link Linear button and first-class Linear issue / sub-issue pills on tickets.",
  },
];

const VIEW_ITEMS: Array<{ key: string; label: string; core?: boolean; hint: string }> = [
  { key: "inbox", label: "Inbox", core: true, hint: "Active asks and boards waiting for you" },
  { key: "in-progress", label: "In Progress", core: true, hint: "Running & queued agent work" },
  { key: "deferred", label: "Backlog (Deferred)", core: true, hint: "Prioritized deferred screens and punted items" },
  { key: "finished", label: "Finished", core: true, hint: "Completed and answered screens" },
  { key: "decisions", label: "Decisions", core: true, hint: "Searchable log of choices, comments, and notes" },
  { key: "archived", label: "Archived", core: true, hint: "Cold-storage archive" },
  { key: "review", label: "To Review", hint: "Completed by agent, awaiting sign-off (requires To Review Stage)" },
  { key: "queued", label: "Queued", hint: "Separate view for queued jobs (also surfaced in In Progress)" },
  { key: "waiting", label: "Waiting", hint: "Blocked on external input" },
  { key: "filed", label: "Filed", hint: "Done for now — kept for reference" },
  { key: "starred", label: "Starred", hint: "Screens with starred items" },
  { key: "stale", label: "Stale / Superseded", hint: "Superseded or dismissed screens" },
];

type NativeBridge = { postMessage: (msg: unknown) => void };
function getNativeBridge(): NativeBridge | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    webkit?: { messageHandlers?: { maistroNative?: NativeBridge } };
  };
  return w.webkit?.messageHandlers?.maistroNative ?? null;
}

function ToggleRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-foreground">{label}</div>
        {description && (
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
          checked
            ? "border-primary bg-primary"
            : "border-border bg-muted",
        )}
      >
        <span
          className={cn(
            "pointer-events-none block size-3.5 rounded-full bg-background shadow-sm transition-transform",
            checked ? "translate-x-[18px]" : "translate-x-[2px]",
          )}
        />
      </button>
    </div>
  );
}

export function SettingsView({
  config,
  theme,
  soundEnabled,
  onToggleTheme,
  onToggleSound,
  onConfigUpdated,
}: SettingsViewProps) {
  const [meta, setMeta] = useState<ConfigResponse | null>(null);
  const [userNameDraft, setUserNameDraft] = useState(config.userName);
  const [extraDirsDraft, setExtraDirsDraft] = useState(config.extraSkillDirs.join("\n"));
  const [portDraft, setPortDraft] = useState(String(config.port));
  const [linearWorkspaceDraft, setLinearWorkspaceDraft] = useState(config.linearWorkspace ?? "");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [launchAtLogin, setLaunchAtLogin] = useState<boolean | null>(null);

  const isNative =
    typeof document !== "undefined" && document.documentElement.dataset.maistroNative === "1";
  const updater = nativeUpdater();

  useEffect(() => {
    setUserNameDraft(config.userName);
    setExtraDirsDraft(config.extraSkillDirs.join("\n"));
    setPortDraft(String(config.port));
    setLinearWorkspaceDraft(config.linearWorkspace ?? "");
  }, [config.userName, config.extraSkillDirs, config.port, config.linearWorkspace]);

  useEffect(() => {
    let active = true;
    void fetchConfig().then((res) => {
      if (active && res.ok) setMeta(res);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isNative) return;
    const onNativeState = (e: Event) => {
      const detail = (e as CustomEvent<{ launchAtLogin?: boolean }>).detail;
      if (typeof detail?.launchAtLogin === "boolean") {
        setLaunchAtLogin(detail.launchAtLogin);
      }
    };
    window.addEventListener("maistro:native-state", onNativeState);
    try {
      getNativeBridge()?.postMessage({ action: "getState" });
    } catch {}
    return () => window.removeEventListener("maistro:native-state", onNativeState);
  }, [isNative]);

  const flashSaved = (msg = "Saved") => {
    setSavedNotice(msg);
    window.setTimeout(() => setSavedNotice(null), 2000);
  };

  const applyPatch = async (
    patch: Parameters<typeof updateConfig>[0],
    customNotice?: string,
  ) => {
    setSaving(true);
    setError(null);
    const res = await updateConfig(patch);
    setSaving(false);
    if (!res.ok || !res.config) {
      setError(res.error || "Failed to save settings");
      return;
    }
    onConfigUpdated(res.config);
    flashSaved(res.requiresRestart ? "Saved (restart daemon for port change)" : customNotice || "Saved");
  };

  const hiddenSet = new Set(config.views.hidden);

  const handleToggleView = (viewKey: string, visible: boolean) => {
    const next = new Set(config.views.hidden);
    if (visible) {
      next.delete(viewKey);
    } else {
      next.add(viewKey);
    }
    void applyPatch({ views: { hidden: Array.from(next) } });
  };

  const handleSaveGeneral = () => {
    const parsedPort = Number(portDraft.trim());
    const dirs = extraDirsDraft
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    void applyPatch({
      userName: userNameDraft.trim() || "You",
      extraSkillDirs: dirs,
      linearWorkspace: linearWorkspaceDraft.trim(),
      ...(Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
        ? { port: parsedPort }
        : {}),
    });
  };

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border px-6 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
              <Settings className="size-4 text-primary" />
              Settings
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Synced between web and mAIstro.app via{" "}
              <code className="font-mono text-[11px]">{meta?.configPath || "~/.config/maistro/config.json"}</code>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {savedNotice && (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-300">
                <Check className="size-3" />
                {savedNotice}
              </span>
            )}
            {saving && <RefreshCw className="size-3.5 animate-spin text-muted-foreground" />}
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-2xl space-y-8">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
            >
              {error}
            </div>
          )}

          {/* 1. Features */}
          <section className="rounded-xl border border-border bg-card/40 p-5">
            <div className="mb-3 flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">Features</h2>
            </div>
            <p className="mb-3 text-xs text-muted-foreground">
              Turn off workflows you are not using to keep the inbox and task cards clean.
            </p>
            <div className="divide-y divide-border/70">
              {FEATURE_ITEMS.map((item) => {
                const checked =
                  item.key === "standaloneQA"
                    ? config.standaloneQA
                    : config.features[item.key];
                return (
                  <ToggleRow
                    key={item.key}
                    label={item.label}
                    description={item.description}
                    checked={checked}
                    onChange={(next) => {
                      if (item.key === "standaloneQA") {
                        void applyPatch({ standaloneQA: next });
                      } else {
                        void applyPatch({ features: { [item.key]: next } });
                      }
                    }}
                  />
                );
              })}
            </div>
          </section>

          {/* 2. Sidebar & Views */}
          <section className="rounded-xl border border-border bg-card/40 p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Eye className="size-4 text-primary" />
                <h2 className="text-sm font-semibold text-foreground">Sidebar & Views</h2>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() =>
                  void applyPatch(
                    {
                      views: {
                        hidden: ["starred", "queued", "waiting", "filed", "stale"],
                        hideEmptySecondary: true,
                      },
                    },
                    "Reset to default views",
                  )
                }
              >
                Reset defaults
              </Button>
            </div>

            <div className="divide-y divide-border/70">
              <ToggleRow
                label="Auto-hide empty secondary views"
                description="When enabled, non-core views (Queued, Waiting, Filed, Starred, Stale) only appear when they have items."
                checked={config.views.hideEmptySecondary}
                onChange={(next) => void applyPatch({ views: { hideEmptySecondary: next } })}
              />

              <div className="flex items-center justify-between gap-4 py-3">
                <div>
                  <div className="text-[13px] font-medium text-foreground">Default list sort</div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Initial sort order in Inbox and Workspace lists.
                  </p>
                </div>
                <Select
                  value={config.views.defaultSort}
                  onValueChange={(val) =>
                    void applyPatch({
                      views: { defaultSort: val as UiConfigSnapshot["views"]["defaultSort"] },
                    })
                  }
                >
                  <SelectTrigger className="h-8 w-40 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending first</SelectItem>
                    <SelectItem value="priority">Priority (P0–P3)</SelectItem>
                    <SelectItem value="newest">Newest</SelectItem>
                    <SelectItem value="oldest">Oldest</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {VIEW_ITEMS.map((v) => {
                const visible = !hiddenSet.has(v.key);
                const disabled = v.key === "inbox" || (v.key === "review" && !config.features.reviewStage);
                return (
                  <label
                    key={v.key}
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 px-3 py-2.5 transition-colors hover:bg-accent/20",
                      disabled && "cursor-not-allowed opacity-55",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={v.key === "review" ? config.features.reviewStage && visible : visible}
                      disabled={disabled}
                      onChange={(e) => handleToggleView(v.key, e.target.checked)}
                      className="mt-0.5 size-3.5 accent-primary"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <span>{v.label}</span>
                        {v.core && (
                          <Badge variant="outline" className="px-1 py-0 text-[9px] font-normal">
                            Core
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{v.hint}</p>
                    </div>
                  </label>
                );
              })}
            </div>
          </section>

          {/* 3. General & Behavior */}
          <section className="rounded-xl border border-border bg-card/40 p-5">
            <div className="mb-3 flex items-center gap-2">
              <Sliders className="size-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">General & Appearance</h2>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
                <div>
                  <div className="text-[13px] font-medium text-foreground">Appearance & Audio</div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Theme and chime notifications for incoming screens.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={onToggleTheme}>
                    {theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                    {theme === "dark" ? "Light mode" : "Dark mode"}
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={onToggleSound}>
                    {soundEnabled ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
                    {soundEnabled ? "Chimes on" : "Chimes muted"}
                  </Button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 border-b border-border/70 pb-3">
                <div>
                  <div className="text-[13px] font-medium text-foreground">Auto-open behavior</div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    When an agent posts a new screen, should mAIstro focus automatically?
                  </p>
                </div>
                <Select
                  value={config.openBehavior}
                  onValueChange={(val) =>
                    void applyPatch({ openBehavior: val as UiConfigSnapshot["openBehavior"] })
                  }
                >
                  <SelectTrigger className="h-8 w-40 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ask">Asks only</SelectItem>
                    <SelectItem value="always">Always</SelectItem>
                    <SelectItem value="manual">Manual only</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">Display Name</label>
                  <Input
                    value={userNameDraft}
                    onChange={(e) => setUserNameDraft(e.target.value)}
                    placeholder="Your name"
                    className="h-8 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">
                    Daemon Port
                    {meta?.envOverrides?.port && (
                      <span className="ml-1.5 font-mono text-[10px] text-amber-500">
                        (overridden by MAISTRO_PORT={meta.envOverrides.port})
                      </span>
                    )}
                  </label>
                  <Input
                    type="number"
                    value={portDraft}
                    onChange={(e) => setPortDraft(e.target.value)}
                    className="h-8 font-mono text-xs"
                  />
                </div>
              </div>

              {config.features.linear && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">
                    Linear Workspace Slug (optional)
                  </label>
                  <Input
                    value={linearWorkspaceDraft}
                    onChange={(e) => setLinearWorkspaceDraft(e.target.value)}
                    placeholder="acme or https://linear.app/acme"
                    className="h-8 font-mono text-xs"
                  />
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Auto-links bare issue keys like <code className="font-mono">ENG-870</code> to{" "}
                    <code className="font-mono">
                      https://linear.app/{linearWorkspaceDraft.trim() ? linearWorkspaceDraft.trim().replace(/^https?:\/\/linear\.app\//i, "").replace(/\/.*$/, "") : "<slug>"}/issue/ENG-870
                    </code>
                    .
                  </p>
                </div>
              )}

              <div>
                <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <FolderOpen className="size-3.5 text-muted-foreground" />
                  Extra Skill Directories (one per line)
                </label>
                <textarea
                  rows={3}
                  value={extraDirsDraft}
                  onChange={(e) => setExtraDirsDraft(e.target.value)}
                  placeholder="/path/to/custom/skills"
                  className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                {meta?.terminals && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span>Terminals:</span>
                    {(["ghostty", "rex", "cmux"] as const).map((t) => (
                      <Badge
                        key={t}
                        variant="outline"
                        className={cn(
                          "px-1.5 py-0 text-[10px] capitalize",
                          meta.terminals?.[t]
                            ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-300"
                            : "opacity-45",
                        )}
                      >
                        {t}
                      </Badge>
                    ))}
                  </div>
                )}
                <Button type="button" size="sm" onClick={handleSaveGeneral} disabled={saving}>
                  Save General Settings
                </Button>
              </div>
            </div>
          </section>

          {/* 4. Privacy & Diagnostics */}
          <section className="rounded-xl border border-border bg-card/40 p-5">
            <div className="mb-3 flex items-center gap-2">
              <Shield className="size-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">Privacy & Diagnostics</h2>
              {meta?.envOverrides?.telemetryDisabled && (
                <Badge variant="outline" className="text-[10px] text-muted-foreground">
                  Disabled by env
                </Badge>
              )}
            </div>
            <div className="divide-y divide-border/70">
              <ToggleRow
                label="Anonymous Usage & Crash Reports (Opt-In)"
                description="Send anonymous version, OS, and terminal adapter pings to self-hosted Umami (u.wip.dev) and path-scrubbed crash reports to Sentry. Never sends prompts, ticket contents, repo names, or file paths. Override anytime with MAISTRO_NO_TELEMETRY=1 or DO_NOT_TRACK=1."
                checked={config.telemetry && !meta?.envOverrides?.telemetryDisabled}
                disabled={saving || Boolean(meta?.envOverrides?.telemetryDisabled)}
                onChange={(next) => void applyPatch({ telemetry: next })}
              />
            </div>
          </section>

          {/* 5. macOS App */}
          {isNative && (
            <section className="rounded-xl border border-border bg-card/40 p-5">
              <div className="mb-3 flex items-center gap-2">
                <Laptop className="size-4 text-primary" />
                <h2 className="text-sm font-semibold text-foreground">macOS App</h2>
              </div>
              <div className="divide-y divide-border/70">
                <ToggleRow
                  label="Launch at Login (Menu Bar)"
                  description="Start mAIstro.app automatically when you sign in to macOS."
                  checked={Boolean(launchAtLogin)}
                  disabled={launchAtLogin === null}
                  onChange={(next) => {
                    setLaunchAtLogin(next);
                    try {
                      getNativeBridge()?.postMessage({
                        action: "setLaunchAtLogin",
                        enabled: next,
                      });
                    } catch {}
                  }}
                />
                {updater && (
                  <div className="flex items-center justify-between gap-4 py-3">
                    <div>
                      <div className="text-[13px] font-medium text-foreground">App Updates</div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Check Sparkle feed for a newer mAIstro.app release.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => updater.postMessage("check")}
                    >
                      Check for Updates…
                    </Button>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
