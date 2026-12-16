import type { DiffLineAnnotation, FileDiff, FileDiffMetadata } from "@pierre/diffs";
import { Check, Copy, MessageSquare, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DiffBlock as DiffBlockType } from "../../src/types.ts";
import { copyToClipboard } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Textarea } from "./ui/textarea.tsx";

interface DiffBlockProps {
  block: DiffBlockType;
  theme: "dark" | "light";
  comments: Record<string, string>;
  readOnly: boolean;
  onCommentChange: (key: string, value: string) => void;
}

interface LineCommentEntry {
  key: string;
  line: number;
  text: string;
}

function extractLineComments(blockId: string, comments: Record<string, string>): LineCommentEntry[] {
  const prefix = `${blockId}:L`;
  const entries: LineCommentEntry[] = [];
  for (const [k, v] of Object.entries(comments)) {
    if (!k.startsWith(prefix)) continue;
    const lineNum = Number(k.slice(prefix.length));
    if (Number.isFinite(lineNum) && lineNum > 0) {
      entries.push({ key: k, line: lineNum, text: v });
    }
  }
  entries.sort((a, b) => a.line - b.line);
  return entries;
}

function normalizeCandidateDiff(diffText: string, path?: string): string {
  const trimmed = diffText.trim();
  if (!trimmed) return "";
  if (
    !/^diff --git /m.test(trimmed) &&
    !/^---\s+/m.test(trimmed) &&
    /^@@\s+-\d+/m.test(trimmed)
  ) {
    const fname = path || "file.txt";
    return `--- a/${fname}\n+++ b/${fname}\n${trimmed}\n`;
  }
  return trimmed;
}

