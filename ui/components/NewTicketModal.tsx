import { useEffect, useState } from "react";
import { CornerUpRight, Inbox, Plus, Trash2, X } from "lucide-react";
import type { ItemPriority, ScreenRecord, ScreenUpdatePatch, WorkspaceSummary } from "../../src/types.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx";

interface NewTicketModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: WorkspaceSummary[];
  defaultWorkspace?: string;
  defaultDestination?: "inbox" | "backlog";
  onUpdateScreen: (screenId: string, patch: ScreenUpdatePatch) => void;
  onNavigate: (path: string) => void;
}

export function NewTicketModal({
  open,
  onOpenChange,
  workspaces,
  defaultWorkspace,
  defaultDestination = "inbox",
  onUpdateScreen,
  onNavigate,
}: NewTicketModalProps) {
  const [title, setTitle] = useState("");
  const [workspace, setWorkspace] = useState(defaultWorkspace || workspaces[0]?.slug || "general");
  const [priority, setPriority] = useState<ItemPriority | "none">("p1");
  const [destination, setDestination] = useState<"inbox" | "backlog">(defaultDestination);
  const [notes, setNotes] = useState("");
  const [subtaskDraft, setSubtaskDraft] = useState("");
  const [subtasks, setSubtasks] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setWorkspace(defaultWorkspace || workspaces[0]?.slug || "general");
    setDestination(defaultDestination);
    setError(null);
  }, [open, defaultWorkspace, defaultDestination, workspaces]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  if (!open) return null;

  const addSubtask = () => {
    const trimmed = subtaskDraft.trim();
    if (!trimmed) return;
    setSubtasks((prev) => [...prev, trimmed]);
    setSubtaskDraft("");
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle || submitting) return;
    setSubmitting(true);
    setError(null);
    const cleanWs = workspace.trim() || "general";
    const allTasks = [...subtasks, ...(subtaskDraft.trim() ? [subtaskDraft.trim()] : [])];
    const blocks =
      allTasks.length > 0
        ? allTasks.map((t, idx) => ({
            id: `task-${idx + 1}`,
            kind: "task" as const,
            title: t,
          }))
        : [
            {
              id: "task-1",
              kind: "task" as const,
              title: cleanTitle,
              ...(notes.trim() ? { summary: notes.trim() } : {}),
            },
          ];

    try {
      const res = await fetch("/api/screens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "show",
          workspace: cleanWs,
          ...(priority !== "none" ? { priority } : {}),
          spec: {
            title: cleanTitle,
            blocks,
          },
        }),
      });
      const data = (await res.json()) as { ok?: boolean; screen?: ScreenRecord; error?: string };
      if (!res.ok || !data.screen) {
        setError(data.error || "Failed to create ticket");
        return;
      }

      const patch: ScreenUpdatePatch = {};
      if (destination === "backlog") patch.status = "deferred";
      if (priority !== "none") patch.priority = priority;
      if (notes.trim()) patch.notes = notes.trim();
      if (Object.keys(patch).length > 0) {
        onUpdateScreen(data.screen.id, patch);
      }

      setTitle("");
      setNotes("");
      setSubtasks([]);
      setSubtaskDraft("");
      onOpenChange(false);

      if (destination === "backlog") {
        onNavigate("/deferred");
      } else {
        onNavigate(`/w/${encodeURIComponent(data.screen.workspace)}/${encodeURIComponent(data.screen.id)}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[10vh] backdrop-blur-[1px]"
      onClick={() => onOpenChange(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New Ticket"
        className="w-full max-w-lg rounded-xl border border-border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Plus className="size-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">New Ticket / To-Do</h2>
          </div>
          <Button type="button" variant="ghost" size="icon-xs" onClick={() => onOpenChange(false)}>
            <X className="size-3.5" />
          </Button>
        </div>

        <div className="space-y-3.5 p-4">
          {error && (
            <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">Title</label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What needs to get done?"
              className="h-9 text-sm"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">Workspace</label>
              <Input
                value={workspace}
                onChange={(e) => setWorkspace(e.target.value)}
                placeholder="general"
                list="new-ticket-workspaces"
                className="h-8 font-mono text-xs"
              />
              <datalist id="new-ticket-workspaces">
                {workspaces.map((w) => (
                  <option key={w.slug} value={w.slug} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">Priority</label>
              <Select value={priority} onValueChange={(v) => setPriority(v as ItemPriority | "none")}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="p0">P0 · Urgent</SelectItem>
                  <SelectItem value="p1">P1 · High</SelectItem>
                  <SelectItem value="p2">P2 · Normal</SelectItem>
                  <SelectItem value="p3">P3 · Low</SelectItem>
                  <SelectItem value="none">No priority</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">Destination</label>
              <div className="grid grid-cols-2 rounded-md border border-input bg-muted/40 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setDestination("inbox")}
                  className={cn(
                    "inline-flex items-center justify-center gap-1 rounded px-2 py-1 font-medium transition-colors cursor-pointer",
                    destination === "inbox"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Inbox className="size-3" />
                  Inbox
                </button>
                <button
                  type="button"
                  onClick={() => setDestination("backlog")}
                  className={cn(
                    "inline-flex items-center justify-center gap-1 rounded px-2 py-1 font-medium transition-colors cursor-pointer",
                    destination === "backlog"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <CornerUpRight className="size-3" />
                  Backlog
                </button>
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Notes / Context (optional)
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Details, links, acceptance criteria, or revisit date…"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Sub-tasks (optional — press Enter to add)
            </label>
            <div className="flex items-center gap-1.5">
              <Input
                value={subtaskDraft}
                onChange={(e) => setSubtaskDraft(e.target.value)}
                placeholder="Add an executable sub-task…"
                className="h-8 text-xs"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
                    e.preventDefault();
                    addSubtask();
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
              <Button type="button" variant="outline" size="sm" className="h-8" onClick={addSubtask}>
                <Plus className="size-3.5" />
                Add
              </Button>
            </div>
            {subtasks.length > 0 && (
              <ul className="mt-2 space-y-1">
                {subtasks.map((task, idx) => (
                  <li
                    key={`${task}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1 text-xs"
                  >
                    <span className="truncate">{task}</span>
                    <button
                      type="button"
                      onClick={() => setSubtasks((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-muted-foreground hover:text-destructive cursor-pointer"
                      aria-label={`Remove ${task}`}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-border px-4 py-2.5">
          <span className="text-[11px] text-muted-foreground">
            Press <kbd className="rounded border border-border bg-muted px-1 font-mono text-[10px]">⌘↵</kbd> to create
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!title.trim() || submitting}
              onClick={() => void handleSubmit()}
            >
              {submitting ? "Creating…" : destination === "backlog" ? "Add to Backlog" : "Create Ticket"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
