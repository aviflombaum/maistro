import { Send } from "lucide-react";
import { memo, useMemo, useState } from "react";
import type { AttachmentRef, PaletteBlock, ThreadMessage } from "../../src/types.ts";
import { formatRelativeTime } from "../lib/helpers.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { cn } from "../lib/utils.ts";
import { askItemQuestion } from "../lib/ws.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { Button } from "./ui/button.tsx";
import { Textarea } from "./ui/textarea.tsx";

// Keep one in-flight question per screen, even when its composer is collapsed.
export function useItemQuestion(
  screenId: string,
  showToast: (kind: "success" | "error", message: string) => void,
  saveDraft: (blockId: string, text: string, attachments?: AttachmentRef[]) => void,
) {
  const [askingItemId, setAskingItemId] = useState<string | null>(null);

  const ask = async (blockId: string, draft: string, images: AttachmentRef[]) => {
    const question = draft.trim();
    if ((!question && !images.length) || askingItemId) return;
    setAskingItemId(blockId);
    saveDraft(blockId, "", images.length ? [] : undefined);
    try {
      const res = await askItemQuestion(screenId, {
        itemId: blockId,
        question,
        ...(images.length ? { attachments: images } : {}),
      });
      if (!res.ok) throw new Error(res.error || "Failed to ask question");
      showToast(
        "success",
        res.mode === "waiter"
          ? "Sent question to waiting agent — reply will stream in"
          : res.mode === "cmux" || res.mode === "ghostty" || res.mode === "rex"
            ? `Sent question to live ${res.author || (res.mode === "ghostty" ? "Ghostty" : res.mode === "rex" ? "Rex" : "cmux")} agent — reply will appear in thread`
            : "Original agent offline — streaming answer from standalone read-only agent…",
      );
    } catch (err) {
      saveDraft(blockId, draft, images.length ? images : undefined);
      showToast("error", err instanceof Error ? err.message : "Failed to ask question");
    } finally {
      setAskingItemId(null);
    }
  };

  return { askingItemId, ask };
}

interface ItemThreadProps {
  block: PaletteBlock;
  threadMessages: ThreadMessage[];
  userName: string;
  commentOpen: boolean;
  blockComment: string;
  blockAttachments: AttachmentRef[];
  uploading: boolean;
  sending: boolean;
  inputRef: React.Ref<HTMLTextAreaElement>;
  onChange: (text: string) => void;
  onBlur: (text: string) => void;
  onPaste: React.ClipboardEventHandler<HTMLTextAreaElement>;
  onRemove: (id: string) => void;
  onSend: () => void;
}

const ThreadMessageBubble = memo(function ThreadMessageBubble({
  msg,
  userName,
}: {
  msg: ThreadMessage;
  userName: string;
}) {
  const renderedHtml = useMemo(() => (msg.text ? renderMarkdown(msg.text) : ""), [msg.text]);
  return (
    <div
      className={cn(
        "rounded-md border px-3 py-2 text-xs",
        msg.role === "user"
          ? "border-border/70 bg-muted/35"
          : "border-sky-500/25 bg-sky-500/[0.05]",
      )}
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
        <span className="font-semibold text-foreground/85">
          {msg.role === "user" ? userName : msg.author || "Agent"}
        </span>
        <span className="flex items-center gap-1.5">
          {msg.streaming && (
            <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400">
              <span className="size-1.5 rounded-full bg-sky-500 animate-pulse" />
              Streaming…
            </span>
          )}
          <span>{formatRelativeTime(msg.createdAt)}</span>
        </span>
      </div>
      {msg.text ? (
        <div
          className="palette-prose text-xs"
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
      ) : (
        <p className="text-xs italic text-muted-foreground">
          Thinking &amp; reading repo context…
        </p>
      )}
      {msg.attachments && msg.attachments.length > 0 && (
        <AttachmentStrip attachments={msg.attachments} />
      )}
    </div>
  );
});

export function ItemThread({
  block, threadMessages, userName, commentOpen, blockComment, blockAttachments,
  uploading, sending, inputRef, onChange, onBlur, onPaste, onRemove, onSend,
}: ItemThreadProps) {
  const hasThread = threadMessages.length > 0;
  if (!hasThread && !commentOpen) return null;
  const composer = commentOpen && (
    <div className={hasThread ? "pt-1 space-y-1.5" : "space-y-1.5"}>
      <Textarea
        autoGrow
        maxAutoGrowHeight={240}
        rows={1}
        ref={inputRef}
        className="min-h-[44px] bg-background/80 text-xs"
        placeholder={
          hasThread
            ? `Follow up or leave a comment on "${block.title || block.id}"…`
            : `Leave a comment on "${block.title || block.id}" (auto-saved & sent on Execute)…`
        }
        value={blockComment}
        onChange={(e) => onChange(e.target.value)}
        onPaste={onPaste}
        onBlur={(e) => onBlur(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (
            e.shiftKey &&
            e.key === "Enter" &&
            (blockComment.trim() || blockAttachments.length > 0)
          ) {
            e.preventDefault();
            e.stopPropagation();
            onSend();
          } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            onBlur(blockComment);
          }
        }}
      />
      <AttachmentStrip
        attachments={blockAttachments}
        uploading={uploading}
        onRemove={onRemove}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10.5px] text-muted-foreground">
          {blockComment.trim()
            ? "Comment auto-saved · paste images · ⇧↵ to ask agent"
            : "Passive comment (auto-saved) · paste images · or Ask Agent"}
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!blockComment.trim()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onBlur(blockComment)}
            className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            title="Save passive comment without invoking an agent (⌘↵)"
          >
            Save Comment
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={
              (!blockComment.trim() && blockAttachments.length === 0) ||
              sending
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSend}
            className="h-6 gap-1 px-2 text-[11px]"
            title="Send this as an inline Q&A question to the agent (⇧↵)"
          >
            <Send className="size-3" />
            <span>
              {sending
                ? "Asking…"
                : hasThread
                  ? "Reply to Agent"
                  : "Ask Agent"}
            </span>
            <kbd className="rounded bg-background/70 px-1 font-mono text-[9.5px] text-muted-foreground">
              ⇧↵
            </kbd>
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className={hasThread
        ? "mt-3 space-y-2 border-l-2 border-l-sky-500/40 pl-3"
        : "mt-2.5 border-l-2 border-l-amber-500/60 bg-amber-500/[0.04] pl-3 py-1.5"}
      onClick={(e) => e.stopPropagation()}
    >
      {threadMessages.map((msg) => (
        <ThreadMessageBubble key={msg.id} msg={msg} userName={userName} />
      ))}
      {composer}
    </div>
  );
}
