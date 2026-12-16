import * as React from "react";
import { cn } from "../../lib/utils.ts";

export interface TextareaProps extends React.ComponentProps<"textarea"> {
  autoGrow?: boolean;
  maxAutoGrowHeight?: number;
}

export function Textarea({
  className,
  autoGrow = false,
  maxAutoGrowHeight = 240,
  ref,
  value,
  ...props
}: TextareaProps) {
  const innerRef = React.useRef<HTMLTextAreaElement | null>(null);

  const setRef = React.useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof ref === "function") {
        ref(node);
      } else if (ref) {
        (ref as React.MutableRefObject<HTMLTextAreaElement | null>).current = node;
      }
    },
    [ref],
  );

  React.useLayoutEffect(() => {
    if (!autoGrow) return;
    const el = innerRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, maxAutoGrowHeight);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > maxAutoGrowHeight ? "auto" : "hidden";
  }, [autoGrow, maxAutoGrowHeight, value]);

  return (
    <textarea
      ref={setRef}
      value={value}
      data-slot="textarea"
      className={cn(
        "flex min-h-[72px] w-full rounded-md border border-input bg-background/80 px-3 py-2 text-xs leading-relaxed text-foreground shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50",
        autoGrow && "resize-none",
        className,
      )}
      {...props}
    />
  );
}
