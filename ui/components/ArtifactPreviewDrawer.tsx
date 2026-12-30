import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  Film,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  RefreshCw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { ArtifactRef } from "../../src/types.ts";
import { copyToClipboard, formatRelativeTime, getArtifactDisplayName } from "../lib/helpers.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { cn } from "../lib/utils.ts";
import { openArtifact, readArtifact, type ArtifactReadResult } from "../lib/ws.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

interface ArtifactPreviewDrawerProps {
  artifact: ArtifactRef | null;
  theme: "dark" | "light";
  width?: number;
  maximized?: boolean;
  isResizing?: boolean;
  onToggleMaximize?: () => void;
  onResizeStart?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onResetWidth?: () => void;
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

import { ensureMermaidInitialized } from "./FlowBlock.tsx";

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
        ensureMermaidInitialized(mermaid, theme);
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
  width = 520,
  maximized = false,
  isResizing = false,
  onToggleMaximize,
  onResizeStart,
  onResetWidth,
  onClose,
  onRemove,
  onToast,
}: ArtifactPreviewDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ArtifactReadResult | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [imageZoomActual, setImageZoomActual] = useState(false);
  const [copied, setCopied] = useState(false);

  const isUrl = artifact ? artifact.kind === "url" || /^https?:\/\//i.test(artifact.path) : false;
  const isMarkdown = artifact
    ? artifact.kind === "markdown" || /\.(md|mdx|markdown)$/i.test(artifact.path)
    : false;
  const isSvgWithSource = Boolean(
    artifact &&
      data?.ok &&
      data.previewKind === "image" &&
      typeof data.content === "string" &&
      (/\.svg$/i.test(artifact.path) || data.mimeType === "image/svg+xml"),
  );
  const isImagePreview = Boolean(
    data?.ok && data.previewKind === "image" && data.rawUrl && !(isSvgWithSource && rawMode),
  );
  const isPdfPreview = Boolean(data?.ok && data.previewKind === "pdf" && data.rawUrl);
  const isVideoPreview = Boolean(data?.ok && data.previewKind === "video" && data.rawUrl);
  const isAudioPreview = Boolean(data?.ok && data.previewKind === "audio" && data.rawUrl);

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
    setImageZoomActual(false);
    void fetchContent(artifact);
  }, [artifact, fetchContent]);

  useEffect(() => {
    if (!artifact) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (maximized && onToggleMaximize) {
          onToggleMaximize();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [artifact, maximized, onToggleMaximize, onClose]);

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

  const renderHeaderIcon = () => {
    if (isUrl) return <Globe className="size-4 shrink-0 text-sky-500" />;
    if (data?.previewKind === "image") return <ImageIcon className="size-4 shrink-0 text-violet-500" />;
    if (data?.previewKind === "pdf") return <FileText className="size-4 shrink-0 text-rose-500" />;
    if (data?.previewKind === "video") return <Film className="size-4 shrink-0 text-amber-500" />;
    if (data?.previewKind === "audio") return <Music className="size-4 shrink-0 text-indigo-500" />;
    if (isMarkdown) return <FileText className="size-4 shrink-0 text-emerald-500" />;
    return <FileCode2 className="size-4 shrink-0 text-muted-foreground" />;
  };

  return (
    <aside
      style={maximized ? undefined : { width: `${width}px` }}
      className={cn(
        "relative flex h-full flex-col bg-background shadow-xl",
        maximized ? "min-w-0 flex-1" : "shrink-0 border-l border-border",
      )}
    >
      {/* Left-edge drag splitter */}
      {!maximized && onResizeStart && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize artifact preview"
          title="Drag to resize · Double-click to reset"
          onPointerDown={onResizeStart}
          onDoubleClick={onResetWidth}
          className={cn(
            "absolute inset-y-0 -left-[3px] z-20 w-[5px] cursor-col-resize select-none transition-colors",
            isResizing ? "bg-primary/60" : "hover:bg-primary/40",
          )}
        />
      )}

      {/* Header */}
      <div className="shrink-0 space-y-2 border-b border-border px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {renderHeaderIcon()}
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

          <div className="flex shrink-0 items-center gap-0.5">
            {onToggleMaximize && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={onToggleMaximize}
                    aria-label={
                      maximized ? "Restore split layout" : "Expand preview full width"
                    }
                  >
                    {maximized ? (
                      <Minimize2 className="size-3.5" />
                    ) : (
                      <Maximize2 className="size-3.5" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {maximized ? "Restore split layout" : "Expand preview full width"}
                </TooltipContent>
              </Tooltip>
            )}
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

          {isImagePreview && (
            <Button
              type="button"
              variant={imageZoomActual ? "secondary" : "outline"}
              size="xs"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() => setImageZoomActual((z) => !z)}
            >
              {imageZoomActual ? (
                <>
                  <ZoomOut className="size-3" />
                  Fit
                </>
              ) : (
                <>
                  <ZoomIn className="size-3" />
                  Zoom In
                </>
              )}
            </Button>
          )}

          {isSvgWithSource && (
            <Button
              type="button"
              variant={rawMode ? "secondary" : "outline"}
              size="xs"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() => setRawMode((r) => !r)}
            >
              <Code2 className="size-3" />
              {rawMode ? "Preview" : "Source"}
            </Button>
          )}

          {isMarkdown && data?.ok && !data.binary && !isSvgWithSource && (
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
      <div
        className={cn(
          "min-h-0 flex-1",
          isPdfPreview
            ? "flex flex-col overflow-hidden"
            : isImagePreview || isVideoPreview || isAudioPreview
              ? "flex overflow-auto p-4"
              : "overflow-y-auto px-5 py-4",
        )}
      >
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
        ) : isImagePreview && data.rawUrl ? (
          <div
            className={cn(
              "flex min-h-full w-full rounded-lg border border-border/60 bg-muted/30 p-3",
              imageZoomActual ? "overflow-auto" : "items-center justify-center overflow-hidden",
            )}
          >
            <img
              src={data.rawUrl}
              alt={data.filename || displayName}
              onClick={() => setImageZoomActual((z) => !z)}
              title={imageZoomActual ? "Click to fit to panel" : "Click to view actual size (100%)"}
              className={cn(
                "m-auto rounded-sm select-none",
                imageZoomActual
                  ? "max-w-none cursor-zoom-out"
                  : "max-h-full max-w-full object-contain cursor-zoom-in",
              )}
            />
          </div>
        ) : isPdfPreview && data.rawUrl ? (
          <iframe
            src={data.rawUrl}
            title={data.filename || displayName}
            className={cn(
              "h-full w-full flex-1 border-0 bg-white",
              isResizing && "pointer-events-none",
            )}
          />
        ) : isVideoPreview && data.rawUrl ? (
          <div className="flex min-h-full w-full items-center justify-center rounded-lg border border-border/60 bg-muted/30 p-4">
            <video
              src={data.rawUrl}
              controls
              className="max-h-full max-w-full rounded-md shadow-sm"
            />
          </div>
        ) : isAudioPreview && data.rawUrl ? (
          <div className="flex min-h-full w-full items-center justify-center p-4">
            <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-xl border border-border bg-muted/30 p-6 text-center shadow-xs">
              <div className="flex size-12 items-center justify-center rounded-full border border-border bg-background">
                <Music className="size-5 text-primary" />
              </div>
              <div className="min-w-0 max-w-full space-y-0.5">
                <p className="truncate text-sm font-medium text-foreground">
                  {data.filename || displayName}
                </p>
                {data.size !== undefined && (
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {formatBytes(data.size)}
                    {data.mimeType ? ` · ${data.mimeType}` : ""}
                  </p>
                )}
              </div>
              <audio src={data.rawUrl} controls className="w-full max-w-md" />
            </div>
          </div>
        ) : data.binary && !data.previewKind ? (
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
