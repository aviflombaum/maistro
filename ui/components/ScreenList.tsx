import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  Ban,
  Check,
  CheckCircle2,
  CheckSquare,
  CornerUpRight,
  Eye,
  FileText,
  Flag,
  FolderCheck,
  FolderInput,
  GitBranch,
  GitPullRequest,
  Hourglass,
  PanelLeftClose,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Ticket,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  ItemPriority,
  LiveAgentSession,
  ScreenRecord,
  ScreenUpdatePatch,
  WorkspaceSummary,
} from "../../src/types.ts";
import {
  formatLinearIssueLabel,
  formatRelativeTime,
  getEffectiveScreenPriority,
  getLinearStateTone,
  getScreenHarness,
  getScreenModel,
  getScreenTitle,
  isActiveListStatus,
  isModifiedClick,
  isStaleStatus,
  STATUS_META,
} from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { pruneStale } from "../lib/ws.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Checkbox } from "./ui/checkbox.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";
import { Input } from "./ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { Separator } from "./ui/separator.tsx";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";
import { WorkspacePicker } from "./WorkspacePicker.tsx";

export type ListFilterTab = "active" | "pending" | "all";
export type ListSortKey = "pending" | "priority" | "newest" | "oldest";

const PRIO_RANK: Record<ItemPriority, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };

function getSessionKey(screen: ScreenRecord): string | null {
  const sid = screen.provenance?.sessionId;
  if (sid) return `sid:${sid}`;
  const surface =
    screen.provenance?.terminalSurfaceId ||
    screen.provenance?.terminalWorkspaceId ||
    screen.provenance?.cmuxSurfaceId ||
    screen.provenance?.cmuxWorkspaceId;
  if (surface) return `${screen.provenance?.terminal ?? "cmux"}:${surface}`;
  const harness = getScreenHarness(screen);
  if (harness) return `h:${harness}:${screen.workspace}:${screen.branch || ""}`;
  return null;
}

function getSessionLabel(screen: ScreenRecord): string {
  const harness = getScreenHarness(screen) || "agent";
  const shortId = screen.provenance?.sessionId?.slice(0, 6);
  const ctx = screen.branch ? `${screen.workspace}/${screen.branch}` : screen.workspace;
  return shortId ? `${harness} · ${ctx} (${shortId})` : `${harness} · ${ctx}`;
}

interface ScreenListProps {
  title: string;
  subtitle?: string;
  activeWorkspace?: string;
  isGlobalView: boolean;
  isArchivedView: boolean;
  isStaleView: boolean;
  isFinishedView?: boolean;
  screens: ScreenRecord[];
  workingAgentsByScreen?: Map<string, LiveAgentSession>;
  onLoadOlder?: () => void;
  pageStatus: "idle" | "loading" | "error";
  workspaces: WorkspaceSummary[];
  selectedScreenId?: string;
  activeTag: string | null;
  onClearTag: () => void;
  onSelectScreen: (screen: ScreenRecord) => void;
  onBulkUpdate: (ids: string[], patch: ScreenUpdatePatch) => void;
  defaultSort?: ListSortKey;
  showReviewAction?: boolean;
  onCollapse?: () => void;
  style?: React.CSSProperties;
  className?: string;
}

