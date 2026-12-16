import { useEffect, useMemo, useState } from "react";
import { Check, Compass, Search, Sparkles, X, Zap } from "lucide-react";
import type { PaletteBlock, ScreenRecord } from "../../src/types.ts";
import { cn } from "../lib/utils.ts";
import { fetchSkillSuggestions, type SuggestedSkill } from "../lib/ws.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Textarea } from "./ui/textarea.tsx";

interface ResearchDrawerProps {
  open: boolean;
  screen: ScreenRecord;
  block: PaletteBlock | null;
  initialPrompt: string;
  submitting: boolean;
  onClose: () => void;
  onLaunch: (payload: {
    itemId: string;
    depth: "quick" | "codebase" | "deep";
    prompt: string;
    skills: string[];
  }) => void;
}

const DEPTH_OPTIONS: Array<{
  value: "quick" | "codebase" | "deep";
  label: string;
  hint: string;
}> = [
  { value: "quick", label: "Quick Sweep", hint: "Fast targeted lookup" },
  { value: "codebase", label: "Codebase + Docs", hint: "Read repo & system docs" },
  { value: "deep", label: "Deep Web + Arch", hint: "External research + tradeoffs" },
];

export function ResearchDrawer({
  open,
  screen,
  block,
  initialPrompt,
  submitting,
  onClose,
  onLaunch,
}: ResearchDrawerProps) {
  const [depth, setDepth] = useState<"quick" | "codebase" | "deep">("codebase");
  const [prompt, setPrompt] = useState("");
  const [suggested, setSuggested] = useState<SuggestedSkill[]>([]);
  const [allSkills, setAllSkills] = useState<SuggestedSkill[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [skillFilter, setSkillFilter] = useState("");

  const repoPath = screen.repoPath || screen.provenance?.cwd;

  useEffect(() => {
    if (!open || !block) return;
    setPrompt(initialPrompt);
    setSelectedSkills([]);
    setSkillFilter("");
    const query = [block.title, block.summary, block.description, screen.title]
      .filter(Boolean)
      .join(" ");
    let active = true;
    void fetchSkillSuggestions(query, repoPath).then((res) => {
      if (!active || !res.ok) return;
      setSuggested(res.suggested ?? []);
      setAllSkills(res.all ?? []);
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
      aria-label="Research item drawer"
      className="flex h-full w-[390px] shrink-0 flex-col border-l border-border bg-background shadow-xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <Compass className="size-4 shrink-0 text-sky-500" />
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold text-foreground">
              Dig Deeper / Research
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
          aria-label="Close research drawer"
        >
          <X className="size-4" />
        </Button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* Depth */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">Research Depth</label>
          <div className="grid grid-cols-3 gap-1.5">
            {DEPTH_OPTIONS.map((opt) => {
              const active = depth === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setDepth(opt.value)}
                  className={cn(
                    "rounded-md border px-2 py-2 text-left transition-colors cursor-pointer",
                    active
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-accent/50",
                  )}
                >
                  <div className="text-[11px] font-medium leading-tight">{opt.label}</div>
                  <div className="mt-0.5 text-[9.5px] opacity-75 leading-tight">{opt.hint}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom Prompt */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">
            Research Prompt / Question
          </label>
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="What specifically should the agent investigate, compare, or verify?"
            className="min-h-[96px] text-xs"
            autoFocus
          />
        </div>

        {/* Suggested Skills */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-foreground">
              <Sparkles className="size-3 text-primary" />
              Suggested Skills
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
              placeholder="Filter all installed skills (e.g. ce-pov, ce-explain)…"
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
              depth,
              prompt: prompt.trim(),
              skills: selectedSkills,
            })
          }
          className="h-8 text-xs"
        >
          <Zap className="size-3.5 fill-current" />
          {submitting ? "Launching…" : "Launch Research ⚡"}
        </Button>
      </div>
    </aside>
  );
}
