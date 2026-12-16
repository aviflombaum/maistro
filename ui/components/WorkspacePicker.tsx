import { Check, FolderKanban, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { slugifyWorkspace, type WorkspaceSummary } from "../../src/types.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";

interface WorkspacePickerProps {
  workspaces: WorkspaceSummary[];
  currentWorkspace?: string;
  onSelect: (slug: string) => void;
  trigger: React.ReactNode;
  align?: "start" | "center" | "end";
}

export function WorkspacePicker({
  workspaces,
  currentWorkspace,
  onSelect,
  trigger,
  align = "start",
}: WorkspacePickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const slugs = useMemo(() => {
    const set = new Set<string>(workspaces.map((w) => w.slug));
    if (currentWorkspace) set.add(currentWorkspace);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [workspaces, currentWorkspace]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return slugs;
    return slugs.filter((s) => s.includes(q));
  }, [slugs, query]);

  const candidateSlug = query.trim() ? slugifyWorkspace(query) : "";
  const canCreate = Boolean(candidateSlug) && !slugs.includes(candidateSlug);

  const handleChoose = (slug: string) => {
    onSelect(slug);
    setQuery("");
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} className="w-60 p-2">
        <div className="space-y-2">
          <Input
            autoFocus
            placeholder="Search or create workspace…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (canCreate) {
                  handleChoose(candidateSlug);
                } else if (filtered[0]) {
                  handleChoose(filtered[0]);
                }
              }
            }}
            className="h-7 text-xs"
          />

          <div className="max-h-52 space-y-0.5 overflow-y-auto">
            {filtered.map((slug) => {
              const isSelected = slug === currentWorkspace;
              return (
                <button
                  key={slug}
                  type="button"
                  onClick={() => handleChoose(slug)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer hover:bg-accent hover:text-accent-foreground",
                    isSelected && "bg-accent/70 font-medium",
                  )}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono">#{slug}</span>
                  </span>
                  {isSelected && <Check className="size-3.5 shrink-0 text-primary" />}
                </button>
              );
            })}

            {filtered.length === 0 && !canCreate && (
              <div className="py-3 text-center text-[11px] text-muted-foreground">
                No matching workspaces
              </div>
            )}
          </div>

          {canCreate && (
            <div className="border-t border-border pt-1.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full justify-start font-mono text-xs"
                onClick={() => handleChoose(candidateSlug)}
              >
                <Plus className="size-3.5 text-primary" />
                Create #{candidateSlug}
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
