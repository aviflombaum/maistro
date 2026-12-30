import type { MouseEvent as ReactMouseEvent } from "react";
import type {
  ArtifactRef,
  ItemPriority,
  LinearIssueRef,
  LinearIssueStateType,
  PaletteBlock,
  PaletteSpec,
  ScreenRecord,
  ScreenStatus,
  Tone,
} from "../../src/types.ts";

export function formatRelativeTime(ts?: number): string {
  if (!ts) return "";
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 10) return "just now";
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function isModifiedClick(e: MouseEvent | ReactMouseEvent): boolean {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

export function getScreenTitle(screen: ScreenRecord): string {
  return screen.title || screen.spec.title || "Untitled screen";
}

export function formatShortPath(raw?: string): string {
  if (!raw) return "";
  const cleaned = raw.replace(/\/+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length <= 2) return cleaned;
  return parts.slice(-2).join("/");
}

export function getScreenModel(screen: ScreenRecord): string | undefined {
  return screen.provenance?.model || (typeof screen.spec.model === "string" ? screen.spec.model : undefined);
}

export function getScreenEffort(screen: ScreenRecord): string | undefined {
  return screen.provenance?.effort || (typeof screen.spec.effort === "string" ? screen.spec.effort : undefined);
}

export function getScreenHarness(screen: ScreenRecord): string | undefined {
  return screen.provenance?.harness || (typeof screen.spec.harness === "string" ? screen.spec.harness : undefined);
}

export { isActionableBlock } from "../../src/blocks.ts";

export function isStaleStatus(status: ScreenStatus): boolean {
  return status === "superseded" || status === "dismissed";
}

export function isParkedStatus(status: ScreenStatus): boolean {
  return status === "waiting" || status === "filed" || status === "deferred";
}

export function isActiveListStatus(status: ScreenStatus): boolean {
  return !isStaleStatus(status) && !isParkedStatus(status) && status !== "done";
}

export function pickDefaultActiveScreen(
  listScreens: ScreenRecord[],
  opts: {
    routeKind: string;
    activeTag?: string | null;
  },
): ScreenRecord | null {
  if (opts.routeKind === "decisions") return null;

  const isActiveDefaultView =
    opts.routeKind !== "archived" &&
    opts.routeKind !== "stale" &&
    opts.routeKind !== "finished" &&
    opts.routeKind !== "waiting" &&
    opts.routeKind !== "filed" &&
    opts.routeKind !== "deferred";

  let candidates = opts.activeTag
    ? listScreens.filter((s) => (s.tags ?? []).includes(opts.activeTag!))
    : listScreens;

  if (isActiveDefaultView) {
    candidates = candidates.filter((s) => isActiveListStatus(s.status));
  }

  const preferPendingFirst = opts.routeKind !== "archived" && opts.routeKind !== "stale";
  const sorted = [...candidates].sort((a, b) => {
    if (preferPendingFirst) {
      const ap = a.status === "pending" ? 1 : 0;
      const bp = b.status === "pending" ? 1 : 0;
      if (ap !== bp) return bp - ap;
    }
    return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
  });

  return sorted[0] ?? null;
}

const PRIORITY_RANK: Record<ItemPriority, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };

export function getEffectiveScreenPriority(screen: ScreenRecord): {
  priority: ItemPriority;
  source: "screen" | "item";
} | null {
  if (screen.priority) {
    return { priority: screen.priority, source: "screen" };
  }
  if (!screen.itemPriorities) return null;
  let best: ItemPriority | null = null;
  for (const p of Object.values(screen.itemPriorities)) {
    if (!best || PRIORITY_RANK[p] < PRIORITY_RANK[best]) {
      best = p;
    }
  }
  return best ? { priority: best, source: "item" } : null;
}

