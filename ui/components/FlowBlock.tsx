import { ArrowRight, Maximize2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { FlowBlock as FlowBlockType } from "../../src/types.ts";
import { TONE_BADGE_CLASS } from "../lib/helpers.ts";
import { cn } from "../lib/utils.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog.tsx";

interface FlowBlockProps {
  block: FlowBlockType;
  theme: "dark" | "light";
}

let lastMermaidTheme: string | null = null;

export function FlowBlockView({ block, theme }: FlowBlockProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    const src = block.mermaid?.trim();
    if (!src) {
      setSvg(null);
      setError(null);
      return;
    }

    let cancelled = false;

    void import("mermaid")
      .then(async (mod) => {
        if (cancelled) return;
        const mermaid = mod.default;
        if (lastMermaidTheme !== theme) {
          lastMermaidTheme = theme;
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

        const renderId = `mmd_${uid}_${theme}_${Date.now().toString(36)}`;
        const res = await mermaid.render(renderId, src);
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
  }, [block.mermaid, theme, uid]);

  return (
    <div className="space-y-3">
      {Array.isArray(block.nodes) && block.nodes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {block.nodes.map((node, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="flex flex-col gap-1 rounded-lg border border-border bg-muted/40 px-3 py-2 min-w-[130px]">
                {node.tag && (
                  <Badge
                    className={cn(
                      "w-fit text-[10px]",
                      TONE_BADGE_CLASS[node.tone ?? "info"],
                    )}
                  >
                    {node.tag}
                  </Badge>
                )}
                <span className="text-xs font-medium text-foreground">{node.label}</span>
                {node.sub && (
                  <span className="text-[11px] text-muted-foreground">{node.sub}</span>
                )}
              </div>
              {i < (block.nodes?.length ?? 0) - 1 && (
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground/60" />
              )}
            </div>
          ))}
        </div>
      )}

      {block.mermaid && (
        <div className="relative rounded-lg border border-border bg-background/70 p-4">
          {svg && (
            <div className="mb-2 flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setZoomed(true)}
                title="Expand diagram"
              >
                <Maximize2 className="size-3" />
                Expand
              </Button>
            </div>
          )}
          {svg ? (
            <div
              className="mermaid-svg-host overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          ) : error ? (
            <div className="space-y-2">
              <div className="text-xs text-rose-500">Mermaid render note: {error}</div>
              <pre className="m-0 overflow-x-auto rounded bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap">
                {block.mermaid}
              </pre>
            </div>
          ) : (
            <div className="py-4 text-center text-xs text-muted-foreground">
              Rendering diagram…
            </div>
          )}
        </div>
      )}

      <Dialog open={zoomed && Boolean(svg)} onOpenChange={setZoomed}>
        <DialogContent className="max-w-[92vw] w-[1080px] max-h-[88vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{block.title || "Diagram"}</DialogTitle>
          </DialogHeader>
          {svg && (
            <div
              className="mermaid-svg-host flex-1 overflow-auto rounded-lg border border-border bg-background p-6"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
