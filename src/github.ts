import type { PaletteStore } from "./store.ts";
import type { PrRef, PrStatus, ScreenRecord } from "./types.ts";

interface ParsedGhPr {
  owner: string;
  repo: string;
  number: number;
  screenId: string;
  pr: PrRef;
}

function parseGitHubPrUrl(url: string): { owner: string; repo: string; number: number } | null {
  const m = url.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i);
  if (!m || !m[1] || !m[2] || !m[3]) return null;
  const num = Number(m[3]);
  if (!Number.isInteger(num) || num <= 0) return null;
  return { owner: m[1], repo: m[2], number: num };
}

function mapGhState(state: string, isDraft: boolean): PrStatus {
  const s = state.toUpperCase();
  if (s === "MERGED") return "merged";
  if (s === "CLOSED") return "closed";
  return isDraft ? "draft" : "open";
}

export interface PrSyncResult {
  checked: number;
  updatedScreens: string[];
  autoCompletedScreens: string[];
}

/**
 * Polls GitHub via `gh api graphql` for all open/draft PRs linked to active screens,
 * updates stored PR status, and marks screens `done` once every linked PR has merged.
 * Silently no-ops if `gh` is unavailable or unauthenticated.
 */
export async function refreshOpenPrs(store: PaletteStore): Promise<PrSyncResult> {
  const result: PrSyncResult = { checked: 0, updatedScreens: [], autoCompletedScreens: [] };
  if (process.env.MAISTRO_DISABLE_POLL === "1") return result;

  const screens = store.listInboxScreens();
  const candidates: ParsedGhPr[] = [];
  const screenById = new Map<string, ScreenRecord>();

  for (const s of screens) {
    if (s.archivedAt || s.status === "done" || s.status === "dismissed" || s.status === "superseded") {
      continue;
    }
    if (!s.prs || s.prs.length === 0) continue;
    for (const pr of s.prs) {
      if (pr.status === "merged" || pr.status === "closed") continue;
      const parsed = parseGitHubPrUrl(pr.url);
      if (!parsed) continue;
      candidates.push({ ...parsed, screenId: s.id, pr });
      screenById.set(s.id, s);
    }
  }

  if (candidates.length === 0) return result;
  result.checked = candidates.length;

  // Build one aliased GraphQL query across all open PRs (capped at 40 per poll)
  const batch = candidates.slice(0, 40);
  const fields = batch
    .map(
      (c, i) =>
        `p${i}: repository(owner: ${JSON.stringify(c.owner)}, name: ${JSON.stringify(c.repo)}) { pullRequest(number: ${c.number}) { state isDraft title } }`,
    )
    .join(" ");
  const query = `query { ${fields} }`;

  let rawOut: string;
  try {
    const proc = Bun.spawn(["gh", "api", "graphql", "-f", `query=${query}`], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await proc.exited;
    if (code !== 0) return result;
    rawOut = await new Response(proc.stdout).text();
  } catch {
    return result;
  }

  let parsedResp: { data?: Record<string, { pullRequest?: { state?: string; isDraft?: boolean; title?: string } | null } | null> };
  try {
    parsedResp = JSON.parse(rawOut) as typeof parsedResp;
  } catch {
    return result;
  }
  const data = parsedResp.data;
  if (!data) return result;

  // Group updates by screenId
  const updatesByScreen = new Map<string, Map<string, { status: PrStatus; title?: string }>>();
  for (let i = 0; i < batch.length; i++) {
    const item = batch[i]!;
    const prNode = data[`p${i}`]?.pullRequest;
    if (!prNode?.state) continue;
    const nextStatus = mapGhState(prNode.state, Boolean(prNode.isDraft));
    if (nextStatus === (item.pr.status ?? "open")) continue;
    let map = updatesByScreen.get(item.screenId);
    if (!map) {
      map = new Map();
      updatesByScreen.set(item.screenId, map);
    }
    map.set(item.pr.id, { status: nextStatus, title: prNode.title });
  }

  for (const [screenId, prUpdates] of updatesByScreen.entries()) {
    const screen = screenById.get(screenId);
    if (!screen || !screen.prs) continue;
    const nextPrs: PrRef[] = screen.prs.map((pr) => {
      const upd = prUpdates.get(pr.id);
      if (!upd) return pr;
      return {
        ...pr,
        status: upd.status,
        ...(upd.title && !pr.title ? { title: upd.title } : {}),
      };
    });

    const allClosedOrMerged = nextPrs.every((p) => p.status === "merged" || p.status === "closed");
    const mergedPrs = nextPrs.filter((p) => p.status === "merged");
    const shouldComplete = allClosedOrMerged && mergedPrs.length > 0;

    const mergeNote = shouldComplete
      ? `Merged ${mergedPrs.map((p) => (p.number ? `PR #${p.number}` : p.url)).join(", ")}`
      : undefined;
    const nextNotes =
      mergeNote && !screen.notes.includes(mergeNote)
        ? [screen.notes.trim(), mergeNote].filter(Boolean).join("\n")
        : undefined;

    store.updateScreen(screenId, {
      prs: nextPrs,
      ...(shouldComplete ? { status: "done" } : {}),
      ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
    });
    result.updatedScreens.push(screenId);
    if (shouldComplete) {
      result.autoCompletedScreens.push(screenId);
    }
  }

  return result;
}
