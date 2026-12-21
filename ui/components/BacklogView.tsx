import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  CornerUpRight,
  ExternalLink,
  FileText,
  Folder,
  Inbox,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { ItemPriority, ScreenRecord, ScreenUpdatePatch, WorkspaceSummary } from "../../src/types.ts";
import {
  copyToClipboard,
  formatRelativeTime,
  getEffectiveScreenPriority,
  getScreenTitle,
  isModifiedClick,
} from "../lib/helpers.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { cn } from "../lib/utils.ts";
import { deleteDeferredItem, fetchDeferredItems, type DeferredItem } from "../lib/ws.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx";

interface BacklogViewProps {
  screens: ScreenRecord[];
  workspaces: WorkspaceSummary[];
  initialTab?: "screens" | "files";
  onUpdateScreen: (screenId: string, patch: ScreenUpdatePatch) => void;
  onNavigate: (path: string) => void;
}

const PRIO_GROUPS: Array<{ key: ItemPriority | "none"; label: string; badgeClass: string }> = [
  {
    key: "p0",
    label: "P0 · Urgent",
    badgeClass: "border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-300",
  },
  {
    key: "p1",
    label: "P1 · High",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
  {
    key: "p2",
    label: "P2 · Normal",
    badgeClass: "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300",
  },
  {
    key: "p3",
    label: "P3 · Low",
    badgeClass: "border-border bg-muted text-muted-foreground",
  },
  {
    key: "none",
    label: "Unprioritized",
    badgeClass: "border-border/70 bg-transparent text-muted-foreground",
  },
];

const PRIO_BADGE: Record<string, string> = {
  p0: "border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-300",
  p1: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
  p2: "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300",
  p3: "border-border bg-muted text-muted-foreground",
};

export function BacklogView({
  screens,
  workspaces,
  initialTab = "screens",
  onUpdateScreen,
  onNavigate,
}: BacklogViewProps) {
  const [tab, setTab] = useState<"screens" | "files">(initialTab);
  const [search, setSearch] = useState("");
  const [workspaceFilter, setWorkspaceFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");

  // Punted markdown files state
  const [files, setFiles] = useState<DeferredItem[]>([]);
  const [filesLoading, setFilesLoading] = useState(true);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  // Quick-add backlog modal state
  const [addOpen, setAddOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newWorkspace, setNewWorkspace] = useState(workspaces[0]?.slug || "general");
  const [newPriority, setNewPriority] = useState<ItemPriority>("p1");
  const [newNotes, setNewNotes] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadFiles = useCallback(async () => {
    setFilesLoading(true);
    try {
      const res = await fetchDeferredItems();
      if (res.ok && res.items) setFiles(res.items);
    } finally {
      setFilesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const deferredScreens = useMemo(
    () => screens.filter((s) => !s.archivedAt && s.status === "deferred"),
    [screens],
  );

  const availableWorkspaces = useMemo(() => {
    const set = new Set<string>();
    for (const s of deferredScreens) set.add(s.workspace);
    for (const f of files) if (f.workspace) set.add(f.workspace);
    return Array.from(set).sort();
  }, [deferredScreens, files]);

  const filteredScreens = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deferredScreens
      .filter((s) => {
        if (workspaceFilter !== "all" && s.workspace !== workspaceFilter) return false;
        const effPrio = getEffectiveScreenPriority(s)?.priority ?? "none";
        if (priorityFilter !== "all" && effPrio !== priorityFilter) return false;
        if (!q) return true;
        return [getScreenTitle(s), s.workspace, s.notes ?? "", ...(s.tags ?? [])]
          .join(" ")
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
  }, [deferredScreens, search, workspaceFilter, priorityFilter]);

  const groupedScreens = useMemo(() => {
    const groups = new Map<ItemPriority | "none", ScreenRecord[]>();
    for (const g of PRIO_GROUPS) groups.set(g.key, []);
    for (const s of filteredScreens) {
      const key = getEffectiveScreenPriority(s)?.priority ?? "none";
      groups.get(key)!.push(s);
    }
    return PRIO_GROUPS.map((g) => ({ ...g, items: groups.get(g.key) ?? [] })).filter(
      (g) => g.items.length > 0,
    );
  }, [filteredScreens]);

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return files.filter((f) => {
      if (workspaceFilter !== "all" && f.workspace !== workspaceFilter) return false;
      const p = (f.priority || "none").toLowerCase();
      if (priorityFilter !== "all" && p !== priorityFilter) return false;
      if (!q) return true;
      return [f.title, f.workspace, f.priority, f.body, f.filePath]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [files, search, workspaceFilter, priorityFilter]);

  const handleDeleteFile = async (filePath: string) => {
    setFileError(null);
    const res = await deleteDeferredItem(filePath);
    if (!res.ok) {
      setFileError(res.error || "Move to Trash failed");
      return;
    }
    setFiles((prev) => prev.filter((it) => it.filePath !== filePath));
  };

  const handleCopyFile = async (it: DeferredItem) => {
    const prompt = `Pick up deferred item "${it.title}" (#${it.workspace}, priority: ${it.priority}):\n\n${it.body}`;
    if (await copyToClipboard(prompt)) {
      setCopiedPath(it.filePath);
      window.setTimeout(() => setCopiedPath(null), 1600);
    }
  };

  const handleCreateBacklogItem = async () => {
    const title = newTitle.trim();
    if (!title) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/screens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "show",
          workspace: newWorkspace.trim() || "general",
          priority: newPriority,
          spec: {
            title,
            blocks: [
              {
                id: "backlog-item",
                kind: "task",
                title,
                summary: newNotes.trim() || "Added directly to mAIstro Backlog.",
              },
            ],
          },
        }),
      });
      const data = (await res.json()) as { ok?: boolean; screen?: ScreenRecord; error?: string };
      if (!res.ok || !data.screen) {
        setCreateError(data.error || "Failed to create backlog item");
        return;
      }
      onUpdateScreen(data.screen.id, {
        status: "deferred",
        priority: newPriority,
        ...(newNotes.trim() ? { notes: newNotes.trim() } : {}),
      });
      setNewTitle("");
      setNewNotes("");
      setAddOpen(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Network error");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border px-6 py-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
              <CornerUpRight className="size-4 text-primary" />
              Backlog
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
                {deferredScreens.length + files.length}
              </span>
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Prioritized deferred screens and punted repo items (<code className="font-mono">.maistro/deferred/*.md</code>).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" onClick={() => setAddOpen((o) => !o)}>
              <Plus className="size-3.5" />
              New Backlog Item
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void loadFiles()}>
              <RefreshCw className={cn("size-3.5", filesLoading && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Filter bar + unified tabs */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setTab("screens")}
              className={cn(
                "rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer",
                tab === "screens"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Backlog Screens ({filteredScreens.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("files")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer",
                tab === "files"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <FileText className="size-3" />
              Punted Files ({filteredFiles.length})
            </button>
          </div>

          <div className="relative w-52">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search backlog…"
              className="h-8 pl-7 text-xs"
            />
          </div>

          <Select value={priorityFilter} onValueChange={setPriorityFilter}>
            <SelectTrigger className="h-8 w-36 text-xs">
              <SelectValue placeholder="All priorities" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All priorities</SelectItem>
              <SelectItem value="p0">P0 · Urgent</SelectItem>
              <SelectItem value="p1">P1 · High</SelectItem>
              <SelectItem value="p2">P2 · Normal</SelectItem>
              <SelectItem value="p3">P3 · Low</SelectItem>
              <SelectItem value="none">Unprioritized</SelectItem>
            </SelectContent>
          </Select>

          {availableWorkspaces.length > 0 && (
            <Select value={workspaceFilter} onValueChange={setWorkspaceFilter}>
              <SelectTrigger className="h-8 w-44 text-xs">
                <Folder className="mr-1 size-3 text-muted-foreground" />
                <SelectValue placeholder="All workspaces" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All workspaces</SelectItem>
                {availableWorkspaces.map((ws) => (
                  <SelectItem key={ws} value={ws}>
                    #{ws}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* Inline Quick-Add Backlog Form */}
        {addOpen && (
          <div className="rounded-lg border border-primary/30 bg-card p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">Add Backlog Item</span>
              <Button type="button" variant="ghost" size="icon-xs" onClick={() => setAddOpen(false)}>
                <X className="size-3.5" />
              </Button>
            </div>
            {createError && <p className="text-xs text-destructive">{createError}</p>}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <Input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="What should we tackle later?"
                className="h-8 text-xs sm:col-span-2"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    void handleCreateBacklogItem();
                  }
                }}
              />
              <Input
                value={newWorkspace}
                onChange={(e) => setNewWorkspace(e.target.value)}
                placeholder="workspace"
                list="backlog-workspaces-list"
                className="h-8 font-mono text-xs"
              />
              <datalist id="backlog-workspaces-list">
                {workspaces.map((w) => (
                  <option key={w.slug} value={w.slug} />
                ))}
              </datalist>
              <Select value={newPriority} onValueChange={(v) => setNewPriority(v as ItemPriority)}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="p0">P0 · Urgent</SelectItem>
                  <SelectItem value="p1">P1 · High</SelectItem>
                  <SelectItem value="p2">P2 · Normal</SelectItem>
                  <SelectItem value="p3">P3 · Low</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <textarea
              rows={2}
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Optional context, revisit date, or acceptance criteria…"
              className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="xs" onClick={() => setAddOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={!newTitle.trim() || creating}
                onClick={() => void handleCreateBacklogItem()}
              >
                {creating ? "Adding…" : "Add to Backlog"}
              </Button>
            </div>
          </div>
        )}
      </header>

      <div className="flex-1 overflow-y-auto">
        {tab === "screens" ? (
          groupedScreens.length === 0 ? (
            <div className="px-6 py-16 text-center space-y-1.5">
              <p className="text-sm font-medium text-foreground">No deferred screens match</p>
              <p className="text-xs text-muted-foreground">
                Defer any screen to move it here, or click <strong>New Backlog Item</strong> above.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border/70">
              {groupedScreens.map((group) => (
                <section key={group.key} className="py-3">
                  <div className="flex items-center gap-2 px-6 pb-2">
                    <Badge className={cn("px-1.5 py-0 font-mono text-[10px] uppercase", group.badgeClass)}>
                      {group.label}
                    </Badge>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {group.items.length}
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {group.items.map((s) => {
                      const href = `/w/${encodeURIComponent(s.workspace)}/${encodeURIComponent(s.id)}`;
                      const curPrio = s.priority ?? "none";
                      return (
                        <div
                          key={s.id}
                          className="group flex items-start justify-between gap-3 px-6 py-3 transition-colors hover:bg-accent/20"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <a
                                href={href}
                                onClick={(e) => {
                                  if (isModifiedClick(e)) return;
                                  e.preventDefault();
                                  onNavigate(href);
                                }}
                                className="text-[13.5px] font-semibold text-foreground hover:text-primary hover:underline"
                              >
                                {getScreenTitle(s)}
                              </a>
                              <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px] text-muted-foreground">
                                #{s.workspace}
                              </Badge>
                              {(s.tags ?? []).slice(0, 3).map((t) => (
                                <span
                                  key={t}
                                  className="rounded bg-primary/10 px-1.5 py-0 text-[10px] font-medium text-primary"
                                >
                                  {t}
                                </span>
                              ))}
                              <span className="text-[11px] text-muted-foreground">
                                {formatRelativeTime(s.updatedAt || s.createdAt)}
                              </span>
                            </div>
                            {s.notes?.trim() && (
                              <p className="line-clamp-2 text-xs text-muted-foreground">
                                {s.notes.trim()}
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <Select
                              value={curPrio}
                              onValueChange={(v) =>
                                onUpdateScreen(s.id, {
                                  priority: v === "none" ? null : (v as ItemPriority),
                                })
                              }
                            >
                              <SelectTrigger className="h-6 w-20 px-1.5 font-mono text-[10px] uppercase">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="p0">P0</SelectItem>
                                <SelectItem value="p1">P1</SelectItem>
                                <SelectItem value="p2">P2</SelectItem>
                                <SelectItem value="p3">P3</SelectItem>
                                <SelectItem value="none">None</SelectItem>
                              </SelectContent>
                            </Select>

                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="h-6 px-2 text-[11px]"
                              title="Move back to Inbox"
                              onClick={() =>
                                onUpdateScreen(s.id, {
                                  status: s.mode === "ask" ? "answered" : "shown",
                                })
                              }
                            >
                              <Inbox className="size-3" />
                              Promote
                            </Button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="h-6 px-2 text-[11px] text-emerald-600 dark:text-emerald-400"
                              title="Mark Done"
                              onClick={() => onUpdateScreen(s.id, { status: "done" })}
                            >
                              <CheckCircle2 className="size-3" />
                              Done
                            </Button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="h-6 w-6"
                              title="Open screen"
                              onClick={() => onNavigate(href)}
                            >
                              <ArrowUpRight className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )
        ) : (
          <div>
            {fileError && (
              <div role="alert" className="mx-6 mt-3 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {fileError}
              </div>
            )}
            {filesLoading && files.length === 0 ? (
              <div className="px-6 py-12 text-center text-xs text-muted-foreground">
                Scanning repos for punted items…
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="px-6 py-16 text-center space-y-1">
                <p className="text-sm font-medium text-foreground">No punted markdown files</p>
                <p className="text-xs text-muted-foreground">
                  Click <strong>Punt</strong> on any actionable task inside a screen to save it to <code className="font-mono">.maistro/deferred/</code>.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border/70 border-b border-border/70">
                {filteredFiles.map((it) => {
                  const isOpen = Boolean(expandedFiles[it.filePath]);
                  const prioKey = (it.priority || "").toLowerCase();
                  const screenHref =
                    it.screenId && it.workspace
                      ? `/w/${encodeURIComponent(it.workspace)}/${encodeURIComponent(it.screenId)}`
                      : null;
                  return (
                    <article key={it.filePath} className="px-6 py-3.5 hover:bg-accent/15 transition-colors">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {prioKey && prioKey !== "none" && (
                              <Badge className={cn("px-1.5 py-0 font-mono text-[10px] uppercase", PRIO_BADGE[prioKey] || "")}>
                                {prioKey}
                              </Badge>
                            )}
                            <h2 className="text-[13.5px] font-semibold text-foreground">{it.title}</h2>
                            <Badge variant="outline" className="px-1.5 py-0 font-mono text-[10px] text-muted-foreground">
                              #{it.workspace}
                            </Badge>
                            {it.deferredAt && (
                              <span className="text-[11px] text-muted-foreground">
                                {formatRelativeTime(Date.parse(it.deferredAt))}
                              </span>
                            )}
                          </div>
                          <p className="font-mono text-[10.5px] text-muted-foreground truncate">{it.filePath}</p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => setExpandedFiles((p) => ({ ...p, [it.filePath]: !p[it.filePath] }))}
                          >
                            {isOpen ? "Hide" : "Details"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => void handleCopyFile(it)}
                          >
                            {copiedPath === it.filePath ? (
                              <>
                                <Check className="size-3 text-emerald-500" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="size-3" />
                                Copy Prompt
                              </>
                            )}
                          </Button>
                          {screenHref && (
                            <Button type="button" variant="ghost" size="xs" className="h-6 px-2 text-[11px]" asChild>
                              <a
                                href={screenHref}
                                onClick={(e) => {
                                  if (isModifiedClick(e)) return;
                                  e.preventDefault();
                                  onNavigate(screenHref);
                                }}
                              >
                                <ExternalLink className="size-3" />
                                Source
                              </a>
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="h-6 w-6 text-muted-foreground hover:text-rose-500"
                            onClick={() => void handleDeleteFile(it.filePath)}
                            aria-label={`Remove ${it.title}`}
                            title="Move deferred file to Trash"
                          >
                            <Trash2 className="size-3" />
                          </Button>
                        </div>
                      </div>

                      {isOpen && (
                        <div
                          className="palette-prose mt-3 border-l-2 border-border pl-3 text-xs"
                          dangerouslySetInnerHTML={{ __html: renderMarkdown(it.body) }}
                        />
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
