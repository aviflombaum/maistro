import { version as packageVersion } from "../package.json";
import { Inbox, PanelLeft, PanelLeftOpen, X } from "lucide-react";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  LiveAgentSession,
  NotificationEvent,
  ScreenRecord,
  ScreenResponse,
  ScreenUpdatePatch,
  StateBroadcast,
  UiConfigSnapshot,
  WorkspaceSummary,
} from "../src/types.ts";
import { withReply } from "../src/replies.ts";
import { BacklogView } from "./components/BacklogView.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { DecisionsView } from "./components/DecisionsView.tsx";
import { NewTicketModal } from "./components/NewTicketModal.tsx";
import { ScreenList } from "./components/ScreenList.tsx";
import { ScreenView } from "./components/ScreenView.tsx";
import { SettingsView } from "./components/SettingsView.tsx";
import { Sidebar, type SidebarRouteKey } from "./components/Sidebar.tsx";
import { SweepDoneModal } from "./components/SweepDoneModal.tsx";
import { Button } from "./components/ui/button.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./components/ui/tooltip.tsx";
import { getScreenTitle, isModifiedClick, isParkedStatus, isStaleStatus, pickDefaultActiveScreen } from "./lib/helpers.ts";
import { cn } from "./lib/utils.ts";
import { configureBrowserTelemetry, trackPageview, trackUiEvent } from "./lib/telemetry.ts";
import { useInboxHistory } from "./lib/useInboxHistory.ts";
import {
  clearAllNotifications,
  dismissNotification,
  PaletteWsClient,
  type WsConnectionStatus,
} from "./lib/ws.ts";

type Route =
  | { kind: "inbox"; screenId?: string }
  | { kind: "starred"; screenId?: string }
  | { kind: "in-progress"; screenId?: string }
  | { kind: "queued"; screenId?: string }
  | { kind: "review"; screenId?: string }
  | { kind: "waiting"; screenId?: string }
  | { kind: "filed"; screenId?: string }
  | { kind: "finished"; screenId?: string }
  | { kind: "workspace"; workspace: string; screenId?: string }
  | { kind: "agent"; sessionId: string; screenId?: string }
  | { kind: "deferred"; screenId?: string; tab?: "screens" | "files" }
  | { kind: "decisions" }
  | { kind: "settings" }
  | { kind: "archived"; screenId?: string }
  | { kind: "stale"; screenId?: string };

const DEFAULT_UI_CONFIG: UiConfigSnapshot = {
  userName: "You",
  extraSkillDirs: [],
  port: 4747,
  standaloneQA: true,
  telemetry: false,
  openBehavior: "ask",
  features: {
    reviewStage: true,
    aiReviewDrawer: false,
    researchDrawer: false,
    createSkillDrawer: false,
    sweepDone: true,
    liveAgents: true,
    linear: true,
  },
  views: {
    hidden: ["starred", "queued", "waiting", "filed", "stale"],
    hideEmptySecondary: true,
    defaultSort: "pending",
  },
};

function matchesLiveAgent(
  s: ScreenRecord,
  sessionId: string,
  agent?: LiveAgentSession,
): boolean {
  if (s.provenance?.sessionId === sessionId) return true;
  const surfaceId = s.provenance?.terminalSurfaceId || s.provenance?.cmuxSurfaceId;
  const workspaceId = s.provenance?.terminalWorkspaceId || s.provenance?.cmuxWorkspaceId;
  if (agent?.surfaceId && surfaceId === agent.surfaceId) return true;
  if (agent?.workspaceId && workspaceId === agent.workspaceId) return true;
  return false;
}

function isStarredScreen(s: ScreenRecord): boolean {
  return !s.archivedAt && (s.starredItems?.length ?? 0) > 0;
}

function isTerminalScreenStatus(status: ScreenRecord["status"]): boolean {
  return status === "done" || status === "dismissed" || status === "superseded";
}

function isInProgressScreen(s: ScreenRecord): boolean {
  if (s.archivedAt || isTerminalScreenStatus(s.status) || isParkedStatus(s.status) || !s.itemStates) return false;
  return Object.values(s.itemStates).some((st) => st.state === "running");
}

function isQueuedScreen(s: ScreenRecord): boolean {
  if (s.archivedAt || isTerminalScreenStatus(s.status) || isParkedStatus(s.status) || !s.itemStates) return false;
  return Object.values(s.itemStates).some((st) => st.state === "queued");
}

function isToReviewScreen(s: ScreenRecord): boolean {
  if (s.archivedAt || isTerminalScreenStatus(s.status) || isParkedStatus(s.status)) return false;
  if (s.status === "review") return true;
  if (s.itemStates && Object.values(s.itemStates).some((st) => st.state === "review")) return true;
  return false;
}