export function DiffBlockView({
  block,
  theme,
  comments,
  readOnly,
  onCommentChange,
}: DiffBlockProps) {
  const [diffStyle, setDiffStyle] = useState<"unified" | "split">("unified");
  const [activeLines, setActiveLines] = useState<number[]>([]);
  const [copied, setCopied] = useState(false);
  const [renderMode, setRenderMode] = useState<"loading" | "pierre" | "fallback">("loading");
  const hostRef = useRef<HTMLDivElement>(null);

  const lineComments = useMemo(
    () => extractLineComments(block.id, comments),
    [block.id, comments],
  );
  const lineCommentsKey = useMemo(
    () => lineComments.map((c) => `${c.line}:${c.text}`).join("|"),
    [lineComments],
  );
  const [debouncedCommentsKey, setDebouncedCommentsKey] = useState(lineCommentsKey);
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedCommentsKey(lineCommentsKey), 250);
    return () => window.clearTimeout(t);
  }, [lineCommentsKey]);

  const openLineNumbers = useMemo(() => {
    const set = new Set<number>(activeLines);
    for (const entry of lineComments) {
      if (entry.text.trim()) set.add(entry.line);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [activeLines, lineComments]);

  const toggleLineComment = (lineNumber: number) => {
    if (readOnly || !Number.isFinite(lineNumber) || lineNumber <= 0) return;
    setActiveLines((prev) =>
      prev.includes(lineNumber) ? prev.filter((n) => n !== lineNumber) : [...prev, lineNumber],
    );
  };

  useEffect(() => {
    const candidate = normalizeCandidateDiff(block.diff, block.path);
    if (!candidate) {
      setRenderMode("fallback");
      return;
    }

    let cancelled = false;
    const instances: FileDiff<string>[] = [];

    void import("@pierre/diffs")
      .then((mod) => {
        if (cancelled) return;
        const container = hostRef.current;
        if (!container) return;

        let files: FileDiffMetadata[] = [];
        try {
          const patches = mod.parsePatchFiles(candidate);
          for (const p of patches) {
            for (const f of p.files) {
              if (f.hunks && f.hunks.length > 0) {
                if (block.path && (!f.name || f.name === "file.txt")) {
                  f.name = block.path;
                }
                files.push(f);
              }
            }
          }
        } catch {
          files = [];
        }

        if (files.length === 0) {
          setRenderMode("fallback");
          return;
        }

        setRenderMode("pierre");
        container.innerHTML = "";

        const annotations: DiffLineAnnotation<string>[] = lineComments
          .filter((c) => c.text.trim().length > 0)
          .map((c) => ({
            side: "additions",
            lineNumber: c.line,
            metadata: c.text,
          }));

        for (const fileDiff of files) {
          const wrapper = document.createElement("div");
          container.appendChild(wrapper);

          const instance = new mod.FileDiff<string>({
            theme: { dark: "pierre-dark", light: "pierre-light" },
            themeType: theme,
            diffStyle,
            disableFileHeader: files.length === 1,
            overflow: "scroll",
            lineHoverHighlight: "both",
            onLineClick: ({ lineNumber }) => {
              toggleLineComment(lineNumber);
            },
            onLineNumberClick: ({ lineNumber }) => {
              toggleLineComment(lineNumber);
            },
            renderAnnotation: (ann) => {
              const el = document.createElement("div");
              el.style.cssText =
                "padding:6px 12px;margin:4px 8px;border-radius:6px;font-size:12px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.35);color:inherit;font-family:var(--font-sans);";
              el.textContent = `L${ann.lineNumber}: ${ann.metadata}`;
              return el;
            },
          });

          instance.render({
            fileDiff,
            containerWrapper: wrapper,
            lineAnnotations: files.length === 1 ? annotations : [],
          });
          instances.push(instance);
        }
      })
      .catch(() => {
        if (!cancelled) setRenderMode("fallback");
      });

    return () => {
      cancelled = true;
      for (const inst of instances) {
        try {
          inst.cleanUp();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [block.diff, block.path, theme, diffStyle, debouncedCommentsKey]);

  const handleCopy = async () => {
    if (await copyToClipboard(block.diff)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  const fallbackLines = useMemo(() => block.diff.split("\n"), [block.diff]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-xs text-muted-foreground">
          {block.path || "patch.diff"}
        </span>
        <div className="flex items-center gap-1.5">
          {renderMode === "pierre" && (
            <div
              className="inline-flex rounded-md border border-border bg-muted/60 p-0.5"
              role="group"
              aria-label="Diff layout"
            >
              <button
                type="button"
                className={cn(
                  "rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                  diffStyle === "unified"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setDiffStyle("unified")}
              >
                Unified
              </button>
              <button
                type="button"
                className={cn(
                  "rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                  diffStyle === "split"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setDiffStyle("split")}
              >
                Split
              </button>
            </div>
          )}
          <Button type="button" variant="ghost" size="xs" onClick={handleCopy}>
            {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>

      <div
        ref={hostRef}
        className={cn("pierre-host", renderMode === "fallback" && "hidden")}
      />

      {renderMode === "loading" && (
        <div className="rounded-lg border border-border bg-muted/30 px-3 py-4 text-xs text-muted-foreground">
          Loading diff viewer…
        </div>
      )}

      {renderMode === "fallback" && (
        <div className="overflow-x-auto rounded-lg border border-border bg-background font-mono text-xs leading-5">
          {fallbackLines.map((line, idx) => {
            const lineNum = idx + 1;
            const key = `${block.id}:L${lineNum}`;
            const hasComment = Boolean(comments[key]?.trim());
            const isAdd = line.startsWith("+") && !line.startsWith("+++");
            const isDel = line.startsWith("-") && !line.startsWith("---");
            const isHunk = line.startsWith("@@");
            return (
              <div
                key={idx}
                className={cn(
                  "flex cursor-pointer items-start gap-3 px-2.5 py-0.5 transition-colors hover:bg-accent/50",
                  isAdd && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                  isDel && "bg-rose-500/10 text-rose-700 dark:text-rose-300",
                  isHunk && "bg-sky-500/10 text-sky-700 dark:text-sky-300",
                  hasComment && "ring-1 ring-inset ring-amber-500/40",
                )}
                onClick={() => toggleLineComment(lineNum)}
                title={readOnly ? undefined : `Click to comment on line ${lineNum}`}
              >
                <span className="w-8 shrink-0 select-none text-right text-[11px] text-muted-foreground/70">
                  {lineNum}
                </span>
                <span className="whitespace-pre">{line || " "}</span>
              </div>
            );
          })}
        </div>
      )}

      {!readOnly && (
        <p className="text-[11px] text-muted-foreground">
          Click any line to attach a line-specific comment (
          <code className="font-mono text-[10px]">{block.id}:L#</code>).
        </p>
      )}

      {openLineNumbers.length > 0 && (
        <div className="space-y-2 pt-1">
          {openLineNumbers.map((lineNum) => {
            const key = `${block.id}:L${lineNum}`;
            const val = comments[key] ?? "";
            return (
              <div
                key={key}
                className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    <MessageSquare className="size-3" />
                    {block.path ? `${block.path}:L${lineNum}` : `Line ${lineNum}`}
                  </span>
                  {!readOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        onCommentChange(key, "");
                        setActiveLines((prev) => prev.filter((n) => n !== lineNum));
                      }}
                    >
                      <Trash2 className="size-3" />
                      Remove
                    </Button>
                  )}
                </div>
                {readOnly ? (
                  <div className="whitespace-pre-wrap text-xs text-foreground/90">{val}</div>
                ) : (
                  <Textarea
                    className="min-h-[56px] bg-background"
                    placeholder={`Comment on line ${lineNum}…`}
                    value={val}
                    onChange={(e) => onCommentChange(key, e.target.value)}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
