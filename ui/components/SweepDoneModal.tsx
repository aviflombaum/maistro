import { CheckCheck, ExternalLink, Loader2, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { formatRelativeTime, isModifiedClick } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { fetchSweepDoneCandidates, type SweepCandidate } from "../lib/ws.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Checkbox } from "./ui/checkbox.tsx";

interface SweepDoneModalProps {
  open: boolean;
  onClose: () => void;
  onConfirmDone: (screenIds: string[]) => void;
  onNavigate: (path: string) => void;
}

export function SweepDoneModal({
  open,
  onClose,
  onConfirmDone,
  onNavigate,
}: SweepDoneModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<SweepCandidate[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchSweepDoneCandidates().then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error || "Failed to scan screens");
        setCandidates([]);
        setSelected(new Set());
        return;
      }
      const list = res.candidates ?? [];
      setCandidates(list);
      // Pre-select high-confidence candidates
      setSelected(new Set(list.filter((c) => c.confidence === "high").map((c) => c.screenId)));
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirm = () => {
    if (selected.size === 0 || submitting) return;
    setSubmitting(true);
    try {
      onConfirmDone(Array.from(selected));
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const highCount = candidates.filter((c) => c.confidence === "high").length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <div className="flex size-7 items-center justify-center rounded-md bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <CheckCheck className="size-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">Sweep Done</h2>
              <p className="text-[11px] text-muted-foreground">
                Screens that look completed based on agent state, follow-ups, and review summaries
              </p>
            </div>
          </div>
          <Button variant="ghost" size="icon-xs" onClick={onClose} aria-label="Close">
            <X className="size-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>Scanning active screens and live agent sessions…</span>
            </div>
          ) : error ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          ) : candidates.length === 0 ? (
            <div className="py-12 text-center space-y-1.5">
              <Sparkles className="mx-auto size-5 text-emerald-500" />
              <p className="text-xs font-medium text-foreground">Everything looks up to date!</p>
              <p className="text-[11px] text-muted-foreground">
                No active screens look stale or already completed.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Selection controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  Found <strong className="text-foreground">{candidates.length}</strong> candidate
                  {candidates.length === 1 ? "" : "s"}
                  {highCount > 0 ? ` (${highCount} likely done)` : ""}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelected(new Set(candidates.map((c) => c.screenId)))}
                    className="hover:text-foreground cursor-pointer"
                  >
                    Select all
                  </button>
                  {highCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelected(
                          new Set(
                            candidates.filter((c) => c.confidence === "high").map((c) => c.screenId),
                          ),
                        )
                      }
                      className="hover:text-foreground cursor-pointer"
                    >
                      Likely only
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelected(new Set())}
                    className="hover:text-foreground cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {/* Candidate list */}
              <div className="divide-y divide-border/70 rounded-lg border border-border/80">
                {candidates.map((c) => {
                  const checked = selected.has(c.screenId);
                  const href = `/w/${encodeURIComponent(c.workspace)}/${encodeURIComponent(c.screenId)}`;
                  return (
                    <div
                      key={c.screenId}
                      onClick={() => toggle(c.screenId)}
                      className={cn(
                        "flex items-start gap-3 px-3.5 py-2.5 transition-colors cursor-pointer",
                        checked ? "bg-emerald-500/[0.05]" : "hover:bg-accent/35",
                      )}
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggle(c.screenId)}
                        onClick={(e) => e.stopPropagation()}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-foreground">{c.title}</span>
                          <Badge
                            className={cn(
                              "px-1.5 py-0 text-[9.5px]",
                              c.confidence === "high"
                                ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300",
                            )}
                          >
                            {c.confidence === "high" ? "Likely done" : "Possibly done"}
                          </Badge>
                          <span className="rounded bg-muted px-1.5 py-0 font-mono text-[10px] text-muted-foreground">
                            #{c.workspace}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {c.status} · {formatRelativeTime(c.updatedAt)}
                          </span>
                        </div>
                        <ul className="space-y-0.5 text-[11px] text-muted-foreground">
                          {c.reasons.map((r, i) => (
                            <li key={i} className="leading-snug">
                              • {r}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <a
                        href={href}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isModifiedClick(e)) return;
                          e.preventDefault();
                          onNavigate(href);
                          onClose();
                        }}
                        title="Open screen"
                        className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-border bg-muted/20 px-5 py-3">
          <span className="text-[11px] text-muted-foreground">
            {selected.size > 0
              ? `${selected.size} screen${selected.size === 1 ? "" : "s"} selected to mark Done`
              : "Select screens to move to Finished"}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={selected.size === 0 || submitting}
              onClick={handleConfirm}
              className="gap-1.5"
            >
              <CheckCheck className="size-3.5" />
              <span>
                Move {selected.size > 0 ? `${selected.size} ` : ""}to Done
              </span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
