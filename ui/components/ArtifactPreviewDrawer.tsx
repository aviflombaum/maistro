import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  Globe,
  Loader2,
  Maximize2,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { ArtifactRef } from "../../src/types.ts";
import { copyToClipboard, formatRelativeTime, getArtifactDisplayName } from "../lib/helpers.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { openArtifact, readArtifact, type ArtifactReadResult } from "../lib/ws.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

interface ArtifactPreviewDrawerProps {
  artifact: ArtifactRef | null;
  theme: "dark" | "light";
  onClose: () => void;
  onRemove?: (artifact: ArtifactRef) => void;
  onToast?: (kind: "success" | "error", message: string) => void;
}

type MarkdownSegment =
  | { kind: "markdown"; text: string }
  | { kind: "mermaid"; code: string };

function splitMarkdownWithMermaid(source: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  const regex = /```mermaid[ \t]*\r?\n([\s\S]*?)```/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    if (match.index > lastIndex) {
      const text = source.slice(lastIndex, match.index);
      if (text.trim()) segments.push({ kind: "markdown", text });
    }
    const code = (match[1] ?? "").trim();
    if (code) {
      segments.push({ kind: "mermaid", code });
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < source.length) {
    const tail = source.slice(lastIndex);
    if (tail.trim()) segments.push({ kind: "markdown", text: tail });
  }
  return segments;
}

let lastPreviewMermaidTheme: string | null = null;

