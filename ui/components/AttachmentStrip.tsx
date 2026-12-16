import { ImagePlus, X } from "lucide-react";
import type { AttachmentRef } from "../../src/types.ts";

export function AttachmentStrip({
  attachments,
  uploading = false,
  onRemove,
}: {
  attachments: AttachmentRef[];
  uploading?: boolean;
  onRemove?: (id: string) => void;
}) {
  if (attachments.length === 0 && !uploading) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      {attachments.map((att) => (
        <div
          key={att.id}
          className="group/att relative overflow-hidden rounded-md border border-border/80 bg-muted/40"
        >
          <a
            href={att.url}
            target="_blank"
            rel="noreferrer"
            title={`Open ${att.filename} (${att.path})`}
            className="block"
          >
            <img
              src={att.url}
              alt={att.filename}
              className="h-14 max-w-[120px] object-cover transition-opacity group-hover/att:opacity-90"
            />
          </a>
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(att.id)}
              aria-label={`Remove ${att.filename}`}
              className="absolute right-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm opacity-0 transition-opacity hover:bg-destructive hover:text-destructive-foreground group-hover/att:opacity-100 cursor-pointer"
            >
              <X className="size-2.5" />
            </button>
          )}
        </div>
      ))}
      {uploading && (
        <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-[10.5px] text-muted-foreground">
          <ImagePlus className="size-3 animate-pulse" />
          Uploading image…
        </span>
      )}
    </div>
  );
}
