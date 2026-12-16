import { useEffect, useMemo, useRef, useState } from "react";
import type { ScreenRecord } from "../../src/types.ts";

function mergeScreens(older: ScreenRecord[], newer: ScreenRecord[]) {
  const byId = new Map(older.map((s) => [s.id, s]));
  for (const screen of newer) byId.set(screen.id, screen);
  return [...byId.values()];
}

export function useInboxHistory(live: ScreenRecord[], selectedId?: string) {
  const [history, setHistoryScreens] = useState<ScreenRecord[]>([]);
  const [cursor, setCursor] = useState<string | null>();
  const [pageStatus, setPageStatus] = useState<"idle" | "loading" | "error">("idle");
  const [linkError, setLinkError] = useState<{ id: string; message: string } | null>(null);
  const screens = useMemo(() => mergeScreens(history, live), [history, live]);

  // Preserve the continuous range already paged in when new arrivals push
  // records out of the live window. Avoid copying the entire window every tick.
  const previous = useRef(live);
  useEffect(() => {
    const prior = previous.current;
    if (prior === live) return;
    previous.current = live;
    if (!prior.length || (cursor === undefined && !history.length)) return;
    const currentIds = new Set(live.map((s) => s.id));
    const retained = cursor === undefined ? new Set(history.map((s) => s.id)) : null;
    const dropped = prior.filter((s) => !currentIds.has(s.id) && (!retained || retained.has(s.id)));
    if (dropped.length) setHistoryScreens((prev) => mergeScreens(prev, dropped));
  }, [live, cursor, history]);

  const missingId = selectedId && !screens.some((s) => s.id === selectedId) ? selectedId : null;
  useEffect(() => {
    setLinkError(null);
    if (!missingId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(`/api/screens/${encodeURIComponent(missingId)}`, { signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? "Screen not found" : "Unable to load screen");
        const { screen } = await res.json() as { screen: ScreenRecord };
        if (!signal.aborted) setHistoryScreens((prev) => mergeScreens(prev, [screen]));
      })
      .catch((err) => {
        if (!signal.aborted) setLinkError({ id: missingId, message: err.message });
      });
    return () => controller.abort();
  }, [missingId]);

  // Extra pending asks can precede the newest 200 records. Never skip the gap.
  const before = cursor === undefined ? live.at(-200)?.id : cursor;
  const loadOlder = async () => {
    if (!before || pageStatus === "loading") return;
    setPageStatus("loading");
    try {
      const res = await fetch(`/api/inbox-history?before=${encodeURIComponent(before)}`);
      if (!res.ok) throw new Error();
      const page = await res.json() as { screens: ScreenRecord[]; hasMore: boolean };
      setHistoryScreens((prev) => mergeScreens(mergeScreens(prev, live), page.screens));
      setCursor(page.hasMore ? page.screens.at(-1)!.id : null);
      setPageStatus("idle");
    } catch {
      setPageStatus("error");
    }
  };

  return {
    screens, setHistoryScreens, pageStatus,
    loadOlder: before ? loadOlder : undefined,
    linkStatus: missingId && (linkError?.id === missingId ? linkError.message : "Loading screen…"),
  };
}