function isWaitingScreen(s: ScreenRecord): boolean {
  return !s.archivedAt && s.status === "waiting";
}

function isFiledScreen(s: ScreenRecord): boolean {
  return !s.archivedAt && s.status === "filed";
}

function isDeferredScreen(s: ScreenRecord): boolean {
  return !s.archivedAt && s.status === "deferred";
}

function isFinishedScreen(s: ScreenRecord): boolean {
  if (s.archivedAt || isStaleStatus(s.status) || isParkedStatus(s.status) || isInProgressScreen(s) || isToReviewScreen(s)) return false;
  if (s.status === "done" || s.status === "answered") return true;
  if (s.itemStates && Object.values(s.itemStates).some((st) => st.state === "done")) return true;
  return false;
}

function parseRoute(pathname: string, search: string): Route {
  const clean = pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(search);
  const queryScreenId = params.get("s") || undefined;

  if (clean === "/" || clean === "/inbox") {
    return { kind: "inbox", screenId: queryScreenId };
  }
  if (clean === "/starred") {
    return { kind: "starred", screenId: queryScreenId };
  }
  if (clean === "/in-progress") {
    return { kind: "in-progress", screenId: queryScreenId };
  }
  if (clean === "/queued") {
    return { kind: "queued", screenId: queryScreenId };
  }
  if (clean === "/review") {
    return { kind: "review", screenId: queryScreenId };
  }
  if (clean === "/waiting") {
    return { kind: "waiting", screenId: queryScreenId };
  }
  if (clean === "/filed") {
    return { kind: "filed", screenId: queryScreenId };
  }
  if (clean === "/finished") {
    return { kind: "finished", screenId: queryScreenId };
  }
  if (clean === "/decisions") {
    return { kind: "decisions" };
  }
  if (clean === "/settings") {
    return { kind: "settings" };
  }
  if (clean === "/deferred") {
    return {
      kind: "deferred",
      screenId: queryScreenId,
      tab: params.get("tab") === "files" ? "files" : undefined,
    };
  }
  if (clean === "/archived") {
    return { kind: "archived", screenId: queryScreenId };
  }
  if (clean === "/stale") {
    return { kind: "stale", screenId: queryScreenId };
  }
  const agentMatch = clean.match(/^\/agent\/([^/]+)$/);
  if (agentMatch && agentMatch[1]) {
    return {
      kind: "agent",
      sessionId: decodeURIComponent(agentMatch[1]),
      screenId: queryScreenId,
    };
  }
  const wsMatch = clean.match(/^\/w\/([^/]+)(?:\/([^/]+))?$/);
  if (wsMatch && wsMatch[1]) {
    return {
      kind: "workspace",
      workspace: decodeURIComponent(wsMatch[1]),
      screenId: wsMatch[2] ? decodeURIComponent(wsMatch[2]) : undefined,
    };
  }
  return { kind: "inbox", screenId: queryScreenId };
}

const LIST_COLLAPSED_KEY = "maistro.listCollapsed";
const LIST_WIDTH_KEY = "maistro.listWidth";
const DEFAULT_LIST_WIDTH = 300;
const MIN_LIST_WIDTH = 220;
const MAX_LIST_WIDTH = 520;

