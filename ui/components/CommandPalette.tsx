import { Archive, BookCheck, CornerUpRight, Hash, Inbox, Layers, Plus, Search, Settings, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ScreenRecord, WorkspaceSummary } from "../../src/types.ts";
import { formatRelativeTime, getScreenTitle, STATUS_META } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "./ui/command.tsx";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: WorkspaceSummary[];
  screens: ScreenRecord[];
  onOpenNewTicket?: () => void;
  onNavigate: (path: string) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  workspaces,
  screens,
  onOpenNewTicket,
  onNavigate,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [ftsResults, setFtsResults] = useState<ScreenRecord[]>([]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setFtsResults([]);
      return;
    }
    const q = query.trim();
    if (q.length < 2) {
      setFtsResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=12`);
        const data = (await res.json()) as { ok?: boolean; screens?: ScreenRecord[] };
        if (!cancelled && data.ok && Array.isArray(data.screens)) {
          setFtsResults(data.screens);
        }
      } catch {}
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const pendingScreens = useMemo(
    () =>
      screens
        .filter((s) => !s.archivedAt && s.status === "pending")
        .sort((a, b) => b.createdAt - a.createdAt),
    [screens],
  );

  const recentScreens = useMemo(
    () =>
      screens
        .filter((s) => !s.archivedAt && s.status !== "pending")
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 15),
    [screens],
  );

  const go = (path: string) => {
    onOpenChange(false);
    onNavigate(path);
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder="Search all tickets, notes, PRs, or jump to a view…"
      />
      <CommandList>
        <CommandEmpty>No matching workspaces or screens.</CommandEmpty>

        {query.trim().length >= 2 && ftsResults.length > 0 && (
          <>
            <CommandGroup heading="Full-Text Matches">
              {ftsResults.map((s) => (
                <CommandItem
                  key={`fts-${s.id}`}
                  value={`${query} ${getScreenTitle(s)} ${s.workspace} ${s.id}`}
                  onSelect={() =>
                    go(`/w/${encodeURIComponent(s.workspace)}/${encodeURIComponent(s.id)}`)
                  }
                >
                  <Search className="size-3.5 shrink-0 text-primary" />
                  <span className="truncate font-medium">{getScreenTitle(s)}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                    <span className="font-mono">#{s.workspace}</span>
                    {s.archivedAt && <span className="text-[10px] opacity-70">archived</span>}
                    <span>{formatRelativeTime(s.updatedAt || s.createdAt)}</span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {pendingScreens.length > 0 && (
          <CommandGroup heading="Pending Asks">
            {pendingScreens.map((s) => (
              <CommandItem
                key={s.id}
                value={`pending ${getScreenTitle(s)} ${s.workspace} ${(s.tags ?? []).join(" ")} ${s.id}`}
                onSelect={() =>
                  go(`/w/${encodeURIComponent(s.workspace)}/${encodeURIComponent(s.id)}`)
                }
              >
                <Zap className="size-3.5 shrink-0 text-amber-400" />
                <span className="truncate font-medium">{getScreenTitle(s)}</span>
                <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="font-mono">#{s.workspace}</span>
                  <span>{formatRelativeTime(s.createdAt)}</span>
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {workspaces.length > 0 && (
          <>
            {pendingScreens.length > 0 && <CommandSeparator />}
            <CommandGroup heading="Workspaces">
              {workspaces.map((ws) => (
                <CommandItem
                  key={ws.slug}
                  value={`workspace ${ws.slug} ${ws.repoPath ?? ""}`}
                  onSelect={() => go(`/w/${encodeURIComponent(ws.slug)}`)}
                >
                  <Hash className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="font-mono">{ws.slug}</span>
                  <span className="ml-auto flex items-center gap-2 text-[11px] text-muted-foreground">
                    {ws.pendingCount > 0 && (
                      <span className="text-amber-500 font-medium">⚡{ws.pendingCount}</span>
                    )}
                    <span>{ws.screenCount} screens</span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        <CommandSeparator />
        <CommandGroup heading="Views">
          {onOpenNewTicket && (
            <CommandItem
              value="new ticket todo create task backlog"
              onSelect={() => {
                onOpenChange(false);
                onOpenNewTicket();
              }}
            >
              <Plus className="size-3.5 text-primary" />
              <span>New Ticket / To-Do</span>
              <kbd className="ml-auto rounded border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
                ⌘N
              </kbd>
            </CommandItem>
          )}
          <CommandItem value="view inbox active" onSelect={() => go("/inbox")}>
            <Inbox className="size-3.5 text-muted-foreground" />
            <span>Inbox</span>
          </CommandItem>
          <CommandItem value="view decisions log export" onSelect={() => go("/decisions")}>
            <BookCheck className="size-3.5 text-muted-foreground" />
            <span>Decisions Log</span>
          </CommandItem>
          <CommandItem value="view stale superseded dismissed" onSelect={() => go("/stale")}>
            <Layers className="size-3.5 text-muted-foreground" />
            <span>Stale / Superseded</span>
          </CommandItem>
          <CommandItem value="view archived" onSelect={() => go("/archived")}>
            <Archive className="size-3.5 text-muted-foreground" />
            <span>Archived</span>
          </CommandItem>
          <CommandItem value="view backlog deferred" onSelect={() => go("/deferred")}>
            <CornerUpRight className="size-3.5 text-muted-foreground" />
            <span>Backlog (Deferred)</span>
          </CommandItem>
          <CommandItem value="settings preferences config views features" onSelect={() => go("/settings")}>
            <Settings className="size-3.5 text-muted-foreground" />
            <span>Settings</span>
          </CommandItem>
        </CommandGroup>

        {recentScreens.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Recent Screens">
              {recentScreens.map((s) => (
                <CommandItem
                  key={s.id}
                  value={`screen ${getScreenTitle(s)} ${s.workspace} ${s.status} ${(s.tags ?? []).join(" ")}`}
                  onSelect={() =>
                    go(`/w/${encodeURIComponent(s.workspace)}/${encodeURIComponent(s.id)}`)
                  }
                >
                  <span
                    className={cn("size-2 shrink-0 rounded-full", STATUS_META[s.status].dotClass)}
                  />
                  <span className="truncate">{getScreenTitle(s)}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                    <span className="font-mono">#{s.workspace}</span>
                    <span>{formatRelativeTime(s.updatedAt)}</span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