export function getArtifactDisplayName(artifact: ArtifactRef): string {
  if (artifact.title?.trim()) return artifact.title.trim();
  const cleaned = artifact.path.replace(/\/+$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || artifact.path;
}

export function canEditResponses(screen: Pick<ScreenRecord, "status" | "archivedAt">) {
  return (
    !screen.archivedAt &&
    (screen.status === "pending" ||
      screen.status === "shown" ||
      screen.status === "answered" ||
      screen.status === "waiting" ||
      screen.status === "review")
  );
}

export function getLinearStateTone(
  stateType?: LinearIssueStateType,
  state?: string,
): { dot: string; badge: string } {
  const normalized = (state ?? "").trim().toLowerCase();
  if (stateType === "completed" || /\b(done|completed?)\b/.test(normalized)) {
    return {
      dot: "bg-emerald-500",
      badge:
        "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15",
    };
  }
  if (
    stateType === "started" ||
    /\b(in[\s_-]?progress|in[\s_-]?review|started|active)\b/.test(normalized)
  ) {
    return {
      dot: "bg-amber-500",
      badge:
        "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15",
    };
  }
  if (
    stateType === "canceled" ||
    /\b(cancel(?:ed|led)?|duplicate|wontfix)\b/.test(normalized)
  ) {
    return {
      dot: "bg-rose-500",
      badge:
        "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/15",
    };
  }
  return {
    dot: "bg-slate-400 dark:bg-slate-500",
    badge: "border-border bg-muted/60 text-foreground/85 hover:bg-muted",
  };
}

export function formatLinearIssueLabel(
  issue: Pick<LinearIssueRef, "identifier" | "url">,
): string {
  const id = issue.identifier?.trim();
  if (id) return id;
  if (issue.url) {
    const match = issue.url.match(/\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/i);
    if (match?.[1]) return match[1].toUpperCase();
    return issue.url;
  }
  return "Linear";
}

export function resolveLinearIssueUrl(
  issue: Pick<LinearIssueRef, "identifier" | "url">,
  linearWorkspace?: string,
): string | undefined {
  if (issue.url?.trim()) return issue.url.trim();
  const slug = linearWorkspace?.trim().replace(/^\/+|\/+$/g, "");
  const id = issue.identifier?.trim();
  if (slug && id) {
    return `https://linear.app/${slug}/issue/${id}`;
  }
  return undefined;
}

export const STATUS_META: Record<
  ScreenStatus,
  { label: string; dotClass: string; badgeClass: string }
> = {
  pending: {
    label: "Pending",
    dotClass: "bg-amber-400 animate-pulse shadow-[0_0_8px_rgba(251,191,36,0.65)]",
    badgeClass:
      "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  },
  answered: {
    label: "Answered",
    dotClass: "bg-emerald-500",
    badgeClass:
      "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  },
  shown: {
    label: "Open",
    dotClass: "bg-sky-500",
    badgeClass:
      "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
  },
  review: {
    label: "To Review",
    dotClass: "bg-purple-500 shadow-[0_0_6px_rgba(168,85,247,0.65)]",
    badgeClass:
      "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30",
  },
  waiting: {
    label: "Waiting",
    dotClass: "bg-orange-400",
    badgeClass:
      "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30",
  },
  filed: {
    label: "Filed",
    dotClass: "bg-teal-500",
    badgeClass:
      "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30",
  },
  deferred: {
    label: "Deferred",
    dotClass: "bg-indigo-500",
    badgeClass:
      "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
  },
  done: {
    label: "Done",
    dotClass: "bg-emerald-500",
    badgeClass:
      "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  },
  superseded: {
    label: "Superseded",
    dotClass: "bg-violet-500",
    badgeClass:
      "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
  },
  dismissed: {
    label: "Dismissed",
    dotClass: "bg-zinc-500",
    badgeClass:
      "bg-zinc-500/15 text-zinc-700 dark:text-zinc-400 border-zinc-500/30",
  },
};

export const TONE_BADGE_CLASS: Record<Tone, string> = {
  info: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
  green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  red: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
};

export const TONE_BORDER_CLASS: Record<Tone, string> = {
  info: "border-l-sky-500/70",
  green: "border-l-emerald-500/70",
  amber: "border-l-amber-500/70",
  red: "border-l-rose-500/70",
};

export function normalizeBlocks(spec: PaletteSpec | undefined): PaletteBlock[] {
  if (!spec) return [];
  if (Array.isArray(spec.blocks) && spec.blocks.length > 0) {
    return spec.blocks;
  }
  const out: PaletteBlock[] = [];
  if (Array.isArray(spec.sections)) {
    spec.sections.forEach((raw, i) => {
      if (!raw || typeof raw !== "object") return;
      const s = raw as Record<string, unknown>;
      out.push({
        kind: "card",
        id: typeof s.id === "string" && s.id ? s.id : `section_${i}`,
        title: typeof s.title === "string" ? s.title : `Section ${i + 1}`,
        badge: typeof s.badge === "string" ? s.badge : undefined,
        tone: isTone(s.tone) ? s.tone : undefined,
        summary: typeof s.summary === "string" ? s.summary : undefined,
        file: typeof s.file === "string" ? s.file : undefined,
        details:
          typeof s.details === "string"
            ? s.details
            : typeof s.body === "string"
              ? s.body
              : undefined,
      });
    });
  }
  if (Array.isArray(spec.questions)) {
    spec.questions.forEach((raw, i) => {
      if (!raw || typeof raw !== "object") return;
      const q = raw as Record<string, unknown>;
      const opts = Array.isArray(q.options)
        ? q.options.map((o, j) => {
            if (typeof o === "string") return { value: o, label: o };
            const obj = (o ?? {}) as Record<string, unknown>;
            const val = String(obj.value ?? obj.label ?? `opt_${j}`);
            return {
              value: val,
              label: String(obj.label ?? val),
              hint: typeof obj.hint === "string" ? obj.hint : undefined,
              recommended: Boolean(obj.recommended),
              selected: Boolean(obj.selected),
            };
          })
        : [];
      out.push({
        kind: "choice",
        id: typeof q.id === "string" && q.id ? q.id : `question_${i}`,
        title:
          typeof q.title === "string"
            ? q.title
            : typeof q.question === "string"
              ? q.question
              : `Question ${i + 1}`,
        summary: typeof q.summary === "string" ? q.summary : undefined,
        multi: Boolean(q.multi),
        options: opts,
      });
    });
  }
  return out;
}

function isTone(val: unknown): val is Tone {
  return val === "info" || val === "green" || val === "amber" || val === "red";
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * The packaged Mac app registers a `maistroUpdate` script message handler only
 * when its Sparkle updater exists. Browsers and source builds return null.
 */
export function nativeUpdater(host: unknown = globalThis): { postMessage(message: unknown): void } | null {
  const handler = (host as { webkit?: { messageHandlers?: { maistroUpdate?: { postMessage?: unknown } } } } | null)
    ?.webkit?.messageHandlers?.maistroUpdate;
  return typeof handler?.postMessage === "function"
    ? (handler as { postMessage(message: unknown): void })
    : null;
}