function getInitialListCollapsed(): boolean {
  try {
    return localStorage.getItem(LIST_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

function getInitialListWidth(): number {
  try {
    const raw = Number(localStorage.getItem(LIST_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_LIST_WIDTH && raw <= MAX_LIST_WIDTH) {
      return Math.round(raw);
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_LIST_WIDTH;
}

function getInitialTheme(): "dark" | "light" {
  try {
    const saved = localStorage.getItem("maistro:theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage errors
  }
  return "dark";
}

function App() {
  const [route, setRoute] = useState<Route>(() =>
    parseRoute(window.location.pathname, window.location.search),
  );
  const [liveScreens, setScreens] = useState<ScreenRecord[]>([]);
  const { screens, setHistoryScreens, loadOlder, pageStatus, linkStatus } = useInboxHistory(
    liveScreens, "screenId" in route ? route.screenId : undefined,
  );
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [liveAgents, setLiveAgents] = useState<LiveAgentSession[]>([]);
  const [notifications, setNotifications] = useState<NotificationEvent[]>([]);
  const [version, setVersion] = useState(packageVersion);
  const [userName, setUserName] = useState("You");
  const [uiConfig, setUiConfig] = useState<UiConfigSnapshot>(DEFAULT_UI_CONFIG);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>("connecting");
  const [theme, setTheme] = useState<"dark" | "light">(getInitialTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [listCollapsed, setListCollapsed] = useState<boolean>(getInitialListCollapsed);
  const [listWidth, setListWidth] = useState<number>(getInitialListWidth);
  const [isResizingList, setIsResizingList] = useState(false);
  const [expandedPane, setExpandedPane] = useState<null | "ticket" | "artifact">(null);
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const listResizeCleanupRef = useRef<(() => void) | null>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [newTicketOpen, setNewTicketOpen] = useState(false);
  const [sweepDoneOpen, setSweepDoneOpen] = useState(false);
  const [liveToasts, setLiveToasts] = useState<NotificationEvent[]>([]);
  const [pendingSwitchScreen, setPendingSwitchScreen] = useState<ScreenRecord | null>(null);

  const wsRef = useRef<PaletteWsClient | null>(null);
  const isDirtyRef = useRef(false);
  const routeRef = useRef(route);
  const lastFocusIdRef = useRef<string | undefined>(undefined);
  const seenNotifIdsRef = useRef<Set<string> | null>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  routeRef.current = route;

  useEffect(() => {
    configureBrowserTelemetry(uiConfig.telemetry, version);
  }, [uiConfig.telemetry, version]);

  useEffect(() => {
    if (!uiConfig.telemetry) return;
    trackPageview(route.kind);
  }, [uiConfig.telemetry, route.kind]);

  useEffect(() => {
    if (cmdOpen && uiConfig.telemetry) {
      trackUiEvent("search_used");
    }
  }, [cmdOpen, uiConfig.telemetry]);

  // Apply theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    try {
      localStorage.setItem("maistro:theme", theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(LIST_COLLAPSED_KEY, String(listCollapsed));
    } catch {
      // Ignore
    }
  }, [listCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem(LIST_WIDTH_KEY, String(listWidth));
    } catch {
      // Ignore
    }
  }, [listWidth]);

  useEffect(() => {
    return () => {
      listResizeCleanupRef.current?.();
    };
  }, []);

  const handleListResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      listResizeCleanupRef.current?.();

      const startX = e.clientX;
      const startWidth = listWidth;
      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;

      setIsResizingList(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";

      const onMove = (ev: PointerEvent) => {
        const next = Math.max(
          MIN_LIST_WIDTH,
          Math.min(MAX_LIST_WIDTH, Math.round(startWidth + (ev.clientX - startX))),
        );
        setListWidth(next);
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        setIsResizingList(false);
        listResizeCleanupRef.current = null;
      };

      listResizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [listWidth],
  );

  const navigate = useCallback((path: string, replace = false) => {
    const url = new URL(path, window.location.origin);
    const full = `${url.pathname}${url.search}`;
    if (replace) {
      window.history.replaceState(null, "", full);
    } else if (full !== `${window.location.pathname}${window.location.search}`) {
      window.history.pushState(null, "", full);
    }
    setRoute(parseRoute(url.pathname, url.search));
    setPendingSwitchScreen(null);
    setMobileListOpen(false);
  }, []);

  // Browser back/forward
  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname, window.location.search));
      setPendingSwitchScreen(null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Global Cmd/Ctrl+K, Cmd/Ctrl+N, and Cmd/Ctrl+, shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n" && !e.shiftKey) {
        e.preventDefault();
        setNewTicketOpen(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        navigate("/settings");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  // WebSocket lifecycle
  useEffect(() => {
    const initialWs = routeRef.current.kind === "workspace" ? routeRef.current.workspace : "*";
    const client = new PaletteWsClient(
      {
        onStatus: setWsStatus,
        onReply: (reply) => {
          const apply = (items: ScreenRecord[]) => items.some(s => s.id === reply.screenId)
            ? items.map(s => withReply(s, reply))
            : items;
          setScreens(apply);
          setHistoryScreens(apply);
        },
        onState: (state: StateBroadcast) => {
          setVersion(state.version || packageVersion);
          if (state.config) {
            setUiConfig(state.config);
            if (state.config.userName) setUserName(state.config.userName);
          } else if (state.userName) {
            setUserName(state.userName);
          }
          setScreens(state.screens);
          setWorkspaces(state.workspaces);
          if (Array.isArray(state.liveAgents)) {
            setLiveAgents(state.liveAgents);
          }
          if (Array.isArray(state.notifications)) {
            setNotifications(state.notifications);
            if (seenNotifIdsRef.current === null) {
              // Seed existing notifications on initial load so refresh doesn't replay old toasts
              seenNotifIdsRef.current = new Set(state.notifications.map((n) => n.id));
            } else {
              const fresh = state.notifications.filter((n) => !seenNotifIdsRef.current!.has(n.id));
              for (const n of fresh) {
                seenNotifIdsRef.current.add(n.id);
              }
              if (fresh.length > 0) {
                setLiveToasts((prev) => [...fresh, ...prev].slice(0, 3));
                for (const n of fresh) {
                  const timer = window.setTimeout(() => {
                    toastTimersRef.current.delete(n.id);
                    setLiveToasts((prev) => prev.filter((t) => t.id !== n.id));
                  }, 7000);
                  toastTimersRef.current.set(n.id, timer);
                }
              }
            }
          }
          setSoundEnabled(state.soundEnabled);

          // Handle incoming focusId with anti-hijack protection
          if (state.focusId && state.focusId !== lastFocusIdRef.current) {
            lastFocusIdRef.current = state.focusId;
            const target = state.screens.find((s) => s.id === state.focusId);
            if (target) {
              const cur = routeRef.current;
              const currentlyViewingId =
                cur.kind !== "decisions" &&
                cur.kind !== "settings" &&
                !(cur.kind === "deferred" && cur.tab === "files")
                  ? cur.screenId
                  : undefined;
              const inDifferentWorkspace =
                cur.kind === "workspace" && cur.workspace !== target.workspace;

              if (!inDifferentWorkspace && currentlyViewingId !== target.id) {
                if (isDirtyRef.current) {
                  setPendingSwitchScreen(target);
                } else if (cur.kind === "workspace") {
                  navigate(
                    `/w/${encodeURIComponent(target.workspace)}/${encodeURIComponent(target.id)}`,
                  );
                } else if (cur.kind === "inbox") {
                  navigate(`/inbox?s=${encodeURIComponent(target.id)}`);
                }
              }
            }
          }
        },
      },
      initialWs,
    );
    wsRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      wsRef.current = null;
    };
  }, [navigate]);

  // Keep WS subscription synced to route
  useEffect(() => {
    const targetWs = route.kind === "workspace" ? route.workspace : "*";
    wsRef.current?.subscribe(targetWs);
  }, [route.kind, route.kind === "workspace" ? route.workspace : "*"]);

  // Auto-correlate active cmux agent turns (lifecycle === "running") to their latest active screen
  // so chat-started work immediately surfaces in In Progress even before an explicit item-state update.
  const liveWorkingAgentsByScreen = useMemo(() => {
    const map = new Map<string, LiveAgentSession>();
    const busyAgents = liveAgents.filter((a) => a.lifecycle === "running");
    if (busyAgents.length === 0) return map;

    for (const ag of busyAgents) {
      let best: ScreenRecord | null = null;
      for (const s of screens) {
        if (s.archivedAt || isTerminalScreenStatus(s.status) || isParkedStatus(s.status) || isToReviewScreen(s)) {
          continue;
        }
        // If `maistro ask` has an active waiter on a pending screen, it is waiting on the user, not actively coding.
        if (s.status === "pending" && s.hasWaiter === true) continue;

        const screenSurfaceId = s.provenance?.terminalSurfaceId || s.provenance?.cmuxSurfaceId;
        const exactMatch =
          Boolean(ag.sessionId && s.provenance?.sessionId === ag.sessionId) ||
          Boolean(ag.surfaceId && screenSurfaceId === ag.surfaceId);
        if (!exactMatch) continue;

        if (!best || (s.updatedAt || s.createdAt) > (best.updatedAt || best.createdAt)) {
          best = s;
        }
      }
      if (best && !map.has(best.id)) {
        map.set(best.id, ag);
      }
    }
    return map;
  }, [screens, liveAgents]);

  const isEffectiveInProgress = useCallback(
    (s: ScreenRecord) => isInProgressScreen(s) || liveWorkingAgentsByScreen.has(s.id),
    [liveWorkingAgentsByScreen],
  );

  // Derived counts & tag list
  const totalPendingCount = useMemo(
    () => screens.filter((s) => !s.archivedAt && s.status === "pending").length,
    [screens],
  );

  const starredCount = useMemo(
    () => screens.filter(isStarredScreen).length,
    [screens],
  );

  const inProgressCount = useMemo(
    () => screens.filter(isEffectiveInProgress).length,
    [screens, isEffectiveInProgress],
  );

  const queuedCount = useMemo(
    () => screens.filter(isQueuedScreen).length,
    [screens],
  );

  const toReviewCount = useMemo(
    () => screens.filter(isToReviewScreen).length,
    [screens],
  );

  const waitingCount = useMemo(
    () => screens.filter(isWaitingScreen).length,
    [screens],
  );

  const filedCount = useMemo(
    () => screens.filter(isFiledScreen).length,
    [screens],
  );

  const deferredCount = useMemo(
    () => screens.filter(isDeferredScreen).length,
    [screens],
  );

  const finishedCount = useMemo(
    () => screens.filter((s) => !liveWorkingAgentsByScreen.has(s.id) && isFinishedScreen(s)).length,
    [screens, liveWorkingAgentsByScreen],
  );

  const staleCount = useMemo(
    () => screens.filter((s) => !s.archivedAt && isStaleStatus(s.status)).length,
    [screens],
  );

  const archivedCount = useMemo(
    () => screens.filter((s) => Boolean(s.archivedAt)).length,
    [screens],
  );

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of screens) {
      if (s.archivedAt) continue;
      for (const t of s.tags ?? []) {
        map.set(t, (map.get(t) ?? 0) + 1);
      }
    }
    return Array.from(map.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [screens]);

  // Update browser tab title
  useEffect(() => {
    const prefix = totalPendingCount > 0 ? `(${totalPendingCount}) ` : "";
    if (route.kind === "workspace") {
      document.title = `${prefix}#${route.workspace} · mAIstro`;
    } else if (route.kind === "agent") {
      const ag = liveAgents.find((a) => a.sessionId === route.sessionId);
      document.title = `${prefix}${ag ? ag.workspaceName : "Agent"} · mAIstro`;
    } else if (route.kind === "starred") {
      document.title = `${prefix}Starred · mAIstro`;
    } else if (route.kind === "in-progress") {
      document.title = `${prefix}In Progress · mAIstro`;
    } else if (route.kind === "queued") {
      document.title = `${prefix}Queued · mAIstro`;
    } else if (route.kind === "review") {
      document.title = `${prefix}To Review · mAIstro`;
    } else if (route.kind === "waiting") {
      document.title = `${prefix}Waiting · mAIstro`;
    } else if (route.kind === "filed") {
      document.title = `${prefix}Filed · mAIstro`;
    } else if (route.kind === "finished") {
      document.title = `${prefix}Finished · mAIstro`;
    } else if (route.kind === "decisions") {
      document.title = `${prefix}Decisions · mAIstro`;
    } else if (route.kind === "deferred") {
      document.title = `${prefix}Deferred · mAIstro`;
    } else if (route.kind === "archived") {
      document.title = `${prefix}Archived · mAIstro`;
    } else if (route.kind === "stale") {
      document.title = `${prefix}Stale · mAIstro`;
    } else {
      document.title = `${prefix}Inbox · mAIstro`;
    }
  }, [totalPendingCount, route, liveAgents]);

  // Screens scoped to the current middle-pane view
  const listScreens = useMemo(() => {
    switch (route.kind) {
      case "inbox":
        return screens.filter((s) => !s.archivedAt);
      case "starred":
        return screens.filter(isStarredScreen);
      case "in-progress":
        return screens.filter(isEffectiveInProgress);
      case "queued":
        return screens.filter(isQueuedScreen);
      case "review":
        return screens.filter(isToReviewScreen);
      case "waiting":
        return screens.filter(isWaitingScreen);
      case "filed":
        return screens.filter(isFiledScreen);
      case "finished":
        return screens.filter((s) => !liveWorkingAgentsByScreen.has(s.id) && isFinishedScreen(s));
      case "workspace":
        return screens.filter((s) => !s.archivedAt && s.workspace === route.workspace);
      case "agent": {
        const ag = liveAgents.find((a) => a.sessionId === route.sessionId);
        return screens.filter((s) => !s.archivedAt && matchesLiveAgent(s, route.sessionId, ag));
      }
      case "stale":
        return screens.filter((s) => !s.archivedAt && isStaleStatus(s.status));
      case "archived":
        return screens.filter((s) => Boolean(s.archivedAt));
      case "decisions":
      case "settings":
        return [];
      case "deferred":
        return route.tab === "files" ? [] : screens.filter(isDeferredScreen);
    }
  }, [screens, route, liveAgents]);

  // Active screen for Pane 3
  const activeScreen = useMemo(() => {
    if (
      route.kind === "decisions" ||
      route.kind === "settings" ||
      (route.kind === "deferred" && route.tab === "files")
    ) {
      return null;
    }
    if (route.screenId) {
      return screens.find((s) => s.id === route.screenId) ?? null;
    }
    return pickDefaultActiveScreen(listScreens, {
      routeKind: route.kind,
      activeTag,
    });
  }, [route, screens, listScreens, activeTag]);

  // Reset maximized pane when leaving screen views or when no screen is selected
  useEffect(() => {
    if (!activeScreen && expandedPane !== null) {
      setExpandedPane(null);
    }
  }, [activeScreen, expandedPane]);

  // Actions
  const handleSelectScreen = useCallback(
    (screen: ScreenRecord) => {
      if (route.kind === "workspace") {
        navigate(`/w/${encodeURIComponent(screen.workspace)}/${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "agent") {
        navigate(`/agent/${encodeURIComponent(route.sessionId)}?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "starred") {
        navigate(`/starred?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "in-progress") {
        navigate(`/in-progress?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "queued") {
        navigate(`/queued?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "review") {
        navigate(`/review?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "waiting") {
        navigate(`/waiting?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "filed") {
        navigate(`/filed?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "deferred") {
        navigate(`/deferred?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "finished") {
        navigate(`/finished?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "archived") {
        navigate(`/archived?s=${encodeURIComponent(screen.id)}`);
      } else if (route.kind === "stale") {
        navigate(`/stale?s=${encodeURIComponent(screen.id)}`);
      } else {
        navigate(`/inbox?s=${encodeURIComponent(screen.id)}`);
      }
    },
    [route, navigate],
  );

  const handleSubmitAnswer = useCallback(
    (screenId: string, response: ScreenResponse) => {
      return wsRef.current?.sendAnswer(screenId, response) ?? false;
    },
    [],
  );

  const handleUpdateScreen = useCallback(
    (screenId: string, patch: ScreenUpdatePatch) => {
      return wsRef.current?.updateScreen(screenId, patch) ?? false;
    },
    [],
  );

  const handleBulkUpdate = useCallback(
    (ids: string[], patch: ScreenUpdatePatch) => {
      wsRef.current?.bulkUpdate(ids, patch);
    },
    [],
  );

  const handleArchiveToggle = useCallback((screen: ScreenRecord) => {
    if (screen.archivedAt) {
      wsRef.current?.unarchiveScreen(screen.id);
    } else {
      wsRef.current?.archiveScreen(screen.id);
    }
  }, []);

  const handleToggleSound = useCallback(() => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    wsRef.current?.setSound(next);
  }, [soundEnabled]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const sidebarActiveView: SidebarRouteKey = route.kind;
  const listHeader = useMemo(() => {
    switch (route.kind) {
      case "inbox":
        return { title: "Inbox", subtitle: "All active workspaces" };
      case "starred":
        return { title: "Starred", subtitle: "Screens with starred items" };
      case "in-progress":
        return { title: "In Progress", subtitle: "Screens with actively running items" };
      case "queued":
        return { title: "Queued", subtitle: "Items queued while no agent was listening" };
      case "review":
        return { title: "To Review", subtitle: "Completed by agent — awaiting review" };
      case "waiting":
        return { title: "Waiting", subtitle: "Delegated or blocked on someone else" };
      case "filed":
        return { title: "Filed", subtitle: "Done for now — kept for reference" };
      case "finished":
        return { title: "Finished", subtitle: "Recently completed & answered screens" };
      case "workspace": {
        const ws = workspaces.find((w) => w.slug === route.workspace);
        return {
          title: `#${route.workspace}`,
          subtitle: ws?.repoPath,
        };
      }
      case "agent": {
        const ag = liveAgents.find((a) => a.sessionId === route.sessionId);
        return {
          title: ag ? `${ag.workspaceName} (${ag.displayName})` : `Agent ${route.sessionId.slice(0, 8)}`,
          subtitle: ag?.cwd,
        };
      }
      case "stale":
        return { title: "Stale / Superseded", subtitle: "Superseded & dismissed screens" };
      case "archived":
        return { title: "Archived", subtitle: "Archived screens" };
      case "decisions":
        return { title: "Decisions", subtitle: undefined };
      case "settings":
        return { title: "Settings", subtitle: undefined };
      case "deferred":
        return { title: "Backlog", subtitle: "Prioritized deferred screens & punted items" };
    }
  }, [route, workspaces, liveAgents]);

  return (
    <TooltipProvider>
      <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
        {/* Pane 1: Left Sidebar */}
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          activeView={sidebarActiveView}
          activeWorkspace={route.kind === "workspace" ? route.workspace : undefined}
          activeAgentSessionId={route.kind === "agent" ? route.sessionId : undefined}
          activeTag={activeTag}
          onSelectTag={setActiveTag}
          workspaces={workspaces}
          liveAgents={liveAgents}
          notifications={notifications}
          onDismissNotification={(id) => {
            setNotifications((prev) => prev.filter((n) => n.id !== id));
            void dismissNotification(id);
          }}
          onClearNotifications={() => {
            setNotifications([]);
            void clearAllNotifications();
          }}
          tagCounts={tagCounts}
          totalPendingCount={totalPendingCount}
          starredCount={starredCount}
          inProgressCount={inProgressCount}
          queuedCount={queuedCount}
          toReviewCount={toReviewCount}
          waitingCount={waitingCount}
          filedCount={filedCount}
          deferredCount={deferredCount}
          finishedCount={finishedCount}
          staleCount={staleCount}
          archivedCount={archivedCount}
          version={version}
          config={uiConfig}
          theme={theme}
          soundEnabled={soundEnabled}
          wsStatus={wsStatus}
          onToggleTheme={handleToggleTheme}
          onToggleSound={handleToggleSound}
          onOpenCommand={() => setCmdOpen(true)}
          onOpenNewTicket={() => setNewTicketOpen(true)}
          onOpenSweepDone={() => setSweepDoneOpen(true)}
          onNavigate={navigate}
        />

        {/* Full-width Decisions / Settings / Deferred view OR 2-pane Triage + Canvas */}
        {route.kind === "decisions" ? (
          <DecisionsView workspaces={workspaces} userName={userName} onNavigate={navigate} />
        ) : route.kind === "settings" ? (
          <SettingsView
            config={uiConfig}
            theme={theme}
            soundEnabled={soundEnabled}
            onToggleTheme={handleToggleTheme}
            onToggleSound={handleToggleSound}
            onConfigUpdated={(next) => {
              setUiConfig(next);
              if (next.userName) setUserName(next.userName);
            }}
          />
        ) : route.kind === "deferred" ? (
          <BacklogView
            screens={screens}
            workspaces={workspaces}
            initialTab={route.tab === "files" ? "files" : "screens"}
            onUpdateScreen={handleUpdateScreen}
            onNavigate={navigate}
          />
        ) : (
          <div className="relative flex min-w-0 flex-1 overflow-hidden">
            {/* Pane 2: Middle Triage List (hidden when a pane is maximized) */}
            {expandedPane === null && listCollapsed && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => setListCollapsed(false)}
                    aria-label="Show tickets"
                    className="hidden h-full w-8 shrink-0 flex-col items-center gap-3 border-r border-border bg-background/60 py-2.5 text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground cursor-pointer lg:flex"
                  >
                    <PanelLeftOpen className="size-3.5 shrink-0" />
                    <span className="rounded bg-muted px-1 py-0.5 font-mono text-[9.5px] leading-none text-muted-foreground">
                      {listScreens.length}
                    </span>
                    <span
                      className="select-none text-[10.5px] font-medium tracking-wide text-muted-foreground/80"
                      style={{ writingMode: "vertical-rl" }}
                    >
                      Show tickets
                    </span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">Show tickets ({listScreens.length})</TooltipContent>
              </Tooltip>
            )}

            {expandedPane === null && (!listCollapsed || mobileListOpen) && (
              <>
                <ScreenList
                  title={listHeader.title}
                  subtitle={listHeader.subtitle}
                  activeWorkspace={route.kind === "workspace" ? route.workspace : undefined}
                  isGlobalView={route.kind !== "workspace"}
                  isArchivedView={route.kind === "archived"}
                  isStaleView={route.kind === "stale"}
                  isFinishedView={
                    route.kind === "finished" ||
                    route.kind === "waiting" ||
                    route.kind === "filed"
                  }
                  screens={listScreens}
                  workingAgentsByScreen={liveWorkingAgentsByScreen}
                  onLoadOlder={loadOlder}
                  pageStatus={pageStatus}
                  workspaces={workspaces}
                  selectedScreenId={activeScreen?.id}
                  activeTag={activeTag}
                  onClearTag={() => setActiveTag(null)}
                  onSelectScreen={handleSelectScreen}
                  onBulkUpdate={handleBulkUpdate}
                  defaultSort={uiConfig.views.defaultSort}
                  showReviewAction={uiConfig.features.reviewStage}
                  onCollapse={() => setListCollapsed(true)}
                  style={!mobileListOpen ? { width: `${listWidth}px` } : undefined}
                  className={cn(
                    !listCollapsed && "lg:flex",
                    mobileListOpen
                      ? "fixed inset-y-0 left-12 z-40 flex shadow-2xl bg-background"
                      : "hidden",
                  )}
                />
                {!listCollapsed && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize ticket list"
                    title="Drag to resize · Double-click to reset"
                    onPointerDown={handleListResizeStart}
                    onDoubleClick={() => setListWidth(DEFAULT_LIST_WIDTH)}
                    className={cn(
                      "hidden w-[5px] -ml-[3px] -mr-[2px] z-20 shrink-0 cursor-col-resize select-none transition-colors lg:block",
                      isResizingList ? "bg-primary/60" : "hover:bg-primary/40",
                    )}
                  />
                )}
              </>
            )}

            {mobileListOpen && (
              <div
                className="fixed inset-0 z-30 bg-black/40 lg:hidden"
                onClick={() => setMobileListOpen(false)}
              />
            )}

            {/* Pane 3: Active Palette Canvas */}
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
              {/* Mobile list toggle bar */}
              <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3 lg:hidden">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setMobileListOpen((o) => !o)}
                >
                  <PanelLeft className="size-3.5" />
                  {listHeader.title} ({listScreens.length})
                </Button>
                {activeScreen && (
                  <span className="truncate text-xs text-muted-foreground max-w-[55%]">
                    {getScreenTitle(activeScreen)}
                  </span>
                )}
              </div>

              {linkStatus ? (
                <div role="status" className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                  {linkStatus}
                </div>
              ) : activeScreen ? (
                <ScreenView
                  screen={activeScreen}
                  liveWorkingAgent={liveWorkingAgentsByScreen.get(activeScreen.id)}
                  workspaces={workspaces}
                  theme={theme}
                  userName={userName}
                  features={uiConfig.features}
                  linearWorkspace={uiConfig.linearWorkspace}
                  pendingSwitchScreen={pendingSwitchScreen}
                  expandedPane={expandedPane}
                  onExpandedPaneChange={setExpandedPane}
                  isParentResizing={isResizingList}
                  onDismissSwitchToast={() => setPendingSwitchScreen(null)}
                  onNavigate={navigate}
                  onSubmitAnswer={handleSubmitAnswer}
                  onUpdateScreen={handleUpdateScreen}
                  onArchiveToggle={handleArchiveToggle}
                  onDirtyChange={(dirty) => {
                    isDirtyRef.current = dirty;
                  }}
                />
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                  <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-card shadow-xs">
                    <Inbox className="size-5 text-muted-foreground" />
                  </div>
                  <h2 className="mt-4 text-sm font-semibold text-foreground">
                    {route.kind === "archived"
                      ? "No archived screens"
                      : route.kind === "stale"
                        ? "No stale or superseded screens"
                        : route.kind === "workspace"
                          ? `No screens in #${route.workspace}`
                          : "Inbox zero"}
                  </h2>
                  <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                    Run <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">maistro ask</code> or{" "}
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">maistro show</code> from any agent session and it will appear here live.
                  </p>
                </div>
              )}
            </main>
          </div>
        )}

        {/* Sweep Done Modal */}
        <SweepDoneModal
          open={sweepDoneOpen}
          onClose={() => setSweepDoneOpen(false)}
          onConfirmDone={(ids) => {
            wsRef.current?.bulkUpdate(ids, { status: "done" });
          }}
          onNavigate={navigate}
        />

        {/* Top-left live notification toasts */}
        {liveToasts.length > 0 && (
          <div className="pointer-events-none fixed left-4 top-4 z-50 flex w-80 flex-col gap-2">
            {liveToasts.map((n) => {
              const href = `/w/${encodeURIComponent(n.workspace)}/${encodeURIComponent(n.screenId)}`;
              const dotClass =
                n.kind === "created"
                  ? "bg-amber-500"
                  : n.kind === "review"
                    ? "bg-purple-500"
                    : n.kind === "done"
                      ? "bg-emerald-500"
                      : n.kind === "failed"
                        ? "bg-rose-500"
                        : n.kind === "reply"
                          ? "bg-sky-500"
                          : "bg-muted-foreground";
              const dismissToast = () => {
                const t = toastTimersRef.current.get(n.id);
                if (t !== undefined) {
                  window.clearTimeout(t);
                  toastTimersRef.current.delete(n.id);
                }
                setLiveToasts((prev) => prev.filter((item) => item.id !== n.id));
              };
              return (
                <div
                  key={n.id}
                  className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-border bg-background/95 p-3 shadow-lg backdrop-blur transition-all"
                >
                  <a
                    href={href}
                    onClick={(e) => {
                      if (isModifiedClick(e)) return;
                      e.preventDefault();
                      dismissToast();
                      navigate(href);
                    }}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  >
                    <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", dotClass)} />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate text-xs font-semibold text-foreground">
                        {n.title}
                      </div>
                      <p className="line-clamp-2 text-[11px] text-muted-foreground">
                        {n.message}
                      </p>
                      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground/80">
                        <span className="font-mono">#{n.workspace}</span>
                        {n.author && (
                          <>
                            <span>·</span>
                            <span>{n.author}</span>
                          </>
                        )}
                        <span className="ml-auto font-medium text-primary">Open →</span>
                      </div>
                    </div>
                  </a>
                  <button
                    type="button"
                    onClick={dismissToast}
                    aria-label="Dismiss toast"
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Command Palette (Cmd+K) */}
        <CommandPalette
          open={cmdOpen}
          onOpenChange={setCmdOpen}
          workspaces={workspaces}
          screens={screens}
          onOpenNewTicket={() => setNewTicketOpen(true)}
          onNavigate={navigate}
        />

        <NewTicketModal
          open={newTicketOpen}
          onOpenChange={setNewTicketOpen}
          workspaces={workspaces}
          defaultWorkspace={route.kind === "workspace" ? route.workspace : undefined}
          defaultDestination={route.kind === "deferred" ? "backlog" : "inbox"}
          onUpdateScreen={handleUpdateScreen}
          onNavigate={navigate}
        />
      </div>
    </TooltipProvider>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
