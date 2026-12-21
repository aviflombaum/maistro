import { useEffect, useMemo, useState } from "react";
import { Check, Scale, Search, Sparkles, X, Zap } from "lucide-react";
import type { PaletteBlock, ReviewRequest, ScreenRecord } from "../../src/types.ts";
import { cn } from "../lib/utils.ts";
import { fetchSkillSuggestions, type SuggestedSkill } from "../lib/ws.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Textarea } from "./ui/textarea.tsx";

interface ReviewDrawerProps {
  open: boolean;
  screen: ScreenRecord;
  block: PaletteBlock | null;
  initialPrompt: string;
  submitting: boolean;
  onClose: () => void;
  onLaunch: (payload: { itemId: string } & ReviewRequest) => void;
}

const REVIEWERS: Array<{
  value: ReviewRequest["reviewer"];
  label: string;
  hint: string;
  defaultSkill?: string;
}> = [
  { value: "codex", label: "Codex", hint: "Invariants & edge cases", defaultSkill: "delegate-codex" },
  { value: "claude", label: "Claude", hint: "Design, UX & polish", defaultSkill: "delegate-claude" },
  { value: "gemini", label: "Gemini", hint: "Wide-context drift", defaultSkill: "delegate-agy" },
];

const LENSES: Array<{ value: ReviewRequest["lens"]; label: string }> = [
  { value: "invariants", label: "Invariants & Bugs" },
  { value: "ux", label: "Design & UX" },
  { value: "drift", label: "Arch & Drift" },
  { value: "general", label: "General Review" },
];

