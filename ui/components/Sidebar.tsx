import {
  Activity,
  Archive,
  Bell,
  BookCheck,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerUpRight,
  Eye,
  FolderCheck,
  Hash,
  Hourglass,
  Inbox,
  Info,
  Layers,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Tag,
  Terminal,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { LiveAgentSession, NotificationEvent, UiConfigSnapshot, WorkspaceSummary } from "../../src/types.ts";
import { formatRelativeTime, isModifiedClick, nativeUpdater } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { focusCmuxTarget, type WsConnectionStatus } from "../lib/ws.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { MaistroLogo } from "./MaistroLogo.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { Separator } from "./ui/separator.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

export type SidebarRouteKey = "inbox" | "starred" | "in-progress" | "queued" | "review" | "waiting" | "filed" | "deferred" | "finished" | "decisions" | "settings" | "stale" | "archived" | "workspace" | "agent";

type SidebarSectionKey = "views" | "liveAgents" | "workspaces" | "tags";
type SidebarSectionsState = Record<SidebarSectionKey, boolean>;

const SIDEBAR_SECTIONS_STORAGE_KEY = "maistro:sidebar-sections:v1";
const DEFAULT_SECTIONS_STATE: SidebarSectionsState = {
  views: true,
  liveAgents: true,
  workspaces: true,
  tags: true,
};

function loadSectionsState(): SidebarSectionsState {
  try {
    const raw = localStorage.getItem(SIDEBAR_SECTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_SECTIONS_STATE;
    const parsed = JSON.parse(raw) as Partial<Record<SidebarSectionKey, unknown>>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_SECTIONS_STATE;
    return {
      views: typeof parsed.views === "boolean" ? parsed.views : true,
      liveAgents: typeof parsed.liveAgents === "boolean" ? parsed.liveAgents : true,
      workspaces: typeof parsed.workspaces === "boolean" ? parsed.workspaces : true,
      tags: typeof parsed.tags === "boolean" ? parsed.tags : true,
    };
  } catch {
    return DEFAULT_SECTIONS_STATE;
  }
}

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  activeView: SidebarRouteKey;
  activeWorkspace?: string;
  activeAgentSessionId?: string;
  activeTag: string | null;
  onSelectTag: (tag: string | null) => void;
  workspaces: WorkspaceSummary[];
  liveAgents: LiveAgentSession[];
  notifications: NotificationEvent[];
  onDismissNotification: (id: string) => void;
  onClearNotifications: () => void;
  tagCounts: Array<{ tag: string; count: number }>;
  totalPendingCount: number;
  starredCount: number;
  inProgressCount: number;
  queuedCount: number;
  toReviewCount: number;
  waitingCount: number;
  filedCount: number;
  deferredCount: number;
  finishedCount: number;
  staleCount: number;
  archivedCount: number;
  version: string;
  config?: UiConfigSnapshot;
  theme: "dark" | "light";
  soundEnabled: boolean;
  wsStatus: WsConnectionStatus;
  onToggleTheme: () => void;
  onToggleSound: () => void;
  onOpenCommand: () => void;
  onOpenNewTicket: () => void;
  onOpenSweepDone: () => void;
  onNavigate: (path: string) => void;
}

export function Sidebar({
  collapsed,
  onToggleCollapse,
  activeView,
  activeWorkspace,
  activeAgentSessionId,
  activeTag,
  onSelectTag,
  workspaces,
  liveAgents,
  notifications,
  onDismissNotification,
  onClearNotifications,
  tagCounts,
  totalPendingCount,
  starredCount,
  inProgressCount,
  queuedCount,
  toReviewCount,
  waitingCount,
  filedCount,
  deferredCount,
  finishedCount,
  staleCount,
  archivedCount,
  version,
  config,
  theme,
  soundEnabled,
  wsStatus,
  onToggleTheme,
  onToggleSound,
  onOpenCommand,
  onOpenNewTicket,
  onOpenSweepDone,
  onNavigate,
}: SidebarProps) {
  const [sectionsOpen, setSectionsOpen] = useState<SidebarSectionsState>(loadSectionsState);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_SECTIONS_STORAGE_KEY, JSON.stringify(sectionsOpen));
    } catch {
      // Ignore storage errors
    }
  }, [sectionsOpen]);

  const toggleSection = (key: SidebarSectionKey) => {
    setSectionsOpen((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const workspacePendingCount = workspaces.reduce((sum, ws) => sum + ws.pendingCount, 0);

  const handleLink = (href: string) => (e: React.MouseEvent) => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    onSelectTag(null);
    onNavigate(href);
  };

  const wsDotClass =
    wsStatus === "connected"
      ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.65)]"
      : wsStatus === "connecting"
        ? "bg-amber-400 animate-pulse"
        : "bg-rose-500";

  const hiddenViews = new Set(config?.views.hidden ?? []);
  const hideEmptySecondary = config?.views.hideEmptySecondary ?? true;
  const reviewStageEnabled = config?.features.reviewStage ?? true;
  const sweepDoneEnabled = config?.features.sweepDone ?? true;
  const liveAgentsEnabled = config?.features.liveAgents ?? true;

  const SECONDARY_VIEWS = new Set(["starred", "queued", "review", "waiting", "filed", "stale"]);
  const showView = (key: string, count: number): boolean => {
    if (key === "inbox") return true;
    if (key === "review" && !reviewStageEnabled) return false;
    if (activeView === key) return true;
    if (hiddenViews.has(key)) return false;
    if (hideEmptySecondary && SECONDARY_VIEWS.has(key) && count === 0) return false;
    return true;
  };

  if (collapsed) {
    return (
      <aside className="flex h-full w-12 shrink-0 flex-col items-center justify-between border-r border-border bg-sidebar py-2.5 text-sidebar-foreground">
        <div className="flex flex-col items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={onToggleCollapse} aria-label="Expand sidebar">
                <PanelLeftOpen className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Expand sidebar</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={onOpenCommand} aria-label="Search (Cmd+K)">
                <Search className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Search (⌘K)</TooltipContent>
          </Tooltip>

          <Separator className="my-1 w-6" />

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/inbox"
                onClick={handleLink("/inbox")}
                className={cn(
                  "relative flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "inbox" && "bg-accent text-accent-foreground",
                )}
              >
                <Inbox className="size-4" />
                {totalPendingCount > 0 && (
                  <span className="absolute right-1 top-1 size-2 rounded-full bg-amber-400" />
                )}
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Inbox ({totalPendingCount} pending)</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/starred"
                onClick={handleLink("/starred")}
                className={cn(
                  "relative flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "starred" && "bg-accent text-accent-foreground",
                )}
              >
                <Star className={cn("size-4", starredCount > 0 && "text-amber-400")} />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Starred ({starredCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/in-progress"
                onClick={handleLink("/in-progress")}
                className={cn(
                  "relative flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "in-progress" && "bg-accent text-accent-foreground",
                )}
              >
                <Activity className="size-4" />
                {inProgressCount > 0 && (
                  <span className="absolute right-1 top-1 size-2 rounded-full bg-indigo-500 animate-pulse" />
                )}
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">In Progress ({inProgressCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/queued"
                onClick={handleLink("/queued")}
                className={cn(
                  "relative flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "queued" && "bg-accent text-accent-foreground",
                )}
              >
                <Clock className="size-4" />
                {queuedCount > 0 && (
                  <span className="absolute right-1 top-1 size-2 rounded-full bg-amber-500" />
                )}
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Queued ({queuedCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/review"
                onClick={handleLink("/review")}
                className={cn(
                  "relative flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "review" && "bg-accent text-accent-foreground",
                )}
              >
                <Eye className="size-4" />
                {toReviewCount > 0 && (
                  <span className="absolute right-1 top-1 size-2 rounded-full bg-purple-500" />
                )}
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">To Review ({toReviewCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/waiting"
                onClick={handleLink("/waiting")}
                className={cn(
                  "relative flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "waiting" && "bg-accent text-accent-foreground",
                )}
              >
                <Hourglass className="size-4" />
                {waitingCount > 0 && (
                  <span className="absolute right-1 top-1 size-2 rounded-full bg-orange-400" />
                )}
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Waiting ({waitingCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/filed"
                onClick={handleLink("/filed")}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "filed" && "bg-accent text-accent-foreground",
                )}
              >
                <FolderCheck className="size-4" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Filed ({filedCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/deferred"
                onClick={handleLink("/deferred")}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "deferred" && "bg-accent text-accent-foreground",
                )}
              >
                <CornerUpRight className="size-4" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Deferred ({deferredCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/finished"
                onClick={handleLink("/finished")}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "finished" && "bg-accent text-accent-foreground",
                )}
              >
                <CheckCircle2 className="size-4" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Finished ({finishedCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/decisions"
                onClick={handleLink("/decisions")}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "decisions" && "bg-accent text-accent-foreground",
                )}
              >
                <BookCheck className="size-4" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Decisions</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/stale"
                onClick={handleLink("/stale")}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "stale" && "bg-accent text-accent-foreground",
                )}
              >
                <Layers className="size-4" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Stale / Superseded ({staleCount})</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/archived"
                onClick={handleLink("/archived")}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "archived" && "bg-accent text-accent-foreground",
                )}
              >
                <Archive className="size-4" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Archived ({archivedCount})</TooltipContent>
          </Tooltip>
        </div>

        <div className="flex flex-col items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={onOpenSweepDone} aria-label="Sweep Done">
                <CheckCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Sweep Done</TooltipContent>
          </Tooltip>
          <NotificationsPopover
            notifications={notifications}
            onNavigate={onNavigate}
            onDismiss={onDismissNotification}
            onClearAll={onClearNotifications}
            compact
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={onToggleSound} aria-label="Toggle sound">
                {soundEnabled ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5 text-muted-foreground" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{soundEnabled ? "Sound on" : "Sound muted"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={onToggleTheme} aria-label="Toggle theme">
                {theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Switch to {theme === "dark" ? "light" : "dark"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <a
                href="/settings"
                onClick={handleLink("/settings")}
                aria-label="Settings"
                className={cn(
                  "flex size-7 items-center justify-center rounded-md transition-colors hover:bg-accent",
                  activeView === "settings" && "bg-accent text-accent-foreground",
                )}
              >
                <Settings className="size-3.5" />
              </a>
            </TooltipTrigger>
            <TooltipContent side="right">Settings (⌘,)</TooltipContent>
          </Tooltip>
          <VersionPopover version={version} compact />
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={cn("my-1 size-2 rounded-full", wsDotClass)} />
            </TooltipTrigger>
            <TooltipContent side="right">WebSocket: {wsStatus}</TooltipContent>
          </Tooltip>
        </div>
      </aside>
    );
  }

  return (
    <aside className="flex h-full w-[232px] shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground">
      {/* Brand header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <a
            href="/inbox"
            onClick={handleLink("/inbox")}
            className="flex items-center gap-2 min-w-0 group"
          >
            <MaistroLogo className="size-6 shrink-0" />
            <span className="truncate text-sm font-semibold tracking-tight text-foreground">
              m<span className="text-primary">AI</span>stro
            </span>
          </a>
          <VersionPopover version={version} />
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onToggleCollapse}
          aria-label="Collapse sidebar"
          className="text-muted-foreground hover:text-foreground"
        >
          <PanelLeftClose className="size-3.5" />
        </Button>
      </div>

      {/* Command search + New Ticket trigger */}
      <div className="flex items-center gap-1.5 p-2.5 pb-1.5">
        <button
          type="button"
          onClick={onOpenCommand}
          className="flex h-8 flex-1 items-center justify-between rounded-md border border-border bg-background/60 px-2.5 text-xs text-muted-foreground transition-colors cursor-pointer hover:bg-accent/60 hover:text-foreground"
        >
          <span className="flex items-center gap-2">
            <Search className="size-3.5" />
            <span>Quick jump…</span>
          </span>
          <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            ⌘K
          </kbd>
        </button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="h-8 w-8 shrink-0"
              onClick={onOpenNewTicket}
              aria-label="New Ticket (⌘N)"
            >
              <Plus className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>New Ticket / To-Do (⌘N)</TooltipContent>
        </Tooltip>
      </div>

      {/* Scrollable nav */}
      <nav className="flex-1 overflow-y-auto px-2 py-2 space-y-4">
        {/* Views */}
        <div className="space-y-0.5">
          <SidebarSectionHeader
            label="Views"
            open={sectionsOpen.views}
            onToggle={() => toggleSection("views")}
            trailing={
              !sectionsOpen.views && (totalPendingCount > 0 || inProgressCount > 0 || toReviewCount > 0) ? (
                <>
                  {totalPendingCount > 0 && (
                    <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 px-1 py-0 text-[10px]">
                      <Zap className="size-2.5 fill-current" />
                      {totalPendingCount}
                    </Badge>
                  )}
                  {inProgressCount > 0 && (
                    <Badge className="bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30 px-1 py-0 text-[10px]">
                      <span className="size-1.5 rounded-full bg-indigo-500 animate-pulse" />
                      {inProgressCount}
                    </Badge>
                  )}
                  {toReviewCount > 0 && (
                    <Badge className="bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30 px-1 py-0 text-[10px]">
                      {toReviewCount}
                    </Badge>
                  )}
                </>
              ) : null
            }
          />
          {sectionsOpen.views && (
            <>
              <NavRow
                href="/inbox"
                active={activeView === "inbox" && !activeTag}
                icon={<Inbox className="size-3.5" />}
                label="Inbox"
                onClick={handleLink("/inbox")}
                trailing={
                  totalPendingCount > 0 ? (
                    <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 px-1.5 py-0 text-[10px]">
                      <Zap className="size-2.5 fill-current" />
                      {totalPendingCount}
                    </Badge>
                  ) : null
                }
              />
              {showView("starred", starredCount) && (
                <NavRow
                  href="/starred"
                  active={activeView === "starred"}
                  icon={<Star className={cn("size-3.5", starredCount > 0 && "fill-amber-400 text-amber-400")} />}
                  label="Starred"
                  onClick={handleLink("/starred")}
                  trailing={
                    starredCount > 0 ? (
                      <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400">
                        {starredCount}
                      </span>
                    ) : null
                  }
                />
              )}
              {showView("in-progress", inProgressCount) && (
                <NavRow
                  href="/in-progress"
                  active={activeView === "in-progress"}
                  icon={<Activity className="size-3.5" />}
                  label="In Progress"
                  onClick={handleLink("/in-progress")}
                  trailing={
                    inProgressCount > 0 ? (
                      <Badge className="bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30 px-1.5 py-0 text-[10px]">
                        <span className="size-1.5 rounded-full bg-indigo-500 animate-pulse" />
                        {inProgressCount}
                      </Badge>
                    ) : null
                  }
                />
              )}
              {showView("queued", queuedCount) && (
                <NavRow
                  href="/queued"
                  active={activeView === "queued"}
                  icon={<Clock className="size-3.5" />}
                  label="Queued"
                  onClick={handleLink("/queued")}
                  trailing={
                    queuedCount > 0 ? (
                      <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 px-1.5 py-0 text-[10px]">
                        {queuedCount}
                      </Badge>
                    ) : null
                  }
                />
              )}
              {showView("review", toReviewCount) && (
                <NavRow
                  href="/review"
                  active={activeView === "review"}
                  icon={<Eye className="size-3.5" />}
                  label="To Review"
                  onClick={handleLink("/review")}
                  trailing={
                    toReviewCount > 0 ? (
                      <Badge className="bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30 px-1.5 py-0 text-[10px]">
                        {toReviewCount}
                      </Badge>
                    ) : null
                  }
                />
              )}
              {showView("waiting", waitingCount) && (
                <NavRow
                  href="/waiting"
                  active={activeView === "waiting"}
                  icon={<Hourglass className="size-3.5" />}
                  label="Waiting"
                  onClick={handleLink("/waiting")}
                  trailing={
                    waitingCount > 0 ? (
                      <Badge className="bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30 px-1.5 py-0 text-[10px]">
                        {waitingCount}
                      </Badge>
                    ) : null
                  }
                />
              )}
              {showView("filed", filedCount) && (
                <NavRow
                  href="/filed"
                  active={activeView === "filed"}
                  icon={<FolderCheck className="size-3.5" />}
                  label="Filed"
                  onClick={handleLink("/filed")}
                  trailing={
                    filedCount > 0 ? (
                      <span className="font-mono text-[11px] text-teal-600 dark:text-teal-400">
                        {filedCount}
                      </span>
                    ) : null
                  }
                />
              )}
              {showView("deferred", deferredCount) && (
                <NavRow
                  href="/deferred"
                  active={activeView === "deferred"}
                  icon={<CornerUpRight className="size-3.5" />}
                  label="Backlog"
                  onClick={handleLink("/deferred")}
                  trailing={
                    deferredCount > 0 ? (
                      <span className="font-mono text-[11px] text-indigo-600 dark:text-indigo-400">
                        {deferredCount}
                      </span>
                    ) : null
                  }
                />
              )}
              {showView("finished", finishedCount) && (
                <NavRow
                  href="/finished"
                  active={activeView === "finished"}
                  icon={<CheckCircle2 className="size-3.5" />}
                  label="Finished"
                  onClick={handleLink("/finished")}
                  trailing={
                    finishedCount > 0 ? (
                      <span className="font-mono text-[11px] text-muted-foreground">{finishedCount}</span>
                    ) : null
                  }
                />
              )}
              {showView("decisions", 1) && (
                <NavRow
                  href="/decisions"
                  active={activeView === "decisions"}
                  icon={<BookCheck className="size-3.5" />}
                  label="Decisions"
                  onClick={handleLink("/decisions")}
                />
              )}
              {showView("stale", staleCount) && (
                <NavRow
                  href="/stale"
                  active={activeView === "stale"}
                  icon={<Layers className="size-3.5" />}
                  label="Stale / Superseded"
                  onClick={handleLink("/stale")}
                  trailing={
                    staleCount > 0 ? (
                      <span className="font-mono text-[11px] text-muted-foreground">{staleCount}</span>
                    ) : null
                  }
                />
              )}
              {showView("archived", archivedCount) && (
                <NavRow
                  href="/archived"
                  active={activeView === "archived"}
                  icon={<Archive className="size-3.5" />}
                  label="Archived"
                  onClick={handleLink("/archived")}
                  trailing={
                    archivedCount > 0 ? (
                      <span className="font-mono text-[11px] text-muted-foreground">{archivedCount}</span>
                    ) : null
                  }
                />
              )}
            </>
          )}
        </div>

        {/* Live cmux Agents */}
        {liveAgentsEnabled && liveAgents.length > 0 && (
          <div className="space-y-0.5">
            <SidebarSectionHeader
              label="Live Agents"
              open={sectionsOpen.liveAgents}
              onToggle={() => toggleSection("liveAgents")}
              trailing={
                <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                  {liveAgents.length}
                </span>
              }
            />
            {sectionsOpen.liveAgents && liveAgents.map((agent) => {
              const href = `/agent/${encodeURIComponent(agent.sessionId)}`;
              const isActive = activeView === "agent" && activeAgentSessionId === agent.sessionId;
              const provider = agent.provider ?? "cmux";
              const providerLabel =
                provider === "ghostty" ? "Ghostty" : provider === "rex" ? "Rex" : "cmux";
              const dotClass =
                agent.lifecycle === "waiting"
                  ? "bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.7)]"
                  : agent.lifecycle === "working"
                    ? "bg-emerald-400 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.85)]"
                    : agent.selected
                      ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]"
                      : "bg-emerald-500/70";
              return (
                <div
                  key={`${provider}:${agent.workspaceId}:${agent.surfaceId || agent.sessionId}`}
                  className={cn(
                    "group flex items-center justify-between gap-1 rounded-md pr-1 text-xs transition-colors",
                    isActive
                      ? "bg-accent text-accent-foreground font-medium"
                      : "hover:bg-accent/60",
                  )}
                >
                  <a
                    href={href}
                    onClick={handleLink(href)}
                    className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                    title={`Filter to ${agent.workspaceName} (${agent.displayName} via ${providerLabel})${agent.cwd ? ` · ${agent.cwd}` : ""}`}
                  >
                    <span className={cn("size-2 shrink-0 rounded-full", dotClass)} />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">
                      {agent.workspaceName}
                    </span>
                    <span className="shrink-0 rounded bg-muted px-1 py-0 font-mono text-[9.5px] text-muted-foreground">
                      {agent.agent}
                    </span>
                  </a>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void focusCmuxTarget(agent.workspaceId, agent.surfaceId, provider);
                        }}
                        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-60 transition-all hover:bg-primary/15 hover:text-primary group-hover:opacity-100 cursor-pointer"
                        aria-label={`Jump to ${providerLabel} ${agent.workspaceName}`}
                      >
                        <Terminal className="size-3" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right">
                      Jump to {providerLabel}: {agent.workspaceName}
                    </TooltipContent>
                  </Tooltip>
                </div>
              );
            })}
          </div>
        )}

        {/* Workspaces */}
        <div className="space-y-0.5">
          <SidebarSectionHeader
            label="Workspaces"
            open={sectionsOpen.workspaces}
            onToggle={() => toggleSection("workspaces")}
            trailing={
              <>
                {!sectionsOpen.workspaces && workspacePendingCount > 0 && (
                  <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 px-1 py-0 text-[10px]">
                    ⚡{workspacePendingCount}
                  </Badge>
                )}
                <span className="font-mono text-[10px] text-muted-foreground/70">
                  {workspaces.length}
                </span>
              </>
            }
          />
          {sectionsOpen.workspaces && (workspaces.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
              No workspaces yet
            </div>
          ) : (
            workspaces.map((ws) => {
              const href = `/w/${encodeURIComponent(ws.slug)}`;
              const isCurrent = activeView === "workspace" && activeWorkspace === ws.slug;
              return (
                <NavRow
                  key={ws.slug}
                  href={href}
                  active={isCurrent}
                  icon={<Hash className="size-3.5 opacity-70" />}
                  label={ws.slug}
                  mono
                  onClick={handleLink(href)}
                  trailing={
                    <span className="flex items-center gap-1.5">
                      {ws.pendingCount > 0 && (
                        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 px-1 py-0 text-[10px]">
                          ⚡{ws.pendingCount}
                        </Badge>
                      )}
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {ws.screenCount}
                      </span>
                    </span>
                  }
                />
              );
            })
          ))}
        </div>

        {/* Tags */}
        {tagCounts.length > 0 && (
          <div className="space-y-0.5">
            <div className="flex items-center justify-between gap-1">
              <div className="min-w-0 flex-1">
                <SidebarSectionHeader
                  label="Tags"
                  open={sectionsOpen.tags}
                  onToggle={() => toggleSection("tags")}
                  trailing={
                    <>
                      {!sectionsOpen.tags && activeTag && (
                        <Badge className="bg-primary/12 text-primary border-primary/25 px-1 py-0 text-[10px]">
                          {activeTag}
                        </Badge>
                      )}
                      <span className="font-mono text-[10px] text-muted-foreground/70">
                        {tagCounts.length}
                      </span>
                    </>
                  }
                />
              </div>
              {activeTag && (
                <button
                  type="button"
                  onClick={() => onSelectTag(null)}
                  className="shrink-0 pr-2 pb-1 text-[10px] text-primary hover:underline cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
            {sectionsOpen.tags &&
              tagCounts.map(({ tag, count }) => {
                const selected = activeTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      if (activeView === "decisions") {
                        onNavigate("/inbox");
                      }
                      onSelectTag(selected ? null : tag);
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer hover:bg-accent/70 hover:text-accent-foreground",
                      selected && "bg-accent font-medium text-accent-foreground",
                    )}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Tag className="size-3 shrink-0 text-muted-foreground" />
                      <span className="truncate">{tag}</span>
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">{count}</span>
                  </button>
                );
              })}
          </div>
        )}
      </nav>

      {/* Sweep Done quick action bar above footer */}
      {sweepDoneEnabled && (
        <div className="shrink-0 border-t border-border/70 px-2.5 py-2">
          <button
            type="button"
            onClick={onOpenSweepDone}
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-border/80 bg-background/80 px-2.5 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-300 cursor-pointer"
          >
            <CheckCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Sweep Done</span>
          </button>
        </div>
      )}

      {/* Footer controls */}
      <div className="flex h-11 shrink-0 items-center justify-between border-t border-border px-2.5">
        <div className="flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", wsDotClass)} />
          <span className="text-[11px] text-muted-foreground capitalize">{wsStatus}</span>
        </div>

        <div className="flex items-center gap-0.5">
          <NotificationsPopover
            notifications={notifications}
            onNavigate={onNavigate}
            onDismiss={onDismissNotification}
            onClearAll={onClearNotifications}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={onToggleSound}
                aria-label={soundEnabled ? "Mute chimes" : "Unmute chimes"}
              >
                {soundEnabled ? (
                  <Volume2 className="size-3.5" />
                ) : (
                  <VolumeX className="size-3.5 text-muted-foreground" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{soundEnabled ? "Chimes on" : "Chimes muted"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={onToggleTheme}
                aria-label="Toggle theme"
              >
                {theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>Switch to {theme === "dark" ? "light" : "dark"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={activeView === "settings" ? "secondary" : "ghost"}
                size="icon-xs"
                onClick={() => onNavigate("/settings")}
                aria-label="Settings"
              >
                <Settings className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Settings (⌘,)</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </aside>
  );
}

function VersionPopover({ version, compact = false }: { version: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const updater = nativeUpdater();
  const nativeShell = typeof document !== "undefined" && document.documentElement.dataset.maistroNative === "1";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            {compact ? (
              <Button variant="ghost" size="icon-sm" aria-label={`mAIstro v${version}, version and updates`}>
                <Info className="size-3.5" />
              </Button>
            ) : (
              <button
                type="button"
                aria-label={`mAIstro v${version}, version and updates`}
                className="shrink-0 cursor-pointer rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent data-[state=open]:text-foreground"
              >
                v{version}
              </button>
            )}
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side={compact ? "right" : "bottom"}>
          {compact ? `mAIstro v${version}` : "Version and updates"}
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        side={compact ? "right" : "bottom"}
        align={compact ? "end" : "start"}
        sideOffset={8}
        className="w-64 p-0 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <span className="text-xs font-semibold text-foreground">
            m<span className="text-primary">AI</span>stro
          </span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            v{version}
          </span>
        </div>
        {updater ? (
          <div className="p-2.5">
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => {
                updater.postMessage({});
                setOpen(false);
              }}
            >
              <RefreshCw className="size-3.5" />
              Check for Updates…
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 px-3 py-2.5 text-[11px] text-muted-foreground">
            <span className="font-semibold text-foreground">Check for updates</span>
            <div className="flex flex-col gap-1">
              <span>Source install: update the checkout, then run</span>
              <code className="rounded border border-border bg-muted px-1.5 py-1 font-mono text-[10px] text-foreground select-all">
                maistro upgrade
              </code>
            </div>
            <div className="flex flex-col gap-1">
              <span>Homebrew cask</span>
              <code className="rounded border border-border bg-muted px-1.5 py-1 font-mono text-[10px] text-foreground select-all">
                brew upgrade --cask maistro
              </code>
            </div>
            {!nativeShell && (
              <span>Downloaded Mac app: choose Check for Updates… in the mAIstro menu.</span>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function NotificationsPopover({
  notifications,
  onNavigate,
  onDismiss,
  onClearAll,
  compact = false,
}: {
  notifications: NotificationEvent[];
  onNavigate: (path: string) => void;
  onDismiss: (id: string) => void;
  onClearAll: () => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const count = notifications.length;

  const dotClass = (kind: NotificationEvent["kind"]) => {
    switch (kind) {
      case "created":
        return "bg-amber-500";
      case "review":
        return "bg-purple-500";
      case "done":
        return "bg-emerald-500";
      case "failed":
        return "bg-rose-500";
      case "reply":
        return "bg-sky-500";
      default:
        return "bg-muted-foreground";
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size={compact ? "icon-sm" : "icon-xs"}
              className="relative"
              aria-label={`Notifications (${count})`}
            >
              <Bell className={cn("size-3.5", count > 0 && "text-foreground")} />
              {count > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex min-w-[14px] h-[14px] items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[9px] font-bold leading-none text-white shadow-xs">
                  {count > 99 ? "99+" : count}
                </span>
              )}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side={compact ? "right" : "top"}>
          Notifications {count > 0 ? `(${count})` : ""}
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        side={compact ? "right" : "top"}
        align={compact ? "end" : "start"}
        sideOffset={8}
        className="w-80 p-0 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Bell className="size-3.5 text-muted-foreground" />
            Notifications
            {count > 0 && (
              <span className="rounded bg-muted px-1.5 py-0 font-mono text-[10px] font-normal text-muted-foreground">
                {count}
              </span>
            )}
          </span>
          {count > 0 && (
            <button
              type="button"
              onClick={onClearAll}
              className="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
            >
              Clear all
            </button>
          )}
        </div>

        {count === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            No recent agent notifications
          </div>
        ) : (
          <div className="max-h-80 divide-y divide-border/60 overflow-y-auto">
            {notifications.map((n) => {
              const href = `/w/${encodeURIComponent(n.workspace)}/${encodeURIComponent(n.screenId)}`;
              return (
                <div
                  key={n.id}
                  className="group/notif flex items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/50"
                >
                  <a
                    href={href}
                    onClick={(e) => {
                      if (isModifiedClick(e)) return;
                      e.preventDefault();
                      onNavigate(href);
                      setOpen(false);
                    }}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  >
                    <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", dotClass(n.kind))} />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">
                          {n.title}
                        </span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {formatRelativeTime(n.createdAt)}
                        </span>
                      </div>
                      <p className="line-clamp-2 text-[11px] text-muted-foreground">{n.message}</p>
                      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground/80">
                        <span className="font-mono">#{n.workspace}</span>
                        {n.author && (
                          <>
                            <span>·</span>
                            <span>{n.author}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </a>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDismiss(n.id);
                    }}
                    aria-label="Dismiss notification"
                    className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-60 transition-all hover:bg-accent hover:text-foreground group-hover/notif:opacity-100 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function SidebarSectionHeader({
  label,
  open,
  onToggle,
  trailing,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  trailing?: React.ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="group flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-accent/50 cursor-pointer"
    >
      <span className="flex min-w-0 items-center gap-1">
        <Chevron className="size-3 shrink-0 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
        <span className="truncate text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80 transition-colors group-hover:text-foreground/90">
          {label}
        </span>
      </span>
      {trailing && <span className="flex shrink-0 items-center gap-1.5">{trailing}</span>}
    </button>
  );
}

function NavRow({
  href,
  active,
  icon,
  label,
  mono,
  trailing,
  onClick,
}: {
  href: string;
  active: boolean;
  icon: React.ReactNode;
  label: string;
  mono?: boolean;
  trailing?: React.ReactNode;
  onClick: (e: React.MouseEvent) => void;
}) {
  return (
    <a
      href={href}
      onClick={onClick}
      className={cn(
        "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent/70 hover:text-accent-foreground",
        active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-sidebar-foreground/85",
      )}
    >
      <span className="flex items-center gap-2 min-w-0">
        <span className={cn("shrink-0", active ? "text-primary" : "text-muted-foreground")}>
          {icon}
        </span>
        <span className={cn("truncate", mono && "font-mono text-[11.5px]")}>{label}</span>
      </span>
      {trailing && <span className="shrink-0">{trailing}</span>}
    </a>
  );
}
