import { ArrowUpRight, Check, Copy, Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { DecisionEntry, WorkspaceSummary } from "../../src/types.ts";
import { copyToClipboard, formatRelativeTime, isModifiedClick } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select.tsx";

interface DecisionsViewProps {
  workspaces: WorkspaceSummary[];
  userName?: string;
  onNavigate: (path: string) => void;
}

const KIND_STYLES: Record<DecisionEntry["kind"], string> = {
  choice: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  checklist: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
  comment: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  line_comment: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  note: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
  screen_note: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
};

export function DecisionsView({ workspaces, userName = "You", onNavigate }: DecisionsViewProps) {
  const [query, setQuery] = useState("");
  const [workspaceFilter, setWorkspaceFilter] = useState("__all__");
  const [entries, setEntries] = useState<DecisionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const effectiveWorkspace = workspaceFilter === "__all__" ? "" : workspaceFilter;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (effectiveWorkspace) params.set("workspace", effectiveWorkspace);
        if (query.trim()) params.set("q", query.trim());
        const qs = params.toString();
        const res = await fetch(`/api/decisions${qs ? `?${qs}` : ""}`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as DecisionEntry[] | { decisions?: DecisionEntry[] };
        const list = Array.isArray(data)
          ? data
          : Array.isArray(data.decisions)
            ? data.decisions
            : [];
        setEntries(list);
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          setError(err instanceof Error ? err.message : "Failed to load decisions");
        }
      } finally {
        setLoading(false);
      }
    }, 150);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, effectiveWorkspace]);

  const handleCopyMarkdown = async () => {
    try {
      const params = new URLSearchParams();
      if (effectiveWorkspace) params.set("workspace", effectiveWorkspace);
      const qs = params.toString();
      const res = await fetch(`/api/export${qs ? `?${qs}` : ""}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const contentType = res.headers.get("content-type") || "";
      let md = "";
      if (contentType.includes("application/json")) {
        const data = (await res.json()) as { markdown?: string };
        md = data.markdown ?? "";
      } else {
        md = await res.text();
      }
      if (await copyToClipboard(md)) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      const fallback = entries
        .map((e) => `- **[${e.workspace}] ${e.screenTitle}** (${e.kind} · ${e.label}): ${e.value}`)
        .join("\n");
      if (await copyToClipboard(fallback)) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    }
  };

  const handleLink = (href: string) => (e: React.MouseEvent) => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    onNavigate(href);
  };

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-background">
      {/* Header */}
      <div className="shrink-0 border-b border-border bg-background/95 px-6 py-4 backdrop-blur">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold tracking-tight text-foreground">
              Decisions Log
            </h1>
            <p className="text-xs text-muted-foreground">
              Settled choices, checklists, comments, line annotations, and screen notes across workspaces.
            </p>
          </div>
          <Button type="button" size="sm" onClick={handleCopyMarkdown}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            {copied ? "Copied Markdown" : "Copy Markdown"}
          </Button>
        </div>

        <div className="mx-auto mt-3 flex max-w-4xl items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              placeholder="Search decisions, comments, notes, or screen titles…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-8"
            />
          </div>
          <Select value={workspaceFilter} onValueChange={setWorkspaceFilter}>
            <SelectTrigger className="h-8 w-44" aria-label="Filter by workspace">
              <SelectValue placeholder="All workspaces" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All workspaces</SelectItem>
              {workspaces.map((ws) => (
                <SelectItem key={ws.slug} value={ws.slug}>
                  #{ws.slug}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-4xl space-y-2.5">
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              Could not load decisions: {error}
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              Loading decisions…
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card/40 px-6 py-12 text-center">
              <h3 className="text-sm font-medium text-foreground">No decisions found</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {query || effectiveWorkspace
                  ? "Try clearing your search or workspace filter."
                  : `Submit answers on any ask screen or add ${userName !== "You" ? `${userName}'s Notes` : "Notes"} and they will be indexed here automatically.`}
              </p>
            </div>
          ) : (
            entries.map((entry) => {
              const href = `/w/${encodeURIComponent(entry.workspace)}/${encodeURIComponent(entry.screenId)}`;
              return (
                <div
                  key={entry.id}
                  className="rounded-lg border border-border bg-card p-3.5 transition-colors hover:border-primary/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <Badge className={cn("text-[10px]", KIND_STYLES[entry.kind])}>
                        {entry.kind.replace("_", " ")}
                      </Badge>
                      <span className="truncate text-xs font-medium text-foreground">
                        {entry.label || entry.blockId}
                      </span>
                    </div>
                    <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                      #{entry.workspace}
                    </Badge>
                  </div>
                  <div className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
                    {entry.value}
                  </div>
                  <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
                    <a
                      href={href}
                      onClick={handleLink(href)}
                      className="inline-flex items-center gap-1 font-medium text-primary hover:underline truncate"
                    >
                      <span className="truncate">{entry.screenTitle || entry.screenId}</span>
                      <ArrowUpRight className="size-3 shrink-0" />
                    </a>
                    <span className="shrink-0">{formatRelativeTime(entry.createdAt)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
