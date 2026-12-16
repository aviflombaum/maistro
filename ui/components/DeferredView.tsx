import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, CornerUpRight, ExternalLink, RefreshCw, Search, Trash2 } from "lucide-react";
import { copyToClipboard, formatRelativeTime, isModifiedClick } from "../lib/helpers.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { cn } from "../lib/utils.ts";
import { deleteDeferredItem, fetchDeferredItems, type DeferredItem } from "../lib/ws.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

interface DeferredViewProps {
  onNavigate: (path: string) => void;
}

const PRIO_BADGE: Record<string, string> = {
  p0: "border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-300",
  p1: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
  p2: "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300",
  p3: "border-border bg-muted text-muted-foreground",
};

export function DeferredView({ onNavigate }: DeferredViewProps) {
  const [items, setItems] = useState<DeferredItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [failure, setFailure] = useState<{ path: string; message: string } | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchDeferredItems();
      if (res.ok && res.items) setItems(res.items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) =>
      [it.title, it.workspace, it.priority, it.body, it.filePath]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [items, search]);

  const handleDelete = async (filePath: string) => {
    setFailure(null);
    const res = await deleteDeferredItem(filePath);
    if (!res.ok) setFailure({ path: filePath, message: res.error || "Move to Trash failed" });
    if (res.ok) {
      setItems((prev) => prev.filter((it) => it.filePath !== filePath));
    }
  };

  const handleCopy = async (it: DeferredItem) => {
    const prompt = `Pick up deferred item "${it.title}" (#${it.workspace}, priority: ${it.priority}):\n\n${it.body}`;
    if (await copyToClipboard(prompt)) {
      setCopiedPath(it.filePath);
      window.setTimeout(() => setCopiedPath(null), 1600);
    }
  };

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border px-6 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
              <CornerUpRight className="size-4 text-primary" />
              Deferred Backlog
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
                {filtered.length}
              </span>
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Punted items saved in gitignored <code className="font-mono">.maistro/deferred/*.md</code> across your repos, sorted by priority.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search deferred…"
                className="h-8 pl-7 text-xs"
              />
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        {loading && items.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-muted-foreground">
            Scanning repos for deferred items…
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center space-y-1">
            <p className="text-sm font-medium text-foreground">No deferred items</p>
            <p className="text-xs text-muted-foreground">
              Click <strong>Punt</strong> on any actionable item to save it here for later.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/70 border-b border-border/70">
            {filtered.map((it) => {
              const isOpen = Boolean(expanded[it.filePath]);
              const prioKey = (it.priority || "").toLowerCase();
              const screenHref =
                it.screenId && it.workspace
                  ? `/w/${encodeURIComponent(it.workspace)}/${encodeURIComponent(it.screenId)}`
                  : null;
              return (
                <article key={it.filePath} className="px-6 py-3.5 hover:bg-accent/15 transition-colors">
                  {failure?.path === it.filePath && (
                    <p role="alert" className="mb-2 text-xs text-destructive">
                      {failure.message} <button className="underline" onClick={() => void handleDelete(it.filePath)}>Retry</button>
                    </p>
                  )}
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
                        onClick={() => setExpanded((p) => ({ ...p, [it.filePath]: !p[it.filePath] }))}
                      >
                        {isOpen ? "Hide" : "Details"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => void handleCopy(it)}
                      >
                        {copiedPath === it.filePath ? (
                          <>
                            <Check className="size-3 text-emerald-500" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" />
                            Copy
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
                        onClick={() => void handleDelete(it.filePath)}
                        aria-label={`Remove ${it.title}`}
                        title="Remove deferred file"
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
    </div>
  );
}
