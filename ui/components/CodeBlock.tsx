import type { File as PierreFile, LineAnnotation } from "@pierre/diffs";
import { Check, Copy, MessageSquare, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CodeBlock as CodeBlockType } from "../../src/types.ts";
import { copyToClipboard } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Textarea } from "./ui/textarea.tsx";

interface CodeBlockProps {
  block: CodeBlockType;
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

export function CodeBlockView({
  block,
  theme,
  comments,
  readOnly,
  onCommentChange,
}: CodeBlockProps) {
  const [activeLines, setActiveLines] = useState<number[]>([]);
  const [copied, setCopied] = useState(false);
  const [pierreFailed, setPierreFailed] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);

  const startLine = block.startLine && block.startLine > 1 ? block.startLine : 1;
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

  const usePierre = startLine === 1 && !pierreFailed;

  useEffect(() => {
    if (!usePierre) return;
    let cancelled = false;
    let instance: PierreFile<string> | null = null;

    void import("@pierre/diffs")
      .then((mod) => {
        if (cancelled) return;
        const container = hostRef.current;
        if (!container) return;

        container.innerHTML = "";
        const annotations: LineAnnotation<string>[] = lineComments
          .filter((c) => c.text.trim().length > 0)
          .map((c) => ({
            lineNumber: c.line,
            metadata: c.text,
          }));

        instance = new mod.File<string>({
          theme: { dark: "pierre-dark", light: "pierre-light" },
          themeType: theme,
          disableFileHeader: true,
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
          file: {
            name: block.path || (block.lang ? `snippet.${block.lang}` : "snippet.txt"),
            contents: block.code,
            lang: block.lang as never,
          },
          containerWrapper: container,
          lineAnnotations: annotations,
        });
      })
      .catch(() => {
        if (!cancelled) setPierreFailed(true);
      });

    return () => {
      cancelled = true;
      try {
        instance?.cleanUp();
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [usePierre, block.code, block.path, block.lang, theme, debouncedCommentsKey]);

  const handleCopy = async () => {
    if (await copyToClipboard(block.code)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  const rawLines = useMemo(() => block.code.split("\n"), [block.code]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-xs text-muted-foreground">
          {block.path || block.lang || "code"}
          {startLine > 1 ? ` (from L${startLine})` : ""}
        </span>
        <Button type="button" variant="ghost" size="xs" onClick={handleCopy}>
          {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>

      {usePierre ? (
        <div ref={hostRef} className="pierre-host" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-background font-mono text-xs leading-5">
          {rawLines.map((line, idx) => {
            const lineNum = startLine + idx;
            const key = `${block.id}:L${lineNum}`;
            const hasComment = Boolean(comments[key]?.trim());
            return (
              <div
                key={idx}
                className={cn(
                  "flex cursor-pointer items-start gap-3 px-2.5 py-0.5 transition-colors hover:bg-accent/50",
                  hasComment && "bg-amber-500/10 ring-1 ring-inset ring-amber-500/35",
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