export function ScreenList({
  title,
  subtitle,
  activeWorkspace,
  isGlobalView,
  isArchivedView,
  isStaleView,
  isFinishedView = false,
  screens,
  workingAgentsByScreen,
  onLoadOlder,
  pageStatus,
  workspaces,
  selectedScreenId,
  activeTag,
  onClearTag,
  onSelectScreen,
  onBulkUpdate,
  defaultSort = "pending",
  showReviewAction = true,
  onCollapse,
  style,
  className,
}: ScreenListProps) {
  const [filterTab, setFilterTab] = useState<ListFilterTab>("active");
  const [sortBy, setSortBy] = useState<ListSortKey>(defaultSort);
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [sessionFilter, setSessionFilter] = useState<string>("all");

  useEffect(() => {
    setSortBy(defaultSort);
  }, [defaultSort]);
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [pruning, setPruning] = useState(false);

  // Derived filter options from current view's screens
  const availableProjects = useMemo(() => {
    const set = new Set<string>();
    for (const s of screens) set.add(s.workspace);
    return Array.from(set).sort();
  }, [screens]);

  const availableTags = useMemo(() => {
    const set = new Set<string>();
    for (const s of screens) {
      for (const t of s.tags ?? []) set.add(t);
    }
    return Array.from(set).sort();
  }, [screens]);

  const availableSessions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of screens) {
      const k = getSessionKey(s);
      if (k && !map.has(k)) {
        map.set(k, getSessionLabel(s));
      }
    }
    return Array.from(map.entries()).map(([key, label]) => ({ key, label }));
  }, [screens]);

  const activeFilterCount =
    (isGlobalView && projectFilter !== "all" ? 1 : 0) +
    (priorityFilter !== "all" ? 1 : 0) +
    (tagFilter !== "all" ? 1 : 0) +
    (sessionFilter !== "all" ? 1 : 0);

  const SORT_LABELS: Record<ListSortKey, string> = {
    pending: "Pending first",
    priority: "Priority (P0–P3)",
    newest: "Newest",
    oldest: "Oldest",
  };

  // Prune selection when visible screens change
  useEffect(() => {
    const valid = new Set(screens.map((s) => s.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [screens]);

  const filteredScreens = useMemo(() => {
    const q = search.trim().toLowerCase();
    return screens
      .filter((s) => {
        if (!isArchivedView && !isStaleView && !isFinishedView) {
          if (filterTab === "pending" && s.status !== "pending") return false;
          if (filterTab === "active" && !isActiveListStatus(s.status)) {
            return false;
          }
        }
        if (isGlobalView && projectFilter !== "all" && s.workspace !== projectFilter) return false;
        if (priorityFilter !== "all") {
          const eff = getEffectiveScreenPriority(s)?.priority ?? "none";
          if (eff !== priorityFilter) return false;
        }
        const effectiveTag = activeTag || (tagFilter !== "all" ? tagFilter : null);
        if (effectiveTag && !(s.tags ?? []).includes(effectiveTag)) return false;
        if (sessionFilter !== "all" && getSessionKey(s) !== sessionFilter) return false;
        if (!q) return true;
        const hay = [
          getScreenTitle(s),
          s.workspace,
          s.branch ?? "",
          getScreenModel(s) ?? "",
          getScreenHarness(s) ?? "",
          s.status,
          s.priority ?? "",
          ...(s.tags ?? []),
          ...(s.artifacts ?? []).flatMap((a) => [a.path, a.title ?? ""]),
          ...(s.prs ?? []).flatMap((p) => [p.url, p.title ?? "", p.number ? `#${p.number}` : ""]),
          ...(s.linearIssues ?? []).flatMap((i) => [i.identifier, i.title ?? "", i.url ?? ""]),
          s.notes ?? "",
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        if (sortBy === "priority") {
          const ap = getEffectiveScreenPriority(a)?.priority ?? null;
          const bp = getEffectiveScreenPriority(b)?.priority ?? null;
          const ar = ap ? PRIO_RANK[ap] : 99;
          const br = bp ? PRIO_RANK[bp] : 99;
          if (ar !== br) return ar - br;
          const aPend = a.status === "pending" ? 1 : 0;
          const bPend = b.status === "pending" ? 1 : 0;
          if (aPend !== bPend) return bPend - aPend;
          return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
        }
        if (sortBy === "oldest") {
          return (a.createdAt || a.updatedAt) - (b.createdAt || b.updatedAt);
        }
        if (sortBy === "newest") {
          return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
        }
        // Default ("pending"): pending asks float to top, then most recent
        if (!isArchivedView && !isStaleView) {
          const ap = a.status === "pending" ? 1 : 0;
          const bp = b.status === "pending" ? 1 : 0;
          if (ap !== bp) return bp - ap;
        }
        return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
      });
  }, [
    screens,
    filterTab,
    sortBy,
    projectFilter,
    tagFilter,
    sessionFilter,
    search,
    activeTag,
    isGlobalView,
    isArchivedView,
    isStaleView,
    isFinishedView,
  ]);

  const pendingCount = useMemo(
    () => screens.filter((s) => s.status === "pending").length,
    [screens],
  );

  const stalePendingCount = useMemo(
    () =>
      screens.filter(
        (s) => s.status === "pending" && !s.hasWaiter && !s.archivedAt && Date.now() - s.createdAt >= 3000,
      ).length,
    [screens],
  );

  const handlePruneStale = async () => {
    if (pruning || stalePendingCount === 0) return;
    setPruning(true);
    try {
      await pruneStale(activeWorkspace, 3000);
    } finally {
      setPruning(false);
    }
  };

  const toggleSelect = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectedList = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const allVisibleSelected =
    filteredScreens.length > 0 && filteredScreens.every((s) => selectedIds.has(s.id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredScreens.map((s) => s.id)));
    }
  };

  const applyBulk = (patch: ScreenUpdatePatch) => {
    if (selectedList.length === 0) return;
    onBulkUpdate(selectedList, patch);
    setSelectedIds(new Set());
  };

  const handleApplyBulkTag = () => {
    const clean = bulkTagInput.trim().toLowerCase();
    if (!clean || selectedList.length === 0) return;
    onBulkUpdate(selectedList, { addTags: [clean] });
    setBulkTagInput("");
    setBulkTagOpen(false);
    setSelectedIds(new Set());
  };

  return (
    <section
      style={style}
      className={cn(
        "flex h-full shrink-0 flex-col border-r border-border bg-background/60",
        !style?.width && "w-[300px]",
        className,
      )}
    >
      {/* Pane header */}
      <div className="shrink-0 space-y-2.5 border-b border-border px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold tracking-tight text-foreground">
              {title}
            </h2>
            {subtitle && (
              <p className="truncate text-[11px] text-muted-foreground">{subtitle}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {stalePendingCount > 0 && !isArchivedView && !isStaleView && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={pruning}
                    onClick={handlePruneStale}
                    className="h-6 gap-1 px-1.5 text-[10px] text-amber-600 hover:bg-amber-500/10 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300"
                  >
                    <Trash2 className="size-2.5" />
                    {pruning ? "Clearing…" : `Clear ${stalePendingCount} stale`}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Dismiss {stalePendingCount} disconnected pending screen{stalePendingCount === 1 ? "" : "s"}
                </TooltipContent>
              </Tooltip>
            )}
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {filteredScreens.length}
            </span>
            {onCollapse && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={onCollapse}
                    aria-label="Collapse ticket list"
                    className="hidden h-6 w-6 text-muted-foreground hover:text-foreground lg:inline-flex"
                  >
                    <PanelLeftClose className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Collapse ticket list</TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>

        {/* Quick filter tabs (hidden on Finished/Parked/Stale/Archived views where status is already scoped) */}
        {!isArchivedView && !isStaleView && !isFinishedView && (
          <Tabs
            value={filterTab}
            onValueChange={(v) => setFilterTab(v as ListFilterTab)}
            className="gap-0"
          >
            <TabsList className="w-full">
              <TabsTrigger value="active">Active</TabsTrigger>
              <TabsTrigger value="pending" className="gap-1">
                Pending
                {pendingCount > 0 && (
                  <span className="rounded-full bg-amber-500/20 px-1 text-[10px] text-amber-600 dark:text-amber-300">
                    {pendingCount}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        {/* Single-row Search + Faceted Filter Popover + Sort DropdownMenu */}
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              placeholder="Filter screens…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-7 pl-7 pr-2 text-xs"
            />
          </div>

          {/* Faceted Filter Popover */}
          <Popover>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant={activeFilterCount > 0 ? "secondary" : "outline"}
                    size="icon-sm"
                    className={cn(
                      "relative h-7 w-7 shrink-0",
                      activeFilterCount > 0 && "border-primary/40 text-primary",
                    )}
                    aria-label="Filter by project, tag, or session"
                  >
                    <SlidersHorizontal className="size-3.5" />
                    {activeFilterCount > 0 && (
                      <span className="absolute -right-1 -top-1 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground">
                        {activeFilterCount}
                      </span>
                    )}
                  </Button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent>Filter by project, tag, or session</TooltipContent>
            </Tooltip>
            <PopoverContent align="end" className="w-64 p-2 space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-semibold text-foreground">Filters</span>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setProjectFilter("all");
                      setTagFilter("all");
                      setSessionFilter("all");
                    }}
                    className="text-[10.5px] text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    Clear all
                  </button>
                )}
              </div>

              {isGlobalView && availableProjects.length > 0 && (
                <div className="space-y-1">
                  <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Project
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => setProjectFilter("all")}
                      className={cn(
                        "rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer",
                        projectFilter === "all"
                          ? "border-primary bg-primary/12 text-foreground font-medium"
                          : "border-border/70 text-muted-foreground hover:bg-accent",
                      )}
                    >
                      All
                    </button>
                    {availableProjects.map((ws) => (
                      <button
                        key={ws}
                        type="button"
                        onClick={() => setProjectFilter(projectFilter === ws ? "all" : ws)}
                        className={cn(
                          "rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition-colors cursor-pointer",
                          projectFilter === ws
                            ? "border-primary bg-primary/12 text-foreground font-medium"
                            : "border-border/70 text-muted-foreground hover:bg-accent",
                        )}
                      >
                        #{ws}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Priority
                </div>
                <div className="flex flex-wrap gap-1">
                  {(["all", "p0", "p1", "p2", "p3", "none"] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPriorityFilter(priorityFilter === p ? "all" : p)}
                      className={cn(
                        "rounded-md border px-2 py-0.5 font-mono text-[10.5px] uppercase transition-colors cursor-pointer",
                        priorityFilter === p
                          ? "border-primary bg-primary/12 text-foreground font-medium"
                          : "border-border/70 text-muted-foreground hover:bg-accent",
                      )}
                    >
                      {p === "all" ? "All" : p === "none" ? "None" : p}
                    </button>
                  ))}
                </div>
              </div>

              {availableTags.length > 0 && !activeTag && (
                <>
                  <Separator />
                  <div className="space-y-1">
                    <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Tag
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => setTagFilter("all")}
                        className={cn(
                          "rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer",
                          tagFilter === "all"
                            ? "border-primary bg-primary/12 text-foreground font-medium"
                            : "border-border/70 text-muted-foreground hover:bg-accent",
                        )}
                      >
                        All
                      </button>
                      {availableTags.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setTagFilter(tagFilter === t ? "all" : t)}
                          className={cn(
                            "rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer",
                            tagFilter === t
                              ? "border-primary bg-primary/12 text-foreground font-medium"
                              : "border-border/70 text-muted-foreground hover:bg-accent",
                          )}
                        >
                          #{t}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {availableSessions.length > 0 && (
                <>
                  <Separator />
                  <div className="space-y-1">
                    <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Session
                    </div>
                    <div className="max-h-36 overflow-y-auto space-y-0.5">
                      <button
                        type="button"
                        onClick={() => setSessionFilter("all")}
                        className={cn(
                          "flex w-full items-center justify-between rounded-sm px-2 py-1 text-left text-[11px] transition-colors cursor-pointer",
                          sessionFilter === "all"
                            ? "bg-accent font-medium text-foreground"
                            : "text-muted-foreground hover:bg-accent/60",
                        )}
                      >
                        <span>All sessions</span>
                        {sessionFilter === "all" && <Check className="size-3 text-primary" />}
                      </button>
                      {availableSessions.map((sess) => (
                        <button
                          key={sess.key}
                          type="button"
                          onClick={() =>
                            setSessionFilter(sessionFilter === sess.key ? "all" : sess.key)
                          }
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-[11px] transition-colors cursor-pointer",
                            sessionFilter === sess.key
                              ? "bg-accent font-medium text-foreground"
                              : "text-muted-foreground hover:bg-accent/60",
                          )}
                        >
                          <span className="truncate font-mono text-[10.5px]">{sess.label}</span>
                          {sessionFilter === sess.key && (
                            <Check className="size-3 shrink-0 text-primary" />
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </PopoverContent>
          </Popover>

          {/* Sort DropdownMenu */}
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant={sortBy !== "pending" ? "secondary" : "outline"}
                    size="icon-sm"
                    className={cn(
                      "h-7 w-7 shrink-0",
                      sortBy !== "pending" && "border-primary/40 text-primary",
                    )}
                    aria-label={`Sort: ${SORT_LABELS[sortBy]}`}
                  >
                    <ArrowUpDown className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Sort: {SORT_LABELS[sortBy]}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {(["pending", "priority", "newest", "oldest"] as ListSortKey[]).map((key) => (
                <DropdownMenuItem
                  key={key}
                  onSelect={() => setSortBy(key)}
                  className="justify-between"
                >
                  <span>{SORT_LABELS[key]}</span>
                  {sortBy === key && <Check className="size-3 text-primary" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Active filter chips (only visible when a filter or non-default sort is applied) */}
        {(activeFilterCount > 0 || sortBy !== "pending") && (
          <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
            {isGlobalView && projectFilter !== "all" && (
              <Badge variant="secondary" className="gap-1 pr-1 font-mono text-[10px]">
                #{projectFilter}
                <button
                  type="button"
                  onClick={() => setProjectFilter("all")}
                  className="rounded p-0.5 hover:bg-accent cursor-pointer"
                  aria-label="Clear project filter"
                >
                  <X className="size-2.5" />
                </button>
              </Badge>
            )}
            {tagFilter !== "all" && !activeTag && (
              <Badge variant="secondary" className="gap-1 pr-1 text-[10px]">
                <Tag className="size-2.5" />
                {tagFilter}
                <button
                  type="button"
                  onClick={() => setTagFilter("all")}
                  className="rounded p-0.5 hover:bg-accent cursor-pointer"
                  aria-label="Clear tag filter"
                >
                  <X className="size-2.5" />
                </button>
              </Badge>
            )}
            {sessionFilter !== "all" && (
              <Badge variant="secondary" className="max-w-[160px] gap-1 pr-1 font-mono text-[10px]">
                <span className="truncate">
                  {availableSessions.find((s) => s.key === sessionFilter)?.label || "session"}
                </span>
                <button
                  type="button"
                  onClick={() => setSessionFilter("all")}
                  className="rounded p-0.5 hover:bg-accent cursor-pointer"
                  aria-label="Clear session filter"
                >
                  <X className="size-2.5" />
                </button>
              </Badge>
            )}
            {sortBy !== "pending" && (
              <Badge variant="outline" className="gap-1 pr-1 text-[10px] text-muted-foreground">
                <ArrowUpDown className="size-2.5" />
                {SORT_LABELS[sortBy]}
                <button
                  type="button"
                  onClick={() => setSortBy("pending")}
                  className="rounded p-0.5 hover:bg-accent cursor-pointer"
                  aria-label="Reset sort"
                >
                  <X className="size-2.5" />
                </button>
              </Badge>
            )}
          </div>
        )}

        {/* Active tag pill */}
        {activeTag && (
          <div className="flex items-center gap-1.5 text-[11px]">
            <span className="text-muted-foreground">Tag:</span>
            <Badge variant="default" className="gap-1 pr-1">
              <Tag className="size-2.5" />
              {activeTag}
              <button
                type="button"
                onClick={onClearTag}
                className="ml-0.5 rounded hover:bg-primary/20 p-0.5 cursor-pointer"
                aria-label="Clear tag filter"
              >
                <X className="size-2.5" />
              </button>
            </Badge>
          </div>
        )}
      </div>

      {/* Bulk Selection Toolbar */}
      {selectedIds.size > 0 && (
        <div className="shrink-0 space-y-1.5 border-b border-primary/30 bg-primary/8 px-2.5 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-foreground">
              {selectedIds.size} selected
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={toggleSelectAll}
                className="h-6 px-1.5 text-[11px]"
              >
                <CheckSquare className="size-3" />
                {allVisibleSelected ? "None" : "All"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setSelectedIds(new Set())}
                aria-label="Clear selection"
              >
                <X className="size-3" />
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {showReviewAction && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-6 px-2 text-purple-600 dark:text-purple-400"
                onClick={() => applyBulk({ status: "review" })}
              >
                <Eye className="size-3" />
                Review
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-6 px-2 text-orange-600 dark:text-orange-400"
              onClick={() => applyBulk({ status: "waiting" })}
            >
              <Hourglass className="size-3" />
              Waiting
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-6 px-2 text-teal-600 dark:text-teal-400"
              onClick={() => applyBulk({ status: "filed" })}
            >
              <FolderCheck className="size-3" />
              File
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-6 px-2 text-indigo-600 dark:text-indigo-400"
              onClick={() => applyBulk({ status: "deferred" })}
            >
              <CornerUpRight className="size-3" />
              Defer
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-6 px-2 text-emerald-600 dark:text-emerald-400"
              onClick={() => applyBulk({ status: "done" })}
            >
              <Check className="size-3" />
              Done
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="xs" className="h-6 px-2">
                  <Flag className="size-3" />
                  Priority
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-36">
                <DropdownMenuLabel className="text-[10.5px]">Set Priority</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {(["p0", "p1", "p2", "p3"] as ItemPriority[]).map((p) => (
                  <DropdownMenuItem
                    key={p}
                    onClick={() => applyBulk({ priority: p })}
                    className="font-mono text-xs uppercase"
                  >
                    {p}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => applyBulk({ priority: null })}
                  className="text-xs text-muted-foreground"
                >
                  Clear priority
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <WorkspacePicker
              workspaces={workspaces}
              onSelect={(slug) => applyBulk({ workspace: slug })}
              trigger={
                <Button type="button" variant="outline" size="xs" className="h-6 px-2">
                  <FolderInput className="size-3" />
                  Move
                </Button>
              }
            />

            <Popover open={bulkTagOpen} onOpenChange={setBulkTagOpen}>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="xs" className="h-6 px-2">
                  <Tag className="size-3" />
                  Tag
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-52 p-2">
                <div className="flex items-center gap-1.5">
                  <Input
                    autoFocus
                    placeholder="Add tag…"
                    value={bulkTagInput}
                    onChange={(e) => setBulkTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleApplyBulkTag();
                      }
                    }}
                    className="h-7 text-xs"
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    onClick={handleApplyBulkTag}
                    disabled={!bulkTagInput.trim()}
                    aria-label="Apply tag"
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </div>
              </PopoverContent>
            </Popover>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="h-6 px-2"
                  onClick={() => applyBulk({ status: "dismissed" })}
                >
                  <Ban className="size-3" />
                  Dismiss
                </Button>
              </TooltipTrigger>
              <TooltipContent>Mark selected as dismissed</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="h-6 px-2"
                  onClick={() => applyBulk({ archived: !isArchivedView })}
                >
                  {isArchivedView ? (
                    <>
                      <ArchiveRestore className="size-3" />
                      Restore
                    </>
                  ) : (
                    <>
                      <Archive className="size-3" />
                      Archive
                    </>
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {isArchivedView ? "Unarchive selected" : "Archive selected"}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      )}

      {/* List items */}
      <div className="flex-1 overflow-y-auto divide-y divide-border/50">
        {filteredScreens.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-xs font-medium text-foreground/80">No screens here</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {search || activeTag
                ? "Try adjusting your filter or search query."
                : "New asks and show screens will stream in live."}
            </p>
          </div>
        ) : (
          filteredScreens.map((screen) => {
            const isSelected = screen.id === selectedScreenId;
            const isChecked = selectedIds.has(screen.id);
            const meta = STATUS_META[screen.status];
            const href = `/w/${encodeURIComponent(screen.workspace)}/${encodeURIComponent(screen.id)}`;
            const tags = screen.tags ?? [];
            const model = getScreenModel(screen);
            const isPendingLive = screen.status === "pending" && screen.hasWaiter === true;
            const isPendingDisconnected =
              screen.status === "pending" && !screen.hasWaiter && Date.now() - screen.createdAt >= 3000;
            const liveWorking = workingAgentsByScreen?.get(screen.id);

            return (
              <div
                key={screen.id}
                className={cn(
                  "group relative flex items-start gap-2.5 px-3 py-2.5 transition-colors hover:bg-accent/50",
                  isSelected && "bg-accent/80 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary",
                  isChecked && !isSelected && "bg-primary/5",
                )}
              >
                <div
                  className="pt-0.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Checkbox
                    checked={isChecked}
                    onCheckedChange={(v) => toggleSelect(screen.id, v === true)}
                    aria-label={`Select ${getScreenTitle(screen)}`}
                    className={cn(
                      "transition-opacity",
                      !isChecked && "opacity-40 group-hover:opacity-100",
                    )}
                  />
                </div>

                <a
                  href={href}
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    onSelectScreen(screen);
                  }}
                  className="min-w-0 flex-1 space-y-1.5 outline-none"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          isPendingLive
                            ? "bg-emerald-500 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.65)]"
                            : isPendingDisconnected
                              ? "border border-amber-500/65 bg-transparent"
                              : meta.dotClass,
                        )}
                        title={
                          isPendingLive
                            ? "Agent waiting"
                            : isPendingDisconnected
                              ? "Disconnected (stale)"
                              : meta.label
                        }
                      />
                      <span
                        className={cn(
                          "truncate text-xs leading-snug",
                          isSelected || screen.status === "pending"
                            ? "font-semibold text-foreground"
                            : "font-medium text-foreground/85",
                        )}
                      >
                        {getScreenTitle(screen)}
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground group-hover:hidden">
                      {formatRelativeTime(screen.updatedAt || screen.createdAt)}
                    </span>
                    <div
                      className="hidden shrink-0 items-center gap-0.5 group-hover:flex"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                    >
                      {screen.status !== "done" && (
                        <button
                          type="button"
                          title="Mark Done"
                          onClick={() => onBulkUpdate([screen.id], { status: "done" })}
                          className="rounded p-0.5 text-muted-foreground hover:bg-emerald-500/15 hover:text-emerald-600 dark:hover:text-emerald-300 cursor-pointer"
                        >
                          <CheckCircle2 className="size-3.5" />
                        </button>
                      )}
                      {screen.status !== "deferred" && (
                        <button
                          type="button"
                          title="Defer to Backlog"
                          onClick={() => onBulkUpdate([screen.id], { status: "deferred" })}
                          className="rounded p-0.5 text-muted-foreground hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
                        >
                          <CornerUpRight className="size-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        title={screen.archivedAt ? "Restore from Archive" : "Archive"}
                        onClick={() => onBulkUpdate([screen.id], { archived: !screen.archivedAt })}
                        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                      >
                        <Archive className="size-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Metadata row: priority, workspace, branch, model, tags */}
                  <div className="flex flex-wrap items-center gap-1">
                    {liveWorking && (
                      <span
                        title={`${liveWorking.displayName || liveWorking.agent} actively working in ${liveWorking.provider === "ghostty" ? "Ghostty" : liveWorking.provider === "rex" ? "Rex" : "cmux"}`}
                        className="inline-flex items-center gap-1 rounded bg-sky-500/12 px-1.5 py-0.5 font-sans text-[10px] font-medium text-sky-700 dark:text-sky-300"
                      >
                        <span className="size-1.5 rounded-full bg-sky-500 animate-pulse" />
                        Working
                      </span>
                    )}
                    {(() => {
                      const eff = getEffectiveScreenPriority(screen);
                      if (!eff) return null;
                      const topPrio = eff.priority;
                      return (
                        <Badge
                          title={
                            eff.source === "screen"
                              ? `Screen priority: ${topPrio.toUpperCase()}`
                              : `Highest item priority: ${topPrio.toUpperCase()}`
                          }
                          className={cn(
                            "px-1 py-0 font-mono text-[9.5px] uppercase",
                            topPrio === "p0" && "border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-300",
                            topPrio === "p1" && "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
                            topPrio === "p2" && "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300",
                            topPrio === "p3" && "border-border bg-muted text-muted-foreground",
                            eff.source === "item" && "opacity-75 border-dashed",
                          )}
                        >
                          {topPrio}
                        </Badge>
                      );
                    })()}
                    {screen.linearIssues && screen.linearIssues.length > 0 && (() => {
                      const topLinear = screen.linearIssues.filter((i) => !i.blockId);
                      if (topLinear.length > 0) {
                        const first = topLinear[0]!;
                        const tone = getLinearStateTone(first.stateType, first.state);
                        const label = formatLinearIssueLabel(first);
                        const extra = topLinear.length - 1;
                        return (
                          <span
                            title={topLinear
                              .map((i) => [formatLinearIssueLabel(i), i.title].filter(Boolean).join(": "))
                              .join(" · ")}
                            className="inline-flex items-center gap-1 rounded bg-indigo-500/10 px-1 py-0.5 font-mono text-[10px] text-indigo-700 dark:text-indigo-300"
                          >
                            <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
                            <span>{label}</span>
                            {extra > 0 && <span className="opacity-75">+{extra}</span>}
                          </span>
                        );
                      }
                      return (
                        <span
                          title={`${screen.linearIssues.length} linked Linear sub-issue${screen.linearIssues.length === 1 ? "" : "s"}`}
                          className="inline-flex items-center gap-0.5 rounded bg-indigo-500/10 px-1 py-0.5 font-mono text-[10px] text-indigo-700 dark:text-indigo-300"
                        >
                          <Ticket className="size-2.5 shrink-0" />
                          {screen.linearIssues.length}
                        </span>
                      );
                    })()}
                    {screen.prs && screen.prs.length > 0 && (
                      <span
                        title={`${screen.prs.length} linked PR${screen.prs.length === 1 ? "" : "s"}`}
                        className="inline-flex items-center gap-0.5 rounded bg-violet-500/10 px-1 py-0.5 font-mono text-[10px] text-violet-700 dark:text-violet-300"
                      >
                        <GitPullRequest className="size-2.5 shrink-0" />
                        {screen.prs.length}
                      </span>
                    )}
                    {screen.artifacts && screen.artifacts.length > 0 && (
                      <span
                        title={`${screen.artifacts.length} linked artifact${screen.artifacts.length === 1 ? "" : "s"}`}
                        className="inline-flex items-center gap-0.5 rounded bg-emerald-500/10 px-1 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300"
                      >
                        <FileText className="size-2.5 shrink-0" />
                        {screen.artifacts.length}
                      </span>
                    )}
                    {isGlobalView && (
                      <Badge
                        variant="outline"
                        className="px-1 py-0 font-mono text-[10px] text-muted-foreground"
                      >
                        #{screen.workspace}
                      </Badge>
                    )}
                    {screen.branch && (
                      <span className="inline-flex max-w-[110px] items-center gap-0.5 truncate rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                        <GitBranch className="size-2.5 shrink-0" />
                        <span className="truncate">{screen.branch}</span>
                      </span>
                    )}
                    {model && (
                      <span
                        className="inline-flex max-w-[110px] items-center gap-0.5 truncate rounded bg-muted/70 px-1 py-0.5 font-mono text-[10px] text-muted-foreground/90"
                        title={model}
                      >
                        <Sparkles className="size-2.5 shrink-0 opacity-60" />
                        <span className="truncate">{model}</span>
                      </span>
                    )}
                    {tags.slice(0, 3).map((t) => (
                      <span
                        key={t}
                        className="rounded bg-primary/10 px-1.5 py-0 text-[10px] font-medium text-primary"
                      >
                        {t}
                      </span>
                    ))}
                    {tags.length > 3 && (
                      <span className="text-[10px] text-muted-foreground">
                        +{tags.length - 3}
                      </span>
                    )}
                  </div>
                </a>
              </div>
            );
          })
        )}
        {onLoadOlder && (
          <Button
            variant="ghost"
            className="w-full rounded-none text-xs text-muted-foreground"
            disabled={pageStatus === "loading"}
            onClick={onLoadOlder}
          >
            {pageStatus === "loading" ? "Loading…" : pageStatus === "error" ? "Retry loading older screens" : "Load older screens"}
          </Button>
        )}
      </div>
    </section>
  );
}