export function ReviewDrawer({
  open,
  screen,
  block,
  initialPrompt,
  submitting,
  onClose,
  onLaunch,
}: ReviewDrawerProps) {
  const [reviewer, setReviewer] = useState<ReviewRequest["reviewer"]>("codex");
  const [lens, setLens] = useState<ReviewRequest["lens"]>("invariants");
  const [prompt, setPrompt] = useState("");
  const [suggested, setSuggested] = useState<SuggestedSkill[]>([]);
  const [allSkills, setAllSkills] = useState<SuggestedSkill[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [skillFilter, setSkillFilter] = useState("");

  const repoPath = screen.repoPath || screen.provenance?.cwd;

  useEffect(() => {
    if (!open || !block) return;
    setPrompt(initialPrompt);
    setReviewer("codex");
    setLens("invariants");
    setSelectedSkills([]);
    setSkillFilter("");
    const query = [block.title, block.summary, block.description, screen.title]
      .filter(Boolean)
      .join(" ");
    let active = true;
    void fetchSkillSuggestions(query, repoPath, "review").then((res) => {
      if (!active || !res.ok) return;
      const fetchedAll = res.all ?? [];
      setSuggested(res.suggested ?? []);
      setAllSkills(fetchedAll);
      if (fetchedAll.some((s) => s.name === "delegate-codex")) {
        setSelectedSkills(["delegate-codex"]);
      }
    });
    return () => {
      active = false;
    };
  }, [open, block?.id, screen.id, repoPath]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleSelectReviewer = (next: ReviewRequest["reviewer"]) => {
    setReviewer(next);
    const meta = REVIEWERS.find((r) => r.value === next);
    const hasDefaultSkill = Boolean(
      meta?.defaultSkill && allSkills.some((s) => s.name === meta.defaultSkill),
    );
    setSelectedSkills((prev) => {
      const withoutDelegates = prev.filter((s) => s !== "delegate-claude" && s !== "delegate-codex");
      return hasDefaultSkill && meta?.defaultSkill
        ? [meta.defaultSkill, ...withoutDelegates]
        : withoutDelegates;
    });
  };

  const toggleSkill = (name: string) => {
    setSelectedSkills((prev) =>
      prev.includes(name) ? prev.filter((s) => s !== name) : [...prev, name],
    );
  };

  const visibleSkills = useMemo(() => {
    const q = skillFilter.trim().toLowerCase();
    if (!q) return suggested;
    return allSkills
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
      )
      .slice(0, 14);
  }, [skillFilter, suggested, allSkills]);

  if (!open || !block) return null;

  return (
    <aside
      aria-label="Cross-model review drawer"
      className="flex h-full w-[390px] shrink-0 flex-col border-l border-border bg-background shadow-xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <Scale className="size-4 shrink-0 text-violet-500" />
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold text-foreground">
              Cross-Model AI Critique
            </h2>
            <p className="truncate text-[11px] text-muted-foreground">
              {block.title || block.id}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label="Close review drawer"
        >
          <X className="size-4" />
        </Button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* Reviewer Model */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">Reviewer Model</label>
          <div className="grid grid-cols-3 gap-1.5">
            {REVIEWERS.map((r) => {
              const active = reviewer === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => handleSelectReviewer(r.value)}
                  className={cn(
                    "rounded-md border px-2 py-2 text-left transition-colors cursor-pointer",
                    active
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-accent/50",
                  )}
                >
                  <div className="text-[11px] font-medium leading-tight">{r.label}</div>
                  <div className="mt-0.5 text-[9.5px] opacity-75 leading-tight">{r.hint}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Review Lens */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">Review Lens</label>
          <div className="flex flex-wrap gap-1.5">
            {LENSES.map((l) => (
              <button
                key={l.value}
                type="button"
                onClick={() => setLens(l.value)}
                className={cn(
                  "rounded-md border px-2 py-1 text-[11px] transition-colors cursor-pointer",
                  lens === l.value
                    ? "border-primary bg-primary/10 font-medium text-foreground"
                    : "border-border text-muted-foreground hover:bg-accent/50",
                )}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>

        {/* Custom Prompt */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">
            Review Prompt / Focus
          </label>
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="What should the reviewer challenge, verify, or look closely at?"
            className="min-h-[84px] text-xs"
            autoFocus
          />
        </div>

        {/* Suggested Handoff & Review Skills */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-foreground">
              <Sparkles className="size-3 text-primary" />
              Handoff &amp; Review Skills
              {selectedSkills.length > 0 && (
                <span className="rounded bg-primary/15 px-1.5 py-0 font-mono text-[10px] text-primary">
                  {selectedSkills.length} selected
                </span>
              )}
            </label>
            {selectedSkills.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedSkills([])}
                className="text-[10.5px] text-muted-foreground hover:text-foreground cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={skillFilter}
              onChange={(e) => setSkillFilter(e.target.value)}
              placeholder="Filter skills (e.g. delegate-codex, ce-code-review)…"
              className="h-7 pl-7 text-xs"
            />
          </div>

          <div className="space-y-1">
            {visibleSkills.map((sk) => {
              const picked = selectedSkills.includes(sk.name);
              return (
                <button
                  key={sk.name}
                  type="button"
                  onClick={() => toggleSkill(sk.name)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors cursor-pointer",
                    picked
                      ? "border-primary/50 bg-primary/10"
                      : "border-border/70 bg-background hover:bg-accent/40",
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded border",
                      picked
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-input bg-background",
                    )}
                  >
                    {picked && <Check className="size-2.5 stroke-[2.75]" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] font-medium text-foreground">
                        {sk.name}
                      </span>
                      <span className="rounded bg-muted px-1 py-0 text-[9.5px] text-muted-foreground">
                        {sk.source}
                      </span>
                    </span>
                    {sk.description && (
                      <span className="mt-0.5 line-clamp-2 block text-[10.5px] leading-snug text-muted-foreground">
                        {sk.description}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
            {visibleSkills.length === 0 && (
              <p className="py-2 text-center text-[11px] text-muted-foreground">
                No matching skills found.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
        <Button type="button" variant="outline" size="sm" onClick={onClose} className="h-8 text-xs">
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={submitting}
          onClick={() =>
            onLaunch({
              itemId: block.id,
              reviewer,
              lens,
              prompt: prompt.trim(),
              skills: selectedSkills,
            })
          }
          className="h-8 text-xs"
        >
          <Zap className="size-3.5 fill-current" />
          {submitting ? "Launching…" : `Request ${reviewer[0]!.toUpperCase()}${reviewer.slice(1)} Critique ⚡`}
        </Button>
      </div>
    </aside>
  );
}