function InlineMermaidDiagram({ code, theme }: { code: string; theme: "dark" | "light" }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void import("mermaid")
      .then(async (mod) => {
        if (cancelled) return;
        const mermaid = mod.default;
        if (lastPreviewMermaidTheme !== theme) {
          lastPreviewMermaidTheme = theme;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: theme === "dark" ? "dark" : "default",
            themeVariables:
              theme === "dark"
                ? {
                    background: "#0c0e14",
                    primaryColor: "#1e2230",
                    primaryTextColor: "#eef2f6",
                    primaryBorderColor: "#6366f1",
                    lineColor: "#64748b",
                    secondaryColor: "#171b26",
                    tertiaryColor: "#12151e",
                  }
                : {
                    background: "#f8fafc",
                    primaryColor: "#eef2ff",
                    primaryTextColor: "#0f172a",
                    primaryBorderColor: "#4f46e5",
                    lineColor: "#64748b",
                  },
          });
        }
        const renderId = `art_mmd_${uid}_${theme}_${Date.now().toString(36)}`;
        const res = await mermaid.render(renderId, code);
        if (!cancelled) {
          setSvg(res.svg);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSvg(null);
          setError(err instanceof Error ? err.message : "Failed to render Mermaid diagram");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code, theme, uid]);

  if (error) {
    return (
      <div className="my-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
        <div className="mb-1.5 font-medium text-amber-700 dark:text-amber-300">
          Mermaid render error: {error}
        </div>
        <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">
          {code}
        </pre>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="my-3 flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-4 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        Rendering Mermaid diagram…
      </div>
    );
  }

  return (
    <>
      <div className="group relative my-3 rounded-lg border border-border bg-background/80 p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Mermaid Diagram
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setZoomed(true)}
            className="h-6 gap-1 px-1.5 text-[10.5px] text-muted-foreground hover:text-foreground"
          >
            <Maximize2 className="size-3" />
            Zoom
          </Button>
        </div>
        <div
          className="overflow-x-auto [&_svg]:mx-auto [&_svg]:max-w-full [&_svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>

      <Dialog open={zoomed} onOpenChange={setZoomed}>
        <DialogContent className="max-w-[92vw] w-[92vw] max-h-[88vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-sm">Mermaid Diagram</DialogTitle>
          </DialogHeader>
          <div
            className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-background p-4 [&_svg]:mx-auto [&_svg]:max-w-none"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ArtifactPreviewDrawer({
  artifact,
  theme,
  onClose,
  onRemove,
  onToast,
}: ArtifactPreviewDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ArtifactReadResult | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [copied, setCopied] = useState(false);

  const isUrl = artifact ? artifact.kind === "url" || /^https?:\/\//i.test(artifact.path) : false;
  const isMarkdown = artifact
    ? artifact.kind === "markdown" || /\.(md|mdx|markdown)$/i.test(artifact.path)
    : false;

  const fetchContent = useCallback(async (art: ArtifactRef) => {
    if (art.kind === "url" || /^https?:\/\//i.test(art.path)) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const res = await readArtifact(art.path);
    setData(res);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!artifact) {
      setData(null);
      return;
    }
    setRawMode(false);
    void fetchContent(artifact);
  }, [artifact, fetchContent]);

  useEffect(() => {
    if (!artifact) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [artifact, onClose]);

  const markdownSegments = useMemo(() => {
    if (!isMarkdown || !data?.ok || !data.content) return [];
    return splitMarkdownWithMermaid(data.content);
  }, [isMarkdown, data]);

  if (!artifact) return null;

  const displayName = getArtifactDisplayName(artifact);

  const handleOpen = async (reveal = false) => {
    const res = await openArtifact(artifact.path, { reveal });
    if (!res.ok) {
      onToast?.("error", res.error || "Failed to open artifact");
    } else if (reveal) {
      onToast?.("success", "Revealed in Finder");
    }
  };

  const handleCopy = async () => {
    if (await copyToClipboard(artifact.path)) {
      setCopied(true);
      onToast?.("success", "Copied artifact path");
      window.setTimeout(() => setCopied(false), 1400);
    }
  };

  return (
    <aside className="flex h-full w-[520px] max-w-[56vw] shrink-0 flex-col border-l border-border bg-background shadow-xl">
      {/* Header */}
      <div className="shrink-0 space-y-2 border-b border-border px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {isUrl ? (
              <Globe className="size-4 shrink-0 text-sky-500" />
            ) : isMarkdown ? (
              <FileText className="size-4 shrink-0 text-emerald-500" />
            ) : (
              <FileCode2 className="size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-foreground">{displayName}</h3>
              <p
                className="truncate font-mono text-[10.5px] text-muted-foreground"
                title={artifact.path}
              >
                {artifact.path}
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close artifact preview"
          >
            <X className="size-3.5" />
          </Button>
        </div>

        {/* Action bar */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="default"
            size="xs"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={() => void handleOpen(false)}
          >
            <ExternalLink className="size-3" />
            Open
          </Button>

          {!isUrl && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() => void handleOpen(true)}
            >
              <FolderOpen className="size-3" />
              Finder
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="xs"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={() => void handleCopy()}
          >
            {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
            Copy Path
          </Button>

          {isMarkdown && data?.ok && !data.binary && (
            <Button
              type="button"
              variant={rawMode ? "secondary" : "outline"}
              size="xs"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() => setRawMode((r) => !r)}
            >
              <Code2 className="size-3" />
              {rawMode ? "Rendered" : "Raw"}
            </Button>
          )}

          <div className="ml-auto flex items-center gap-1">
            {data?.ok && (
              <span className="font-mono text-[10px] text-muted-foreground">
                {formatBytes(data.size)}
                {data.mtimeMs ? ` · ${formatRelativeTime(data.mtimeMs)}` : ""}
              </span>
            )}
            {!isUrl && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => void fetchContent(artifact)}
                    disabled={loading}
                    aria-label="Reload file"
                  >
                    <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Reload from disk</TooltipContent>
              </Tooltip>
            )}
            {onRemove && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => onRemove(artifact)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label="Unlink artifact"
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Remove link from this screen (keeps file on disk)</TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {isUrl ? (
          <div className="rounded-lg border border-border bg-muted/30 p-4 text-xs text-muted-foreground space-y-2">
            <p className="font-medium text-foreground">External URL Artifact</p>
            <p className="break-all font-mono text-[11px]">{artifact.path}</p>
            <Button type="button" size="xs" onClick={() => void handleOpen(false)}>
              <ExternalLink className="size-3" />
              Open in Browser
            </Button>
          </div>
        ) : loading ? (
          <div className="flex items-center gap-2 py-12 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Reading file from disk…
          </div>
        ) : !data?.ok ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-xs space-y-2">
            <div className="flex items-center gap-1.5 font-medium text-destructive">
              <AlertCircle className="size-4 shrink-0" />
              {data?.error || "Could not read file"}
            </div>
            <p className="break-all font-mono text-[11px] text-muted-foreground">{artifact.path}</p>
            {onRemove && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onRemove(artifact)}
              >
                <Trash2 className="size-3" />
                Remove broken link
              </Button>
            )}
          </div>
        ) : data.binary ? (
          <div className="rounded-lg border border-border bg-muted/30 p-4 text-xs text-muted-foreground space-y-2">
            <p className="font-medium text-foreground">Binary file ({formatBytes(data.size)})</p>
            <p>Inline text preview is unavailable for binary files. Use Open or Finder above.</p>
          </div>
        ) : isMarkdown && !rawMode ? (
          <>
            {data.truncated && (
              <div className="mb-3 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                Showing first 512 KB. Click Open to view the full file.
              </div>
            )}
            <div className="space-y-3">
              {markdownSegments.map((seg, idx) =>
                seg.kind === "mermaid" ? (
                  <InlineMermaidDiagram key={idx} code={seg.code} theme={theme} />
                ) : (
                  <div
                    key={idx}
                    className="palette-prose text-[13px] leading-relaxed"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(seg.text) }}
                  />
                ),
              )}
            </div>
          </>
        ) : (
          <>
            {data.truncated && (
              <div className="mb-3 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                Showing first 512 KB. Click Open to view the full file.
              </div>
            )}
            <pre className="whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted/30 p-3 font-mono text-[11.5px] leading-relaxed text-foreground/90">
              {data.content}
            </pre>
          </>
        )}
      </div>
    </aside>
  );
}
