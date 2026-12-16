import { useEffect, useMemo, useState } from "react";
import { Check, Copy, FolderPlus, Sparkles, X } from "lucide-react";
import type { PaletteBlock, ScreenRecord } from "../../src/types.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Textarea } from "./ui/textarea.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select.tsx";
import { copyToClipboard } from "../lib/helpers.ts";
import { createSkill, fetchSkillTargets, type SkillTarget } from "../lib/ws.ts";

interface CreateSkillDrawerProps {
  open: boolean;
  screen: ScreenRecord;
  block: PaletteBlock | null;
  blockComment: string;
  onClose: () => void;
  onCreated: (slug: string, skillPath: string) => void;
}

function slugifySkillName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^\d+\.\s*/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function defaultBodyForBlock(block: PaletteBlock, comment: string, screen: ScreenRecord): string {
  const lines: string[] = [];
  if (block.summary) lines.push(block.summary.trim());
  if (block.kind === "card" && block.details) {
    lines.push("", block.details.trim());
  }
  if (block.kind === "checklist" && block.items.length > 0) {
    lines.push("", "## Checklist", ...block.items.map((it) => `- ${it.label}${it.hint ? ` — ${it.hint}` : ""}`));
  }
  if (block.kind === "choice" && block.options.length > 0) {
    lines.push("", "## Options", ...block.options.map((o) => `- **${o.label}**${o.hint ? `: ${o.hint}` : ""}`));
  }
  if (comment.trim()) {
    lines.push("", "## Notes", comment.trim());
  }
  lines.push("", `_Seeded from mAIstro screen \`${screen.id}\` (#${screen.workspace})._`);
  return lines.join("\n").trim();
}

export function CreateSkillDrawer({
  open,
  screen,
  block,
  blockComment,
  onClose,
  onCreated,
}: CreateSkillDrawerProps) {
  const [targets, setTargets] = useState<SkillTarget[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<string>("custom");
  const [customPath, setCustomPath] = useState<string>("");
  const [name, setName] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [body, setBody] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdPath, setCreatedPath] = useState<string | null>(null);
  const [copiedBrief, setCopiedBrief] = useState(false);

  const repoPath = screen.repoPath || screen.provenance?.cwd;

  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetchSkillTargets(repoPath).then((res) => {
      if (!active || !res.ok || !res.targets) return;
      setTargets(res.targets);
      if (res.targets.length > 0) {
        setSelectedTarget(res.targets[0]!.path);
      }
    });
    return () => {
      active = false;
    };
  }, [open, repoPath]);

  useEffect(() => {
    if (!open || !block) return;
    setName(slugifySkillName(block.title || block.id));
    setDescription((block.summary || block.description || block.title || "").trim());
    setBody(defaultBodyForBlock(block, blockComment, screen));
    setError(null);
    setCreatedPath(null);
    setCopiedBrief(false);
  }, [open, block?.id, screen.id]);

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

  const effectiveTargetDir = selectedTarget === "__custom__" ? customPath.trim() : selectedTarget;
  const cleanSlug = useMemo(() => slugifySkillName(name), [name]);
  const previewPath = effectiveTargetDir && cleanSlug
    ? `${effectiveTargetDir.replace(/\/+$/, "")}/${cleanSlug}/SKILL.md`
    : "";

  if (!open || !block) return null;

  const handleCreate = async () => {
    if (!cleanSlug) {
      setError("Enter a valid skill name.");
      return;
    }
    if (!effectiveTargetDir) {
      setError("Choose a destination or enter a custom path.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await createSkill({
        name: cleanSlug,
        description: description.trim() || block.title || cleanSlug,
        targetDir: effectiveTargetDir,
        body,
        screenId: screen.id,
        itemId: block.id,
      });
      if (!res.ok) {
        setError(res.error || "Failed to create skill");
      } else if (res.skillPath && res.slug) {
        setCreatedPath(res.skillPath);
        onCreated(res.slug, res.skillPath);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyBrief = async () => {
    const brief = [
      `Create a thin, versioned skill named \`${cleanSlug || "new-skill"}\` at \`${previewPath || "<target-dir>/<slug>/SKILL.md"}\`.`,
      description.trim() ? `Description: ${description.trim()}` : "",
      "Keep SKILL.md concise with references/ and deterministic scripts/ where appropriate.",
      "",
      "Source context:",
      body,
    ]
      .filter(Boolean)
      .join("\n");
    if (await copyToClipboard(brief)) {
      setCopiedBrief(true);
      window.setTimeout(() => setCopiedBrief(false), 1800);
    }
  };

  return (
    <aside
      aria-label="Create skill drawer"
      className="flex h-full w-[380px] shrink-0 flex-col border-l border-border bg-background shadow-xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="size-4 shrink-0 text-primary" />
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold text-foreground">
              Create Skill from Item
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
          aria-label="Close skill drawer"
        >
          <X className="size-4" />
        </Button>
      </div>

      {/* Form body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">Skill Name (slug)</label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. research-dig-deeper"
            className="h-8 font-mono text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">Where to Define It</label>
          <Select value={selectedTarget} onValueChange={setSelectedTarget}>
            <SelectTrigger className="h-8 text-xs">
              <SelectValue placeholder="Choose skill location…" />
            </SelectTrigger>
            <SelectContent>
              {targets.map((t) => (
                <SelectItem key={t.path} value={t.path}>
                  <span className="flex flex-col">
                    <span className="font-medium">{t.label}</span>
                    <span className="font-mono text-[10px] text-muted-foreground">{t.path}</span>
                  </span>
                </SelectItem>
              ))}
              <SelectItem value="__custom__">
                <span className="flex items-center gap-1.5">
                  <FolderPlus className="size-3" />
                  Custom path…
                </span>
              </SelectItem>
            </SelectContent>
          </Select>

          {selectedTarget === "__custom__" && (
            <Input
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder="~/.agents/skills"
              className="mt-1.5 h-8 font-mono text-xs"
            />
          )}

          {previewPath && (
            <p className="break-all rounded bg-muted/60 px-2 py-1 font-mono text-[10px] text-muted-foreground">
              {previewPath}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">Description (frontmatter)</label>
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="When should agents activate this skill?"
            className="min-h-[64px] text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-foreground">Seed Instructions (SKILL.md body)</label>
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="min-h-[160px] font-mono text-[11px] leading-relaxed"
          />
        </div>

        {error && (
          <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {createdPath && (
          <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 space-y-1">
            <div className="flex items-center gap-1.5 font-medium">
              <Check className="size-3.5" />
              Skill scaffolded!
            </div>
            <div className="break-all font-mono text-[10.5px] opacity-90">{createdPath}</div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void handleCopyBrief()}
          className="h-8 text-xs"
        >
          {copiedBrief ? (
            <>
              <Check className="size-3.5 text-emerald-500" />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-3.5" />
              Copy Brief
            </>
          )}
        </Button>

        <Button
          type="button"
          size="sm"
          disabled={submitting || !cleanSlug || !effectiveTargetDir}
          onClick={() => void handleCreate()}
          className="h-8 text-xs"
        >
          <Sparkles className="size-3.5" />
          {submitting ? "Creating…" : "Create Skill"}
        </Button>
      </div>
    </aside>
  );
}
