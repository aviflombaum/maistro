import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Compass,
  Copy,
  CornerUpRight,
  ExternalLink,
  Eye,
  FileCode2,
  FileDiff,
  FilePlus2,
  FileText,
  Flag,
  FolderCheck,
  FolderGit2,
  FolderKanban,
  FolderOpen,
  GitPullRequest,
  Globe,
  Hourglass,
  ImagePlus,
  Info,
  Link2,
  ListTodo,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Scale,
  Send,
  Sparkles,
  Star,
  StickyNote,
  Tag,
  Terminal,
  Ticket,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import { Component, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ArtifactRef,
  AttachmentRef,
  CardBlock,
  ChecklistBlock,
  ChecklistItem,
  ChoiceBlock,
  CompareBlock,
  ItemPriority,
  LinearIssueInput,
  LinearIssueRef,
  LiveAgentSession,
  MetricsBlock,
  PaletteBlock,
  PrRef,
  ReviewRequest,
  ScreenRecord,
  ScreenResponse,
  ScreenStatus,
  ScreenUpdatePatch,
  TableBlock,
  TaskBlock,
  UiConfigSnapshot,
  WorkspaceSummary,
} from "../../src/types.ts";
import {
  copyToClipboard,
  formatLinearIssueLabel,
  formatRelativeTime,
  formatShortPath,
  getArtifactDisplayName,
  getLinearStateTone,
  resolveLinearIssueUrl,
  getScreenEffort,
  getScreenHarness,
  getScreenModel,
  getScreenTitle,
  canEditResponses,
  isActionableBlock,
  isModifiedClick,
  isTypingTarget,
  normalizeBlocks,
  STATUS_META,
  TONE_BADGE_CLASS,
} from "../lib/helpers.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { cn } from "../lib/utils.ts";
import {
  clearDraft,
  deferItem,
  executeScreen,
  focusCmux,
  loadDraft,
  openArtifact,
  requestScreenArtifact,
  saveDraft,
  uploadAttachment,
} from "../lib/ws.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { ItemThread, useItemQuestion } from "./ItemThread.tsx";
import { ArtifactPreviewDrawer } from "./ArtifactPreviewDrawer.tsx";
import { CodeBlockView } from "./CodeBlock.tsx";
import { CreateSkillDrawer } from "./CreateSkillDrawer.tsx";
import { DiffBlockView } from "./DiffBlock.tsx";
import { FlowBlockView } from "./FlowBlock.tsx";
import { ResearchDrawer } from "./ResearchDrawer.tsx";
import { ReviewDrawer } from "./ReviewDrawer.tsx";
import { WorkspacePicker } from "./WorkspacePicker.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Checkbox } from "./ui/checkbox.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";
import { Input } from "./ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select.tsx";
import { Textarea } from "./ui/textarea.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

interface ScreenViewProps {
  screen: ScreenRecord;
  liveWorkingAgent?: LiveAgentSession;
  workspaces: WorkspaceSummary[];
  theme: "dark" | "light";
  userName?: string;
  features?: UiConfigSnapshot["features"];
  linearWorkspace?: string;
  pendingSwitchScreen?: ScreenRecord | null;
  expandedPane?: null | "ticket" | "artifact";
  onExpandedPaneChange?: (pane: null | "ticket" | "artifact") => void;
  isParentResizing?: boolean;
  onDismissSwitchToast: () => void;
  onNavigate: (path: string) => void;
  onSubmitAnswer: (screenId: string, response: ScreenResponse) => boolean;
  onUpdateScreen: (screenId: string, patch: ScreenUpdatePatch) => boolean;
  onArchiveToggle: (screen: ScreenRecord) => void;
  onDirtyChange: (dirty: boolean) => void;
}

interface ActionToast {
  kind: "success" | "error";
  message: string;
}

const ARTIFACT_WIDTH_KEY = "maistro.artifactWidth";
const DEFAULT_ARTIFACT_WIDTH = 520;
const MIN_ARTIFACT_WIDTH = 320;

function getInitialArtifactWidth(): number {
  try {
    const raw = Number(localStorage.getItem(ARTIFACT_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_ARTIFACT_WIDTH) {
      return Math.round(raw);
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_ARTIFACT_WIDTH;
}

const ALL_STATUSES: ScreenStatus[] = [
  "pending",
  "answered",
  "shown",
  "review",
  "waiting",
  "filed",
  "deferred",
  "done",
  "superseded",
  "dismissed",
];

function buildInitialState(screen: ScreenRecord, blocks: PaletteBlock[]) {
  const draft = loadDraft(screen.id);
  if (screen.response) {
    return {
      decisions: { ...screen.response.decisions, ...(draft?.decisions ?? {}) },
      checklists: { ...screen.response.checklists, ...(draft?.checklists ?? {}) },
      comments: { ...screen.response.comments, ...(draft?.comments ?? {}) },
      note: draft?.note || screen.response.note || "",
      fromDraft: Boolean(draft),
    };
  }

  const defaultDecisions: Record<string, string | string[] | null> = {};
  const defaultChecklists: Record<string, string[]> = {};

  for (const b of blocks) {
    if (b.kind === "choice") {
      const preselected = b.options.filter((o) => o.selected).map((o) => o.value);
      defaultDecisions[b.id] = b.multi ? preselected : (preselected[0] ?? null);
    } else if (b.kind === "checklist") {
      defaultChecklists[b.id] = b.items.filter((it) => it.checked).map((it) => it.id);
    }
  }

  if (draft) {
    return {
      decisions: { ...defaultDecisions, ...draft.decisions },
      checklists: { ...defaultChecklists, ...draft.checklists },
      comments: { ...draft.comments },
      note: draft.note,
      fromDraft: true,
    };
  }

  return {
    decisions: defaultDecisions,
    checklists: defaultChecklists,
    comments: {},
    note: "",
    fromDraft: false,
  };
}

class BlockErrorBoundary extends Component<
  { blockId: string; children: ReactNode },
  { error: string | null }
> {
  override state: { error: string | null } = { error: null };

  static getDerivedStateFromError(err: unknown): { error: string } {
    return { error: err instanceof Error ? err.message : "Failed to render block" };
  }

  override componentDidUpdate(prevProps: { blockId: string }) {
    if (prevProps.blockId !== this.props.blockId && this.state.error) {
      this.setState({ error: null });
    }
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="rounded-md border border-rose-500/35 bg-rose-500/[0.06] px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          Block <code className="font-mono">{this.props.blockId}</code> failed to render: {this.state.error}
        </div>
      );
    }
    return this.props.children;
  }
}

export function ScreenView({
  screen,
  liveWorkingAgent,
  workspaces,
  theme,
  userName = "You",
  features,
  linearWorkspace,
  pendingSwitchScreen,
  expandedPane = null,
  onExpandedPaneChange,
  isParentResizing = false,
  onDismissSwitchToast,
  onNavigate,
  onSubmitAnswer,
  onUpdateScreen,
  onArchiveToggle,
  onDirtyChange,
}: ScreenViewProps) {
  const blocks = useMemo(() => normalizeBlocks(screen.spec), [screen.spec]);
  const readOnly = !canEditResponses(screen);
  const canSubmit = !readOnly && screen.mode === "ask" && screen.status === "pending";

  // Ask form & item execution state
  const [decisions, setDecisions] = useState<Record<string, string | string[] | null>>({});
  const [checklists, setChecklists] = useState<Record<string, string[]>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});
  const [requestingArtifact, setRequestingArtifact] = useState<"diff" | "diagram" | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [sectionFilter, setSectionFilter] = useState<"all" | "tasks" | "info">("all");
  const [showExecPreview, setShowExecPreview] = useState(false);
  const [attachmentsByKey, setAttachmentsByKey] = useState<Record<string, AttachmentRef[]>>(
    () => screen.itemAttachments ?? {},
  );
  const [uploadingAttachmentKey, setUploadingAttachmentKey] = useState<string | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(() => new Set());
  const [copiedRef, setCopiedRef] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedScreenLink, setCopiedScreenLink] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [executingItemId, setExecutingItemId] = useState<string | null>(null);
  const [deferringItemId, setDeferringItemId] = useState<string | null>(null);
  const [skillDrawerBlock, setSkillDrawerBlock] = useState<PaletteBlock | null>(null);
  const [researchDrawerBlock, setResearchDrawerBlock] = useState<PaletteBlock | null>(null);
  const [reviewDrawerBlock, setReviewDrawerBlock] = useState<PaletteBlock | null>(null);
  const [jumpingCmux, setJumpingCmux] = useState(false);
  const [actionToast, setActionToast] = useState<ActionToast | null>(null);

  // Inline title edit state
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(getScreenTitle(screen));

  // Tags popover state
  const [tagInput, setTagInput] = useState("");

  // Linked artifacts state
  const [previewArtifact, setPreviewArtifact] = useState<ArtifactRef | null>(null);
  const [artifactWidth, setArtifactWidth] = useState<number>(getInitialArtifactWidth);
  const [isResizingArtifact, setIsResizingArtifact] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const artifactResizeCleanupRef = useRef<(() => void) | null>(null);
  const [artifactPopoverOpen, setArtifactPopoverOpen] = useState(false);
  const [artifactPathInput, setArtifactPathInput] = useState("");
  const [artifactTitleInput, setArtifactTitleInput] = useState("");

  // Linked Linear issues state
  const [linearPopoverOpen, setLinearPopoverOpen] = useState(false);
  const [linearRefInput, setLinearRefInput] = useState("");
  const [linearTitleInput, setLinearTitleInput] = useState("");

  // Persistent Notes state
  const [notesDraft, setNotesDraft] = useState(screen.notes ?? "");
  const [notesSaveState, setNotesSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const notesTimerRef = useRef<number | null>(null);
  const commentTimersRef = useRef<Record<string, number>>({});
  const toastTimerRef = useRef<number | null>(null);
  const lastSavedNotesRef = useRef(screen.notes ?? "");

  const hydratedScreenId = useRef<string | null>(null);
  const userEditedRef = useRef(false);
  const blockRefs = useRef<(HTMLElement | null)[]>([]);
  const commentRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  const showToast = (kind: "success" | "error", message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setActionToast({ kind, message });
    toastTimerRef.current = window.setTimeout(() => {
      setActionToast(null);
      toastTimerRef.current = null;
    }, 3200);
  };

  // Sync title when screen or title changes
  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft(getScreenTitle(screen));
  }, [screen.id, screen.title, screen.spec.title]);

  // Reset artifact preview when switching to a different screen
  useEffect(() => {
    setPreviewArtifact(null);
    if (expandedPane === "artifact") {
      onExpandedPaneChange?.(null);
    }
  }, [screen.id]);

  // Persist artifact drawer width
  useEffect(() => {
    try {
      localStorage.setItem(ARTIFACT_WIDTH_KEY, String(artifactWidth));
    } catch {
      // Ignore
    }
  }, [artifactWidth]);

  // Observe ScreenView container width so artifact drawer clamps gracefully on narrow windows
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      artifactResizeCleanupRef.current?.();
    };
  }, []);

  const getArtifactBounds = useCallback((cw: number) => {
    if (cw <= 0) return { min: MIN_ARTIFACT_WIDTH, max: DEFAULT_ARTIFACT_WIDTH };
    const maxByRatio = Math.floor(cw * 0.78);
    // Reserve enough space for the ticket pane on narrower windows so the title isn't crushed
    const maxComfort =
      cw >= 660
        ? Math.max(MIN_ARTIFACT_WIDTH, cw - 340)
        : Math.max(240, Math.floor(cw * 0.55));
    const max = Math.max(MIN_ARTIFACT_WIDTH, Math.min(maxByRatio, maxComfort));
    const min = Math.min(MIN_ARTIFACT_WIDTH, max);
    return { min, max };
  }, []);

  const clampedArtifactWidth = useMemo(() => {
    const { min, max } = getArtifactBounds(containerWidth);
    return Math.max(min, Math.min(max, artifactWidth));
  }, [artifactWidth, containerWidth, getArtifactBounds]);

  const handleArtifactResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      artifactResizeCleanupRef.current?.();

      const startX = e.clientX;
      const startWidth = clampedArtifactWidth;
      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;

      setIsResizingArtifact(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";

      const onMove = (ev: PointerEvent) => {
        const cw = containerRef.current?.clientWidth ?? containerWidth;
        const { min, max } = getArtifactBounds(cw);
        const next = Math.max(min, Math.min(max, Math.round(startWidth + (startX - ev.clientX))));
        setArtifactWidth(next);
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        setIsResizingArtifact(false);
        artifactResizeCleanupRef.current = null;
      };

      artifactResizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [clampedArtifactWidth, containerWidth, getArtifactBounds],
  );

  const openPreviewArtifact = (art: ArtifactRef | null) => {
    setPreviewArtifact(art);
    if (art && expandedPane === "ticket") {
      onExpandedPaneChange?.(null);
    } else if (!art && expandedPane === "artifact") {
      onExpandedPaneChange?.(null);
    }
  };

  useEffect(() => {
    if (notesTimerRef.current !== null) {
      window.clearTimeout(notesTimerRef.current);
      notesTimerRef.current = null;
    }
    const incoming = screen.notes ?? "";
    setNotesDraft(incoming);
    lastSavedNotesRef.current = incoming;
    setNotesSaveState("idle");
  }, [screen.id]);

  // If server updates notes while user hasn't diverged, sync silently
  useEffect(() => {
    const incoming = screen.notes ?? "";
    if (incoming !== lastSavedNotesRef.current && notesDraft === lastSavedNotesRef.current) {
      setNotesDraft(incoming);
      lastSavedNotesRef.current = incoming;
    }
  }, [screen.notes]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (notesTimerRef.current !== null) {
        window.clearTimeout(notesTimerRef.current);
      }
      for (const t of Object.values(commentTimersRef.current)) {
        window.clearTimeout(t);
      }
      commentTimersRef.current = {};
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Re-initialize ask state whenever screen.id or screen.status changes
  useEffect(() => {
    const init = buildInitialState(screen, blocks);
    setDecisions(init.decisions);
    setChecklists(init.checklists);
    setComments(init.comments);
    setNote(init.note);
    setFocusedIndex(0);
    setSelectedItems(new Set());
    setSubmitting(false);
    setExecutingItemId(null);

    const initiallyOpen: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(init.comments)) {
      if (!k.includes(":L") && v.trim()) {
        initiallyOpen[k] = true;
      }
    }
    setOpenComments(initiallyOpen);
    setExpandedCards({});
    setExpandedDiffs({});
    setSectionFilter("all");
    setShowExecPreview(false);
    setAttachmentsByKey(screen.itemAttachments ?? {});
    hydratedScreenId.current = screen.id;
    userEditedRef.current = init.fromDraft;
    onDirtyChange(!readOnly && init.fromDraft);
  }, [screen.id, screen.status]);

  // Persist draft on edits (including comments/notes on show screens so nothing is ever lost)
  useEffect(() => {
    if (hydratedScreenId.current !== screen.id) return;
    if (!userEditedRef.current) return;
    saveDraft(screen.id, { decisions, checklists, comments, note });
    if (!readOnly) onDirtyChange(true);
  }, [decisions, checklists, comments, note, readOnly, screen.id]);

  const markEdited = () => {
    userEditedRef.current = true;
  };

  const starredItems = screen.starredItems ?? [];
  const starredSet = useMemo(() => new Set(starredItems), [starredItems]);

  const terminalProvider: "ghostty" | "rex" | "cmux" | null =
    (screen.provenance?.terminal === "ghostty" || screen.provenance?.terminal === "rex") &&
    (screen.provenance?.terminalSurfaceId || screen.provenance?.terminalWorkspaceId)
      ? screen.provenance.terminal
      : screen.provenance?.cmuxWorkspaceId ||
          screen.provenance?.cmuxSurfaceId ||
          screen.provenance?.cmuxPanelId
        ? "cmux"
        : null;
  const terminalLabel =
    terminalProvider === "ghostty" ? "Ghostty" : terminalProvider === "rex" ? "Rex" : "cmux";
  const terminalWorkspaceName =
    screen.provenance?.terminalWorkspaceName || screen.provenance?.cmuxWorkspaceName;
  const hasCmuxTarget = terminalProvider !== null;
  const canDispatchCmux = hasCmuxTarget;
  const isWaiterLive = screen.hasWaiter === true;
  const [, setWaiterGraceTick] = useState(0);
  const isWithinWaiterGrace =
    screen.status === "pending" && !isWaiterLive && Date.now() - screen.createdAt < 3000;
  useEffect(() => {
    if (!isWithinWaiterGrace) return;
    const rem = Math.max(50, 3050 - (Date.now() - screen.createdAt));
    const t = window.setTimeout(() => setWaiterGraceTick((n) => n + 1), rem);
    return () => window.clearTimeout(t);
  }, [isWithinWaiterGrace, screen.id, screen.createdAt]);

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    const current = getScreenTitle(screen);
    if (!trimmed) {
      setTitleDraft(current);
      return;
    }
    if (trimmed !== current) {
      onUpdateScreen(screen.id, { title: trimmed });
    }
  };

  const persistNotesNow = (value: string) => {
    if (notesTimerRef.current !== null) {
      window.clearTimeout(notesTimerRef.current);
      notesTimerRef.current = null;
    }
    if (value === lastSavedNotesRef.current) return;
    lastSavedNotesRef.current = value;
    onUpdateScreen(screen.id, { notes: value });
    setNotesSaveState("saved");
    window.setTimeout(() => {
      setNotesSaveState((prev) => (prev === "saved" ? "idle" : prev));
    }, 1800);
  };

  const handleNotesChange = (value: string) => {
    setNotesDraft(value);
    setNotesSaveState("saving");
    if (notesTimerRef.current !== null) {
      window.clearTimeout(notesTimerRef.current);
    }
    notesTimerRef.current = window.setTimeout(() => {
      persistNotesNow(value);
    }, 650);
  };

  const handleAddTag = () => {
    const clean = tagInput.trim().toLowerCase();
    if (!clean) return;
    const current = screen.tags ?? [];
    if (!current.includes(clean)) {
      onUpdateScreen(screen.id, { addTags: [clean] });
    }
    setTagInput("");
  };

  const handleRemoveTag = (tag: string) => {
    onUpdateScreen(screen.id, { removeTags: [tag] });
  };

  const handleToggleStar = (itemId: string) => {
    const next = starredSet.has(itemId)
      ? starredItems.filter((id) => id !== itemId)
      : [...starredItems, itemId];
    onUpdateScreen(screen.id, { starredItems: next });
  };

  const handleToggleSelectItem = (itemId: string, checked?: boolean) => {
    setSelectedItems((prev) => {
      const next = new Set(prev);
      const shouldSelect = checked ?? !prev.has(itemId);
      if (shouldSelect) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
  };

  const handleSelectStarred = () => {
    const validIds = new Set(blocks.map((b) => b.id));
    const starredInScreen = starredItems.filter((id) => validIds.has(id));
    if (starredInScreen.length === 0) return;
    setSelectedItems(new Set(starredInScreen));
  };

  const openBlocks = useMemo(
    () =>
      blocks.filter((b) => {
        const st = screen.itemStates?.[b.id]?.state;
        return st !== "done" && st !== "deferred";
      }),
    [blocks, screen.itemStates],
  );

  const resolvedBlocks = useMemo(
    () =>
      blocks.filter((b) => {
        const st = screen.itemStates?.[b.id]?.state;
        return st === "done" || st === "deferred";
      }),
    [blocks, screen.itemStates],
  );

  // Sync attachments when server pushes updates
  useEffect(() => {
    setAttachmentsByKey(screen.itemAttachments ?? {});
  }, [screen.itemAttachments]);

  const handlePasteImage = async (
    targetKey: string,
    e: React.ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>,
  ) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length === 0) return;

    e.preventDefault();
    setUploadingAttachmentKey(targetKey);
    try {
      const uploaded: AttachmentRef[] = [];
      for (const file of imageFiles) {
        const res = await uploadAttachment(file);
        if (res.ok && res.attachment) {
          uploaded.push(res.attachment);
        } else {
          showToast("error", res.error || "Failed to upload pasted image");
        }
      }
      if (uploaded.length > 0) {
        const nextList = [...(attachmentsByKey[targetKey] ?? []), ...uploaded];
        setAttachmentsByKey((prev) => ({ ...prev, [targetKey]: nextList }));
        onUpdateScreen(screen.id, { itemAttachments: { [targetKey]: nextList } });
        showToast(
          "success",
          `Attached ${uploaded.length} image${uploaded.length === 1 ? "" : "s"}`,
        );
      }
    } finally {
      setUploadingAttachmentKey(null);
    }
  };

  const handleRemoveAttachment = (targetKey: string, attachmentId: string) => {
    const nextList = (attachmentsByKey[targetKey] ?? []).filter((a) => a.id !== attachmentId);
    setAttachmentsByKey((prev) => {
      const next = { ...prev };
      if (nextList.length === 0) delete next[targetKey];
      else next[targetKey] = nextList;
      return next;
    });
    onUpdateScreen(screen.id, {
      itemAttachments: { [targetKey]: nextList.length > 0 ? nextList : null },
    });
  };

  const actionableOpenBlocks = useMemo(
    () => openBlocks.filter((b) => isActionableBlock(b, screen.actionableOverrides)),
    [openBlocks, screen.actionableOverrides],
  );

  const infoOpenBlocks = useMemo(
    () => openBlocks.filter((b) => !isActionableBlock(b, screen.actionableOverrides)),
    [openBlocks, screen.actionableOverrides],
  );

  const visibleTaskBlocks = sectionFilter === "info" ? [] : actionableOpenBlocks;
  const visibleInfoBlocks = sectionFilter === "tasks" ? [] : infoOpenBlocks;
  const visibleOpenBlocks = useMemo(
    () => [...visibleTaskBlocks, ...visibleInfoBlocks],
    [visibleTaskBlocks, visibleInfoBlocks],
  );

  const allBlocksSelected =
    actionableOpenBlocks.length > 0 && actionableOpenBlocks.every((b) => selectedItems.has(b.id));

  const handleToggleSelectAll = () => {
    if (allBlocksSelected) {
      setSelectedItems(new Set());
    } else {
      setSelectedItems(new Set(actionableOpenBlocks.map((b) => b.id)));
    }
  };

  const handleSelectChoice = (block: ChoiceBlock, value: string) => {
    if (readOnly) return;
    markEdited();
    if (!canSubmit && isActionableBlock(block, screen.actionableOverrides)) {
      handleToggleSelectItem(block.id, true);
    }
    setDecisions((prev) => {
      if (block.multi) {
        const current = Array.isArray(prev[block.id]) ? (prev[block.id] as string[]) : [];
        const next = current.includes(value)
          ? current.filter((v) => v !== value)
          : [...current, value];
        return { ...prev, [block.id]: next };
      }
      return { ...prev, [block.id]: value };
    });
  };

  const handleToggleChecklist = (block: ChecklistBlock, itemId: string) => {
    if (readOnly) return;
    markEdited();
    let nextChecked: string[] = [];
    setChecklists((prev) => {
      const current = prev[block.id] ?? [];
      nextChecked = current.includes(itemId)
        ? current.filter((id) => id !== itemId)
        : [...current, itemId];
      return { ...prev, [block.id]: nextChecked };
    });
    // Auto-select this checklist block when checking an item so Execute Selected is immediately ready
    if (isActionableBlock(block, screen.actionableOverrides)) {
      setSelectedItems((prev) => {
        const already = prev.has(block.id);
        const current = checklists[block.id] ?? [];
        const willAdd = !current.includes(itemId);
        if (willAdd && !already) {
          const next = new Set(prev);
          next.add(block.id);
          return next;
        }
        return prev;
      });
    }
  };

  const persistCommentNow = (key: string, value: string) => {
    const existingTimer = commentTimersRef.current[key];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      delete commentTimersRef.current[key];
    }
    onUpdateScreen(screen.id, {
      itemComments: { [key]: value.trim() ? value : null },
    });
  };

  const setCommentDraft = (key: string, value: string) => {
    setComments((prev) => {
      const next = { ...prev };
      if (!value) delete next[key];
      else next[key] = value;
      return next;
    });
  };

  const handleCommentChange = (key: string, value: string) => {
    markEdited();
    setCommentDraft(key, value);
    const existingTimer = commentTimersRef.current[key];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    commentTimersRef.current[key] = window.setTimeout(() => {
      delete commentTimersRef.current[key];
      onUpdateScreen(screen.id, {
        itemComments: { [key]: value.trim() ? value : null },
      });
    }, 600);
  };

  const getCleanedComments = (onlyItemId?: string) => {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(comments)) {
      const trimmed = v.trim();
      if (!trimmed) continue;
      if (onlyItemId && k !== onlyItemId && !k.startsWith(`${onlyItemId}:L`)) {
        continue;
      }
      cleaned[k] = trimmed;
    }
    return cleaned;
  };

  const handleSubmit = () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    const payload: ScreenResponse = {
      action: "submit",
      starredItems,
      decisions,
      checklists,
      comments: getCleanedComments(),
      ...(Object.keys(attachmentsByKey).length > 0 ? { attachments: attachmentsByKey } : {}),
      note: note.trim(),
    };
    const sent = onSubmitAnswer(screen.id, payload);
    if (sent) {
      clearDraft(screen.id);
      userEditedRef.current = false;
      onDirtyChange(false);
    } else {
      setSubmitting(false);
    }
  };

  const handleExecuteItems = async (
    itemIds: string[],
    singleItemId?: string,
    checklistsOverride?: Record<string, string[]>,
    forceCmux = false,
  ) => {
    if (itemIds.length === 0 || submitting || executingItemId) return;
    if (singleItemId) {
      setExecutingItemId(singleItemId);
    } else {
      setSubmitting(true);
    }

    const dispatchCmux = canDispatchCmux;
    const cleanedComments = getCleanedComments(singleItemId);
    const effectiveChecklists = checklistsOverride
      ? { ...checklists, ...checklistsOverride }
      : checklists;
    const relevantAttachments: Record<string, AttachmentRef[]> = {};
    for (const id of itemIds) {
      if (attachmentsByKey[id]?.length) relevantAttachments[id] = attachmentsByKey[id]!;
    }
    if (attachmentsByKey["_note"]?.length) {
      relevantAttachments["_note"] = attachmentsByKey["_note"]!;
    }

    try {
      const res = await executeScreen(screen.id, {
        action: "execute_selected",
        selectedItems: itemIds,
        starredItems,
        decisions,
        checklists: effectiveChecklists,
        comments: cleanedComments,
        ...(Object.keys(relevantAttachments).length > 0 ? { attachments: relevantAttachments } : {}),
        note: note.trim(),
        ...(dispatchCmux ? { dispatchCmux: true } : {}),
        ...(forceCmux ? { forceCmux: true } : {}),
      });

      if (!res.ok) {
        showToast("error", res.error || "Failed to execute selection");
        return;
      }

      if (res.dispatched === "waiter") {
        // Never wipe other items' draft comments when executing a single item or subset
        if (!singleItemId && itemIds.length >= blocks.length) {
          clearDraft(screen.id);
          userEditedRef.current = false;
          onDirtyChange(false);
        }
        setSelectedItems(new Set());
        showToast(
          "success",
          res.awaitingAck
            ? `Delivered ${itemIds.length} item${itemIds.length === 1 ? "" : "s"} to waiter — auto-falling back to cmux if unacknowledged`
            : `Started ${itemIds.length} item${itemIds.length === 1 ? "" : "s"} on waiting agent`,
        );
      } else if (res.dispatched === "cmux" || res.dispatched === "ghostty" || res.dispatched === "rex") {
        setSelectedItems(new Set());
        const targetLabel =
          res.dispatched === "ghostty" ? "Ghostty" : res.dispatched === "rex" ? "Rex" : "cmux";
        showToast(
          "success",
          `Started ${itemIds.length} item${itemIds.length === 1 ? "" : "s"} in ${targetLabel} agent`,
        );
      } else {
        setSelectedItems(new Set());
        const copied = res.prompt ? await copyToClipboard(res.prompt) : false;
        showToast(
          res.warning ? "error" : "success",
          res.warning
            ? `${res.warning}${copied ? " (Prompt copied)" : ""}`
            : copied
              ? `No live agent attached — queued & copied prompt for ${itemIds.length} item${itemIds.length === 1 ? "" : "s"}`
              : `No live agent attached — queued ${itemIds.length} item${itemIds.length === 1 ? "" : "s"}`,
        );
      }
    } finally {
      setSubmitting(false);
      setExecutingItemId(null);
    }
  };

  const handleLaunchResearch = async (payload: {
    itemId: string;
    depth: "quick" | "codebase" | "deep";
    prompt: string;
    skills: string[];
  }) => {
    if (submitting || executingItemId) return;
    setExecutingItemId(payload.itemId);
    const dispatchCmux = canDispatchCmux;
    const cleanedComments = getCleanedComments(payload.itemId);
    try {
      const res = await executeScreen(screen.id, {
        action: "research",
        selectedItems: [payload.itemId],
        starredItems,
        research: {
          depth: payload.depth,
          prompt: payload.prompt,
          skills: payload.skills,
        },
        decisions,
        checklists,
        comments: cleanedComments,
        note: note.trim(),
        ...(dispatchCmux ? { dispatchCmux: true } : {}),
      });
      if (!res.ok) {
        showToast("error", res.error || "Failed to launch research");
        return;
      }
      setResearchDrawerBlock(null);
      if (res.dispatched === "waiter") {
        showToast("success", "Research started on waiting agent");
      } else if (res.dispatched === "cmux" || res.dispatched === "ghostty" || res.dispatched === "rex") {
        const targetLabel =
          res.dispatched === "ghostty" ? "Ghostty" : res.dispatched === "rex" ? "Rex" : "cmux";
        showToast("success", `Research dispatched to ${targetLabel} agent`);
      } else {
        const copied = res.prompt ? await copyToClipboard(res.prompt) : false;
        showToast(
          res.warning ? "error" : "success",
          res.warning
            ? `${res.warning}${copied ? " (Prompt copied)" : ""}`
            : copied
              ? "Research queued & copied prompt to clipboard"
              : "Research queued",
        );
      }
    } finally {
      setExecutingItemId(null);
    }
  };

  const handleLaunchReview = async (payload: { itemId: string } & ReviewRequest) => {
    if (submitting || executingItemId) return;
    setExecutingItemId(payload.itemId);
    const dispatchCmux = canDispatchCmux;
    const cleanedComments = getCleanedComments(payload.itemId);
    try {
      const res = await executeScreen(screen.id, {
        action: "review",
        selectedItems: [payload.itemId],
        starredItems,
        review: {
          reviewer: payload.reviewer,
          lens: payload.lens,
          prompt: payload.prompt,
          skills: payload.skills,
        },
        decisions,
        checklists,
        comments: cleanedComments,
        note: note.trim(),
        ...(dispatchCmux ? { dispatchCmux: true } : {}),
      });
      if (!res.ok) {
        showToast("error", res.error || "Failed to launch review");
        return;
      }
      setReviewDrawerBlock(null);
      if (res.dispatched === "waiter") {
        showToast("success", `Started ${payload.reviewer} review on waiting agent`);
      } else if (res.dispatched === "cmux" || res.dispatched === "ghostty" || res.dispatched === "rex") {
        const targetLabel =
          res.dispatched === "ghostty" ? "Ghostty" : res.dispatched === "rex" ? "Rex" : "cmux";
        showToast("success", `Dispatched ${payload.reviewer} review to ${targetLabel} agent`);
      } else {
        const copied = res.prompt ? await copyToClipboard(res.prompt) : false;
        showToast(
          res.warning ? "error" : "success",
          res.warning
            ? `${res.warning}${copied ? " (Prompt copied)" : ""}`
            : copied
              ? "Review queued & copied prompt to clipboard"
              : "Review queued",
        );
      }
    } finally {
      setExecutingItemId(null);
    }
  };

  const { askingItemId, ask } = useItemQuestion(screen.id, showToast, (blockId, text, attachments) => {
    // A delayed failure must not restore a previous screen's draft into the current one.
    if (hydratedScreenId.current === screen.id) {
      setCommentDraft(blockId, text);
      persistCommentNow(blockId, text);
      if (attachments) {
        setAttachmentsByKey((prev) => {
          const next = { ...prev };
          if (attachments.length) next[blockId] = attachments;
          else delete next[blockId];
          return next;
        });
      }
    } else {
      onUpdateScreen(screen.id, { itemComments: { [blockId]: text || null } });
    }
    if (attachments) {
      onUpdateScreen(screen.id, { itemAttachments: { [blockId]: attachments.length ? attachments : null } });
    }
  });

  const handleDeferItem = async (block: PaletteBlock) => {
    if (deferringItemId) return;
    setDeferringItemId(block.id);
    try {
      const res = await deferItem(screen.id, {
        itemId: block.id,
        priority: screen.itemPriorities?.[block.id],
        comment: comments[block.id]?.trim(),
        note: note.trim(),
      });
      if (!res.ok) {
        showToast("error", res.error || "Failed to defer item");
      } else {
        setSelectedItems((prev) => {
          const next = new Set(prev);
          next.delete(block.id);
          return next;
        });
        showToast("success", `Deferred to ${res.relativePath || res.filePath}`);
      }
    } finally {
      setDeferringItemId(null);
    }
  };

  const handleFocusCmux = async () => {
    if (jumpingCmux || !hasCmuxTarget) return;
    setJumpingCmux(true);
    try {
      const res = await focusCmux(screen.id);
      if (res.ok) {
        showToast(
          "success",
          `Focused ${terminalLabel}${terminalWorkspaceName ? ` · ${terminalWorkspaceName}` : ""}`,
        );
      } else {
        if (res.command) {
          await copyToClipboard(res.command);
        }
        showToast("error", res.error || `Could not focus ${terminalLabel} pane`);
      }
    } finally {
      setJumpingCmux(false);
    }
  };

  const handleRequestArtifact = async (kind: "diff" | "diagram", itemId?: string) => {
    if (requestingArtifact) return;
    setRequestingArtifact(kind);
    const label = kind === "diff" ? "code diff" : "summary & architecture diagram";
    try {
      const res = await requestScreenArtifact(screen.id, kind, itemId);
      if (!res.ok) {
        showToast("error", res.error || `Failed to request ${label}`);
        return;
      }
      if (res.dispatched === "waiter") {
        showToast("success", `Requested ${label} from waiting agent`);
      } else if (res.dispatched === "cmux" || res.dispatched === "ghostty" || res.dispatched === "rex") {
        const targetLabel =
          res.dispatched === "ghostty" ? "Ghostty" : res.dispatched === "rex" ? "Rex" : "cmux";
        showToast(
          "success",
          `Requested ${label} from live ${res.author || targetLabel} agent`,
        );
      } else if (res.dispatched === "local" && res.screenId && res.workspace) {
        showToast("success", "Generated local git diff board");
        onNavigate(`/w/${encodeURIComponent(res.workspace)}/${encodeURIComponent(res.screenId)}`);
      } else {
        const copied = res.prompt ? await copyToClipboard(res.prompt) : false;
        showToast(
          "success",
          copied
            ? `No live agent attached — copied ${label} request prompt`
            : `No live agent attached for ${label}`,
        );
      }
    } finally {
      setRequestingArtifact(null);
    }
  };

  // Keyboard shortcuts: J/K navigate rows, 1-9 select choice, C comment, S star, X select, Cmd/Ctrl+Enter submit/execute
  const keyDownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyDownHandlerRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      if (selectedItems.size > 0) {
        e.preventDefault();
        void handleExecuteItems(Array.from(selectedItems));
      } else if (canSubmit) {
        e.preventDefault();
        handleSubmit();
      }
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;
    if (blocks.length === 0) return;

    if (e.key === "j" || e.key === "J") {
      e.preventDefault();
      setFocusedIndex((prev) => {
        const next = Math.min(Math.max(0, visibleOpenBlocks.length - 1), prev + 1);
        blockRefs.current[next]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return next;
      });
    } else if (e.key === "k" || e.key === "K") {
      e.preventDefault();
      setFocusedIndex((prev) => {
        const next = Math.max(0, prev - 1);
        blockRefs.current[next]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return next;
      });
    } else if (e.key === "c" || e.key === "C") {
      const targetBlock = visibleOpenBlocks[focusedIndex];
      if (!targetBlock) return;
      e.preventDefault();
      setOpenComments((prev) => ({ ...prev, [targetBlock.id]: true }));
      window.setTimeout(() => {
        commentRefs.current[targetBlock.id]?.focus();
      }, 15);
    } else if (e.key === "s" || e.key === "S") {
      const targetBlock = visibleOpenBlocks[focusedIndex];
      if (!targetBlock) return;
      e.preventDefault();
      handleToggleStar(targetBlock.id);
    } else if (e.key === "x" || e.key === "X") {
      const targetBlock = visibleOpenBlocks[focusedIndex];
      if (!targetBlock || !isActionableBlock(targetBlock, screen.actionableOverrides)) return;
      e.preventDefault();
      handleToggleSelectItem(targetBlock.id);
    } else if (/^[1-9]$/.test(e.key)) {
      const targetBlock = visibleOpenBlocks[focusedIndex];
      if (!targetBlock || targetBlock.kind !== "choice" || readOnly) return;
      const optIdx = Number(e.key) - 1;
      const opt = (targetBlock.options ?? [])[optIdx];
      if (opt) {
        e.preventDefault();
        handleSelectChoice(targetBlock, opt.value);
      }
    }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyDownHandlerRef.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const choiceBlocks = useMemo(
    () => blocks.filter((b): b is ChoiceBlock => b.kind === "choice"),
    [blocks],
  );

  const decidedCount = useMemo(() => {
    let count = 0;
    for (const b of choiceBlocks) {
      const val = decisions[b.id];
      if (Array.isArray(val) ? val.length > 0 : Boolean(val)) count += 1;
    }
    return count;
  }, [choiceBlocks, decisions]);

  const commentCount = useMemo(
    () => Object.values(comments).filter((v) => v.trim().length > 0).length,
    [comments],
  );

  const starredInScreenCount = useMemo(() => {
    const valid = new Set(blocks.map((b) => b.id));
    return starredItems.filter((id) => valid.has(id)).length;
  }, [blocks, starredItems]);

  const handleCopyFileRef = async (fileRef: string) => {
    if (await copyToClipboard(fileRef)) {
      setCopiedRef(fileRef);
      window.setTimeout(() => setCopiedRef(null), 1400);
    }
  };

  const rawPath = screen.repoPath || screen.provenance?.cwd;
  const shortPath = formatShortPath(rawPath);
  const model = getScreenModel(screen);
  const effort = getScreenEffort(screen);
  const harness = getScreenHarness(screen);

  const hasProvenanceBar =
    screen.status === "pending" ||
    Boolean(shortPath) ||
    Boolean(screen.branch) ||
    Boolean(model) ||
    Boolean(harness);

  const handleCopyPath = async () => {
    if (!rawPath) return;
    if (await copyToClipboard(rawPath)) {
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1400);
    }
  };

  const screenTags = screen.tags ?? [];
  const screenArtifacts = screen.artifacts ?? [];
  const screenPrs = screen.prs ?? [];
  const topLevelPrs = screenPrs.filter((p) => !p.blockId);
  const screenLinearIssues = screen.linearIssues ?? [];
  const topLevelLinear = screenLinearIssues.filter((i) => !i.blockId);
  const statusMeta = STATUS_META[screen.status];

  const queuedBlockedEntries = useMemo(
    () =>
      Object.entries(screen.itemStates ?? {}).filter(
        ([, st]) => st.state === "queued" && st.dispatched === "queued",
      ),
    [screen.itemStates],
  );
  const queuedBlockedIds = useMemo(() => queuedBlockedEntries.map(([id]) => id), [queuedBlockedEntries]);
  const queuedBlockedReason = queuedBlockedEntries.find(([, st]) => st.summary)?.[1]?.summary;

  const formatPrLabel = (pr: PrRef): string => {
    if (pr.title) return pr.number && !pr.title.includes(`#${pr.number}`) ? `PR #${pr.number}: ${pr.title}` : pr.title;
    if (pr.number) return `PR #${pr.number}`;
    return pr.url;
  };

  const formatCompactPrLabel = (pr: PrRef): string => {
    if (pr.number) return `PR #${pr.number}`;
    if (pr.title) return pr.title;
    return "PR";
  };

  const handleRemovePr = (pr: PrRef) => {
    onUpdateScreen(screen.id, { removePrIds: [pr.id] });
    showToast("success", "Removed PR link");
  };

  const handleAddLinearIssue = () => {
    const rawRef = linearRefInput.trim();
    if (!rawRef) return;
    const rawTitle = linearTitleInput.trim();
    const isUrl = /^https?:\/\//i.test(rawRef) || /^linear\.app\//i.test(rawRef);
    const entry: LinearIssueInput = isUrl
      ? {
          url: /^https?:\/\//i.test(rawRef) ? rawRef : `https://${rawRef}`,
          ...(rawTitle ? { title: rawTitle } : {}),
          addedBy: "user",
        }
      : {
          identifier: rawRef.toUpperCase(),
          ...(rawTitle ? { title: rawTitle } : {}),
          addedBy: "user",
        };
    onUpdateScreen(screen.id, { addLinearIssues: [entry] });
    setLinearRefInput("");
    setLinearTitleInput("");
    setLinearPopoverOpen(false);
    showToast("success", "Linked Linear issue");
  };

  const handleRemoveLinearIssue = (issue: LinearIssueRef) => {
    onUpdateScreen(screen.id, { removeLinearIssueIds: [issue.id] });
    showToast("success", "Removed Linear issue link");
  };

  const handleAddArtifact = () => {
    const rawPath = artifactPathInput.trim();
    if (!rawPath) return;
    const rawTitle = artifactTitleInput.trim();
    onUpdateScreen(screen.id, {
      addArtifacts: [
        {
          path: rawPath,
          ...(rawTitle ? { title: rawTitle } : {}),
          addedBy: "user",
        },
      ],
    });
    setArtifactPathInput("");
    setArtifactTitleInput("");
    setArtifactPopoverOpen(false);
    showToast("success", "Linked artifact");
  };

  const handleRemoveArtifact = (art: ArtifactRef) => {
    onUpdateScreen(screen.id, { removeArtifactIds: [art.id] });
    if (previewArtifact?.id === art.id) {
      openPreviewArtifact(null);
    }
    showToast("success", "Removed artifact link");
  };

  const handleOpenArtifactExternal = async (art: ArtifactRef, reveal = false) => {
    const res = await openArtifact(art.path, { reveal });
    if (!res.ok) {
      showToast("error", res.error || "Failed to open artifact");
    } else if (reveal) {
      showToast("success", "Revealed in Finder");
    }
  };
  const showDock =
    canSubmit ||
    selectedItems.size > 0 ||
    actionableOpenBlocks.length > 0;

  const isTicketMaximized = expandedPane === "ticket";
  const isArtifactMaximized = expandedPane === "artifact" && previewArtifact !== null;

  return (
    <div ref={containerRef} className="relative flex h-full min-w-0 flex-1 overflow-hidden bg-background">
      <div
        className={cn(
          "relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background",
          isArtifactMaximized && "hidden",
        )}
      >
      {/* Inline Metadata & Provenance Header */}
      <header className="shrink-0 border-b border-border bg-background/95 px-6 py-3 backdrop-blur">
        <div className="space-y-2">
          {/* Row 1: Editable Title + Actions */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              {editingTitle ? (
                <Input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={commitTitle}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitTitle();
                    } else if (e.key === "Escape") {
                      setTitleDraft(getScreenTitle(screen));
                      setEditingTitle(false);
                    }
                  }}
                  className="h-8 text-base font-semibold tracking-tight"
                />
              ) : (
                <div className="flex max-w-full items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => {
                          const url = `${window.location.origin}/w/${encodeURIComponent(screen.workspace)}/${encodeURIComponent(screen.id)}`;
                          void copyToClipboard(url).then((ok) => {
                            if (ok) {
                              setCopiedScreenLink(true);
                              showToast("success", "Copied link to screen");
                              window.setTimeout(() => setCopiedScreenLink(false), 1600);
                            }
                          });
                        }}
                        aria-label="Copy link to screen"
                        className="-ml-1.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                      >
                        {copiedScreenLink ? (
                          <Check className="size-3.5 text-emerald-500" />
                        ) : (
                          <Link2 className="size-3.5" />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>Copy link to this item</TooltipContent>
                  </Tooltip>
                  <button
                    type="button"
                    onClick={() => setEditingTitle(true)}
                    className="group inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-accent/60 cursor-text"
                    title="Click to rename screen"
                  >
                    <h1 className="truncate text-base font-semibold tracking-tight text-foreground">
                      {getScreenTitle(screen)}
                    </h1>
                    <Pencil className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                  </button>
                </div>
              )}
              {screen.spec.subtitle && (
                <p className="mt-0.5 text-xs text-muted-foreground">{screen.spec.subtitle}</p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {hasCmuxTarget && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={jumpingCmux}
                      onClick={() => void handleFocusCmux()}
                      className="h-8 gap-1.5 border-primary/30 bg-primary/8 px-2.5 text-xs font-medium text-primary hover:bg-primary/15"
                    >
                      <Terminal className="size-3.5 shrink-0" />
                      <span>{jumpingCmux ? "Focusing…" : terminalLabel}</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    Focus {terminalLabel} pane
                    {terminalWorkspaceName ? ` (${terminalWorkspaceName})` : ""}
                  </TooltipContent>
                </Tooltip>
              )}

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant={screen.status === "review" ? "default" : "outline"}
                    size="sm"
                    className="h-8 gap-1.5 px-2.5 text-xs"
                  >
                    <span>Actions</span>
                    <ChevronDown className="size-3.5 opacity-70" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuLabel className="text-[10.5px] text-muted-foreground">
                    Status &amp; Triage
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    onClick={() => {
                      if (screen.status === "done") {
                        onUpdateScreen(screen.id, {
                          status: screen.mode === "show" ? "shown" : "answered",
                        });
                        return;
                      }
                      const nextItemStates: Record<string, { state: "done"; updatedAt: number; summary?: string }> = {};
                      const now = Date.now();
                      for (const [id, st] of Object.entries(screen.itemStates ?? {})) {
                        if (st.state === "review" || st.state === "running" || st.state === "queued") {
                          nextItemStates[id] = { ...st, state: "done", updatedAt: now };
                        }
                      }
                      onUpdateScreen(screen.id, {
                        status: "done",
                        ...(Object.keys(nextItemStates).length > 0 ? { itemStates: nextItemStates } : {}),
                      });
                    }}
                  >
                    <Check className="size-3.5 text-emerald-500" />
                    <span>
                      {screen.status === "done"
                        ? "Reopen from Done"
                        : screen.status === "review"
                          ? "Approve & Done"
                          : "Mark Done"}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      onUpdateScreen(screen.id, {
                        status:
                          screen.status === "waiting"
                            ? screen.mode === "show"
                              ? "shown"
                              : "answered"
                            : "waiting",
                      })
                    }
                  >
                    <Hourglass className="size-3.5 text-orange-500" />
                    <span>{screen.status === "waiting" ? "Move out of Waiting" : "Mark Waiting"}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      onUpdateScreen(screen.id, {
                        status:
                          screen.status === "filed"
                            ? screen.mode === "show"
                              ? "shown"
                              : "answered"
                            : "filed",
                      })
                    }
                  >
                    <FolderCheck className="size-3.5 text-teal-500" />
                    <span>{screen.status === "filed" ? "Reopen from Filed" : "File (Done for now)"}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      onUpdateScreen(screen.id, {
                        status:
                          screen.status === "deferred"
                            ? screen.mode === "show"
                              ? "shown"
                              : "answered"
                            : "deferred",
                      })
                    }
                  >
                    <CornerUpRight className="size-3.5 text-indigo-500" />
                    <span>{screen.status === "deferred" ? "Reopen from Backlog" : "Defer to Backlog"}</span>
                  </DropdownMenuItem>

                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-[10.5px] text-muted-foreground">
                    Artifacts &amp; Views
                  </DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => setArtifactPopoverOpen(true)}>
                    <FilePlus2 className="size-3.5 text-muted-foreground" />
                    <span>Link file or URL…</span>
                  </DropdownMenuItem>
                  {features?.linear !== false && (
                    <DropdownMenuItem onClick={() => setLinearPopoverOpen(true)}>
                      <Ticket className="size-3.5 text-muted-foreground" />
                      <span>Link Linear issue…</span>
                    </DropdownMenuItem>
                  )}
                  {(screen.status === "review" ||
                    screen.status === "done" ||
                    Object.values(screen.itemStates ?? {}).some(
                      (st) => st.state === "review" || st.state === "done",
                    )) && (
                    <>
                      <DropdownMenuItem
                        disabled={Boolean(requestingArtifact)}
                        onClick={() => void handleRequestArtifact("diff")}
                      >
                        <FileDiff className="size-3.5 text-muted-foreground" />
                        <span>{requestingArtifact === "diff" ? "Requesting Diff…" : "Request Diff"}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={Boolean(requestingArtifact)}
                        onClick={() => void handleRequestArtifact("diagram")}
                      >
                        <Workflow className="size-3.5 text-muted-foreground" />
                        <span>{requestingArtifact === "diagram" ? "Requesting Diagram…" : "Arch Diagram"}</span>
                      </DropdownMenuItem>
                    </>
                  )}

                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => onArchiveToggle(screen)}>
                    {screen.archivedAt ? (
                      <>
                        <ArchiveRestore className="size-3.5 text-muted-foreground" />
                        <span>Unarchive</span>
                      </>
                    ) : (
                      <>
                        <Archive className="size-3.5 text-muted-foreground" />
                        <span>Archive</span>
                      </>
                    )}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {onExpandedPaneChange && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() =>
                        onExpandedPaneChange(isTicketMaximized ? null : "ticket")
                      }
                      aria-label={
                        isTicketMaximized
                          ? "Restore split layout"
                          : "Expand ticket full width"
                      }
                      className="h-8 w-8 text-muted-foreground hover:text-foreground"
                    >
                      {isTicketMaximized ? (
                        <Minimize2 className="size-3.5" />
                      ) : (
                        <Maximize2 className="size-3.5" />
                      )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {isTicketMaximized
                      ? "Restore split layout"
                      : "Expand ticket full width"}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>

          {/* Row 2: Workspace Picker, Status Select, Tags Popover, Timestamp */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Workspace Picker */}
            <WorkspacePicker
              workspaces={workspaces}
              currentWorkspace={screen.workspace}
              onSelect={(slug) => {
                if (slug !== screen.workspace) {
                  onUpdateScreen(screen.id, { workspace: slug });
                  onNavigate(`/w/${encodeURIComponent(slug)}/${encodeURIComponent(screen.id)}`);
                }
              }}
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="h-7 gap-1.5 font-mono text-[11px]"
                >
                  <FolderKanban className="size-3 text-muted-foreground" />
                  #{screen.workspace}
                </Button>
              }
            />

            {/* Status Select */}
            <Select
              value={screen.status}
              onValueChange={(val) =>
                onUpdateScreen(screen.id, { status: val as ScreenStatus })
              }
            >
              <SelectTrigger className="h-7 w-auto min-w-[108px] text-[11px] whitespace-nowrap" aria-label="Screen status">
                <div className="flex items-center gap-1.5 whitespace-nowrap">
                  <span className={cn("size-2 shrink-0 rounded-full", statusMeta.dotClass)} />
                  <SelectValue />
                </div>
              </SelectTrigger>
              <SelectContent>
                {ALL_STATUSES.map((st) => (
                  <SelectItem key={st} value={st}>
                    <span className="flex items-center gap-1.5">
                      <span className={cn("size-2 rounded-full", STATUS_META[st].dotClass)} />
                      {STATUS_META[st].label}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Screen Priority Select (Optional) */}
            <Select
              value={screen.priority ?? "none"}
              onValueChange={(val) =>
                onUpdateScreen(screen.id, {
                  priority: val === "none" ? null : (val as ItemPriority),
                })
              }
            >
              <SelectTrigger
                className={cn(
                  "h-7 w-auto whitespace-nowrap text-[11px]",
                  screen.priority === "p0" && "border-rose-500/40 bg-rose-500/12 text-rose-700 dark:text-rose-300 font-mono font-semibold",
                  screen.priority === "p1" && "border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300 font-mono font-semibold",
                  screen.priority === "p2" && "border-sky-500/40 bg-sky-500/12 text-sky-700 dark:text-sky-300 font-mono font-semibold",
                  screen.priority === "p3" && "border-border bg-muted text-muted-foreground font-mono",
                )}
                aria-label="Screen priority"
              >
                <div className="flex items-center gap-1.5 whitespace-nowrap">
                  <Flag className="size-3 shrink-0 opacity-75" />
                  <SelectValue placeholder="Priority" />
                </div>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No priority</SelectItem>
                <SelectItem value="p0">P0 · Critical</SelectItem>
                <SelectItem value="p1">P1 · High</SelectItem>
                <SelectItem value="p2">P2 · Medium</SelectItem>
                <SelectItem value="p3">P3 · Low</SelectItem>
              </SelectContent>
            </Select>

            {/* Divider between core triage selects and tags */}
            <span className="mx-0.5 h-4 w-px bg-border/70" aria-hidden="true" />

            {/* Inline tag pills + compact Add tag trigger */}
            {screenTags.map((t) => (
              <Badge key={t} variant="default" className="gap-1 pr-1 text-[10px]">
                {t}
                <button
                  type="button"
                  onClick={() => handleRemoveTag(t)}
                  className="rounded p-0.5 hover:bg-primary/20 cursor-pointer"
                  aria-label={`Remove tag ${t}`}
                >
                  <X className="size-2.5" />
                </button>
              </Badge>
            ))}

            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <Tag className="size-3" />
                  {screenTags.length === 0 ? "Add tag" : "+"}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-64 space-y-2.5 p-2.5">
                <div className="flex items-center gap-1.5">
                  <Input
                    placeholder="Type tag & press Enter…"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    className="h-7 text-xs"
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    onClick={handleAddTag}
                    disabled={!tagInput.trim()}
                    aria-label="Add tag"
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </div>

                {screenTags.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {screenTags.map((t) => (
                      <Badge key={t} variant="default" className="gap-1 pr-1">
                        {t}
                        <button
                          type="button"
                          onClick={() => handleRemoveTag(t)}
                          className="rounded p-0.5 hover:bg-primary/20 cursor-pointer"
                          aria-label={`Remove tag ${t}`}
                        >
                          <X className="size-2.5" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">No tags yet.</p>
                )}
              </PopoverContent>
            </Popover>

            {/* Link Artifact Popover (anchored cleanly; also triggerable from Actions menu) */}
            <Popover open={artifactPopoverOpen} onOpenChange={setArtifactPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                  title="Link local file or URL artifact"
                >
                  <FilePlus2 className="size-3" />
                  {screenArtifacts.length === 0 ? "Link file" : "+"}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 space-y-2.5 p-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold text-foreground">Link Local File or URL</div>
                  <p className="text-[10.5px] text-muted-foreground">
                    Attach a Markdown brief, doc, or file path to open and preview from this ticket.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Input
                    autoFocus
                    placeholder="~/path/to/doc.md or https://…"
                    value={artifactPathInput}
                    onChange={(e) => setArtifactPathInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddArtifact();
                      }
                    }}
                    className="h-7 font-mono text-[11px]"
                  />
                  <div className="flex items-center gap-1.5">
                    <Input
                      placeholder="Optional label (defaults to filename)"
                      value={artifactTitleInput}
                      onChange={(e) => setArtifactTitleInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddArtifact();
                        }
                      }}
                      className="h-7 text-xs"
                    />
                    <Button
                      type="button"
                      size="xs"
                      onClick={handleAddArtifact}
                      disabled={!artifactPathInput.trim()}
                      className="h-7 shrink-0 px-2.5"
                    >
                      Add
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            {/* Link Linear Issue Popover */}
            {features?.linear !== false && (
            <Popover open={linearPopoverOpen} onOpenChange={setLinearPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                  title="Link Linear issue by key or URL"
                >
                  <Ticket className="size-3" />
                  {screenLinearIssues.length === 0 ? "Link Linear" : "+"}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 space-y-2.5 p-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold text-foreground">Link Linear Issue</div>
                  <p className="text-[10.5px] text-muted-foreground">
                    Paste a Linear issue URL or key (e.g. ENG-870) to attach it to this ticket.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Input
                    autoFocus
                    placeholder="ENG-870 or https://linear.app/…/issue/ENG-870/…"
                    value={linearRefInput}
                    onChange={(e) => setLinearRefInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddLinearIssue();
                      }
                    }}
                    className="h-7 font-mono text-[11px]"
                  />
                  <div className="flex items-center gap-1.5">
                    <Input
                      placeholder="Optional title"
                      value={linearTitleInput}
                      onChange={(e) => setLinearTitleInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddLinearIssue();
                        }
                      }}
                      className="h-7 text-xs"
                    />
                    <Button
                      type="button"
                      size="xs"
                      onClick={handleAddLinearIssue}
                      disabled={!linearRefInput.trim()}
                      className="h-7 shrink-0 px-2.5"
                    >
                      Add
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>
            )}

            {/* Timestamp */}
            <div className="ml-auto flex items-center gap-2 text-[11px] text-muted-foreground">
              <span className="tabular-nums">
                {formatRelativeTime(screen.updatedAt || screen.createdAt)}
              </span>
            </div>
          </div>

          {/* Row 3: Sleek Single-Line Monospace Provenance Bar */}
          {hasProvenanceBar && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border/60 pt-2 font-mono text-[11px] text-muted-foreground">
              {/* Live Waiter pill (pending screens) */}
              {screen.status === "pending" && (
                isWaiterLive ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-sans text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                    <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
                    Agent waiting
                  </span>
                ) : isWithinWaiterGrace ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/25 bg-sky-500/8 px-2 py-0.5 font-sans text-[10.5px] font-medium text-sky-700/85 dark:text-sky-300/85">
                    <span className="size-1.5 rounded-full bg-sky-500 animate-pulse" />
                    Connecting…
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/25 bg-amber-500/8 px-2 py-0.5 font-sans text-[10.5px] font-medium text-amber-700/85 dark:text-amber-300/85">
                    <span className="size-1.5 rounded-full border border-amber-500/80" />
                    Disconnected (stale)
                  </span>
                )
              )}

              {liveWorkingAgent && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/12 px-2 py-0.5 font-sans text-[10.5px] font-medium text-sky-700 dark:text-sky-300">
                  <span className="size-1.5 rounded-full bg-sky-500 animate-pulse shadow-[0_0_6px_rgba(14,165,233,0.8)]" />
                  {liveWorkingAgent.displayName || liveWorkingAgent.agent} working in{" "}
                  {liveWorkingAgent.provider === "ghostty"
                    ? "Ghostty"
                    : liveWorkingAgent.provider === "rex"
                      ? "Rex"
                      : "cmux"}
                </span>
              )}

              {/* Dir / Repo & Branch */}
              {(shortPath || screen.branch) && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={handleCopyPath}
                      disabled={!rawPath}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-foreground/80 transition-colors",
                        rawPath && "hover:bg-accent hover:text-foreground cursor-pointer",
                      )}
                    >
                      <FolderGit2 className="size-3 shrink-0 text-muted-foreground" />
                      <span className="truncate max-w-[260px]">
                        {shortPath || "repo"}
                        {screen.branch ? ` (${screen.branch})` : ""}
                      </span>
                      {rawPath && (
                        copiedPath ? (
                          <Check className="size-2.5 text-emerald-500 shrink-0" />
                        ) : (
                          <Copy className="size-2.5 opacity-45 shrink-0" />
                        )
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {rawPath ? `${rawPath} (click to copy)` : screen.branch}
                  </TooltipContent>
                </Tooltip>
              )}

              {/* Harness & Model / Effort */}
              {(harness || model) && (
                <span className="inline-flex items-center gap-1.5">
                  {harness && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground/80">
                      {harness}
                    </span>
                  )}
                  {model && (
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <Sparkles className="size-2.5 opacity-60" />
                      <span>
                        {model}
                        {effort ? ` · ${effort}` : ""}
                      </span>
                    </span>
                  )}
                </span>
              )}
            </div>
          )}
          {/* Row 4: Linked Artifacts Strip */}
          {screenArtifacts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
              <span className="text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground mr-0.5">
                Artifacts
              </span>
              {screenArtifacts.map((art) => {
                const isUrl = art.kind === "url" || /^https?:\/\//i.test(art.path);
                const isMd = art.kind === "markdown" || /\.(md|mdx|markdown)$/i.test(art.path);
                const isActive = previewArtifact?.id === art.id;
                const label = getArtifactDisplayName(art);
                return (
                  <div
                    key={art.id}
                    className={cn(
                      "group inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                      isActive
                        ? "border-primary/60 bg-primary/12 text-foreground"
                        : "border-border/80 bg-muted/40 text-foreground/90 hover:border-border hover:bg-muted/80",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        isUrl
                          ? void handleOpenArtifactExternal(art, false)
                          : openPreviewArtifact(isActive ? null : art)
                      }
                      title={`${art.path} (click to ${isUrl ? "open" : "preview"})`}
                      className="inline-flex min-w-0 items-center gap-1.5 text-left cursor-pointer"
                    >
                      {isUrl ? (
                        <Globe className="size-3 shrink-0 text-sky-500" />
                      ) : isMd ? (
                        <FileText className="size-3 shrink-0 text-emerald-500" />
                      ) : (
                        <FileCode2 className="size-3 shrink-0 text-muted-foreground" />
                      )}
                      <span className="max-w-[240px] truncate font-medium">{label}</span>
                      {art.blockId && (
                        <span className="rounded bg-background/80 px-1 py-0 font-mono text-[9.5px] text-muted-foreground">
                          {art.blockId}
                        </span>
                      )}
                    </button>

                    <div className="ml-0.5 flex items-center gap-0.5 border-l border-border/60 pl-1">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => void handleOpenArtifactExternal(art, false)}
                            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                            aria-label={`Open ${label}`}
                          >
                            <ExternalLink className="size-2.5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Open in default app</TooltipContent>
                      </Tooltip>

                      {!isUrl && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={() => void handleOpenArtifactExternal(art, true)}
                              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                              aria-label={`Reveal ${label} in Finder`}
                            >
                              <FolderOpen className="size-2.5" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent>Reveal in Finder</TooltipContent>
                        </Tooltip>
                      )}

                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => void handleCopyFileRef(art.path)}
                            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                            aria-label={`Copy path for ${label}`}
                          >
                            {copiedRef === art.path ? (
                              <Check className="size-2.5 text-emerald-500" />
                            ) : (
                              <Copy className="size-2.5" />
                            )}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Copy path</TooltipContent>
                      </Tooltip>

                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => handleRemoveArtifact(art)}
                            className="rounded p-0.5 text-muted-foreground/70 hover:bg-destructive/15 hover:text-destructive cursor-pointer"
                            aria-label={`Unlink ${label}`}
                          >
                            <X className="size-2.5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Remove link</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {topLevelLinear.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground mr-0.5">
                Linear
              </span>
              {topLevelLinear.map((issue) => {
                const label = formatLinearIssueLabel(issue);
                const issueUrl = resolveLinearIssueUrl(issue, linearWorkspace);
                const tone = getLinearStateTone(issue.stateType, issue.state);
                const copyValue = issueUrl || label;
                const tooltipText = [
                  label,
                  issue.title,
                  issue.state ? `[${issue.state}]` : undefined,
                  issueUrl,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <div
                    key={issue.id}
                    className={cn(
                      "group inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                      tone.badge,
                    )}
                  >
                    {issueUrl ? (
                      <a
                        href={issueUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={tooltipText}
                        className="inline-flex min-w-0 items-center gap-1.5 hover:underline"
                      >
                        <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
                        <span className="shrink-0 font-mono font-semibold">{label}</span>
                        {issue.title && (
                          <span className="max-w-[200px] truncate font-medium opacity-90">
                            {issue.title}
                          </span>
                        )}
                        {issue.state && (
                          <span className="shrink-0 rounded bg-background/50 px-1 py-0 text-[9.5px] font-medium opacity-80">
                            {issue.state}
                          </span>
                        )}
                      </a>
                    ) : (
                      <span
                        title={tooltipText}
                        className="inline-flex min-w-0 items-center gap-1.5"
                      >
                        <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
                        <span className="shrink-0 font-mono font-semibold">{label}</span>
                        {issue.title && (
                          <span className="max-w-[200px] truncate font-medium opacity-90">
                            {issue.title}
                          </span>
                        )}
                        {issue.state && (
                          <span className="shrink-0 rounded bg-background/50 px-1 py-0 text-[9.5px] font-medium opacity-80">
                            {issue.state}
                          </span>
                        )}
                      </span>
                    )}
                    <div className="ml-0.5 flex items-center gap-0.5 border-l border-current/20 pl-1">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => void handleCopyFileRef(copyValue)}
                            className="rounded p-0.5 opacity-75 hover:opacity-100 cursor-pointer"
                            aria-label={`Copy ${issue.url ? "URL" : "key"} for ${label}`}
                          >
                            {copiedRef === copyValue ? (
                              <Check className="size-2.5" />
                            ) : (
                              <Copy className="size-2.5" />
                            )}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>
                          {issue.url ? "Copy Linear URL" : "Copy issue key"}
                        </TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => handleRemoveLinearIssue(issue)}
                            className="rounded p-0.5 opacity-70 hover:text-destructive hover:opacity-100 cursor-pointer"
                            aria-label={`Unlink ${label}`}
                          >
                            <X className="size-2.5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Remove Linear link</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {topLevelPrs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground mr-0.5">
                PRs
              </span>
              {topLevelPrs.map((pr) => {
                const label = formatPrLabel(pr);
                const toneClass =
                  pr.status === "merged"
                    ? "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300 hover:bg-violet-500/15"
                    : pr.status === "closed"
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/15"
                      : pr.status === "draft"
                        ? "border-border bg-muted/60 text-muted-foreground hover:bg-muted"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15";
                return (
                  <div
                    key={pr.id}
                    className={cn(
                      "group inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                      toneClass,
                    )}
                  >
                    <a
                      href={pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${pr.url} (open PR)`}
                      className="inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline"
                    >
                      <GitPullRequest className="size-3 shrink-0" />
                      <span className="max-w-[260px] truncate">{label}</span>
                    </a>
                    <div className="ml-0.5 flex items-center gap-0.5 border-l border-current/20 pl-1">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => void handleCopyFileRef(pr.url)}
                            className="rounded p-0.5 opacity-75 hover:opacity-100 cursor-pointer"
                            aria-label={`Copy URL for ${label}`}
                          >
                            {copiedRef === pr.url ? (
                              <Check className="size-2.5" />
                            ) : (
                              <Copy className="size-2.5" />
                            )}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Copy PR URL</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => handleRemovePr(pr)}
                            className="rounded p-0.5 opacity-70 hover:text-destructive hover:opacity-100 cursor-pointer"
                            aria-label={`Unlink ${label}`}
                          >
                            <X className="size-2.5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Remove PR link</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </header>

      {/* Scrollable Canvas — full-bleed rows with internal padding only */}
      <div className="flex-1 overflow-y-auto">
        <div className="pb-20">
          {/* Action feedback toast */}
          {actionToast && (
            <div
              role="status"
              className={cn(
                "flex items-center justify-between gap-2 border-b px-6 py-2 text-xs",
                actionToast.kind === "success"
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
              )}
            >
              <span className="flex items-center gap-1.5">
                {actionToast.kind === "success" ? (
                  <CircleCheck className="size-3.5 shrink-0" />
                ) : (
                  <X className="size-3.5 shrink-0" />
                )}
                {actionToast.message}
              </span>
              <button
                type="button"
                onClick={() => setActionToast(null)}
                className="rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
                aria-label="Dismiss notification"
              >
                <X className="size-3" />
              </button>
            </div>
          )}

          {/* Persistent Queued Dispatch Recovery Banner (safe draft protection + 1-click Retry / Force Paste) */}
          {queuedBlockedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/[0.08] px-6 py-2 text-xs text-amber-800 dark:text-amber-200">
              <span className="flex items-center gap-2 min-w-0">
                <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                <span>
                  <strong>
                    {queuedBlockedIds.length} item{queuedBlockedIds.length === 1 ? "" : "s"} queued
                  </strong>{" "}
                  — {queuedBlockedReason || `No active waiter or ${terminalLabel} surface accepted the paste`} (prompt copied to clipboard).
                </span>
              </span>
              {canDispatchCmux && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={submitting || Boolean(executingItemId)}
                    onClick={() => void handleExecuteItems(queuedBlockedIds)}
                    className="h-6 border-amber-500/40 bg-background/60 px-2 text-[11px] hover:bg-amber-500/15"
                  >
                    Retry Dispatch
                  </Button>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={submitting || Boolean(executingItemId)}
                        onClick={() => void handleExecuteItems(queuedBlockedIds, undefined, undefined, true)}
                        className="h-6 border-amber-500/40 bg-background/60 px-2 text-[11px] hover:bg-amber-500/15"
                      >
                        Force Paste
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      Sends `cmux paste --force --submit`, overwriting any unsent text currently in the target prompt
                    </TooltipContent>
                  </Tooltip>
                </div>
              )}
            </div>
          )}

          {/* Anti-hijack toast */}
          {pendingSwitchScreen && pendingSwitchScreen.id !== screen.id && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/35 bg-amber-500/10 px-6 py-2 text-xs text-amber-800 dark:text-amber-200"
            >
              <span className="flex items-center gap-2">
                <Zap className="size-3.5 shrink-0 text-amber-500" />
                <span>
                  New screen ready:{" "}
                  <strong className="font-semibold">
                    {getScreenTitle(pendingSwitchScreen)}
                  </strong>{" "}
                  <span className="font-mono opacity-80">#{pendingSwitchScreen.workspace}</span>
                </span>
              </span>
              <div className="flex items-center gap-1.5">
                <Button size="xs" asChild>
                  <a
                    href={`/w/${encodeURIComponent(pendingSwitchScreen.workspace)}/${encodeURIComponent(pendingSwitchScreen.id)}`}
                    onClick={(e) => {
                      if (isModifiedClick(e)) return;
                      e.preventDefault();
                      onDismissSwitchToast();
                      onNavigate(
                        `/w/${encodeURIComponent(pendingSwitchScreen.workspace)}/${encodeURIComponent(pendingSwitchScreen.id)}`,
                      );
                    }}
                  >
                    Switch
                  </a>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={onDismissSwitchToast}
                >
                  Stay
                </Button>
              </div>
            </div>
          )}

          {/* Spec banner */}
          {screen.spec.banner && (
            <div className="border-b border-border/70 border-l-2 border-l-primary bg-primary/6 px-6 py-2.5 text-xs leading-relaxed text-foreground">
              {screen.spec.banner}
            </div>
          )}

          {/* Ready for Review banner (explicit sign-off instead of burying Approve inside Actions) */}
          {features?.reviewStage !== false &&
            (screen.status === "review" ||
              Object.values(screen.itemStates ?? {}).some((st) => st.state === "review")) &&
            screen.status !== "done" && (() => {
              const hasUnansweredReviewChoices =
                screen.status === "review" &&
                choiceBlocks.length > 0 &&
                decidedCount < choiceBlocks.length &&
                Object.keys(screen.itemStates ?? {}).length === 0;
              return (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-500/35 bg-purple-500/10 px-6 py-2.5 text-xs text-purple-900 dark:text-purple-200">
                  <span className="flex items-center gap-2 font-medium">
                    <Eye className="size-3.5 shrink-0 text-purple-600 dark:text-purple-400" />
                    <span>
                      {hasUnansweredReviewChoices
                        ? "Ready for review — choices below are still editable, or reopen this ticket to continue working."
                        : "Ready for review — sign off to complete, or leave a comment to request changes."}
                    </span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="h-7 gap-1 border-purple-500/35 bg-background/60 px-2.5 text-xs text-purple-900 hover:bg-purple-500/15 dark:text-purple-200"
                      onClick={() => onUpdateScreen(screen.id, { status: "shown" })}
                    >
                      <RotateCcw className="size-3" />
                      <span>Reopen</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      className="h-7 gap-1 bg-emerald-600 px-2.5 text-xs text-white hover:bg-emerald-700"
                      onClick={() => {
                        const nextItemStates: Record<
                          string,
                          { state: "done"; updatedAt: number; summary?: string }
                        > = {};
                        const now = Date.now();
                        for (const [id, st] of Object.entries(screen.itemStates ?? {})) {
                          if (st.state === "review" || st.state === "running" || st.state === "queued") {
                            nextItemStates[id] = { ...st, state: "done", updatedAt: now };
                          }
                        }
                        onUpdateScreen(screen.id, {
                          status: "done",
                          ...(Object.keys(nextItemStates).length > 0 ? { itemStates: nextItemStates } : {}),
                        });
                      }}
                    >
                      <Check className="size-3.5" />
                      <span>Approve &amp; Complete</span>
                    </Button>
                  </div>
                </div>
              );
            })()}

          {/* Answered status bar */}
          {screen.status === "answered" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-500/8 px-6 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              <span className="flex items-center gap-1.5">
                <CircleCheck className="size-3.5 shrink-0" />
                Submitted {screen.answeredAt ? formatRelativeTime(screen.answeredAt) : ""}
                {screen.response?.note ? ` · Note: "${screen.response.note}"` : ""}
              </span>
              <span className="text-[11px] opacity-80">
                Select any row to re-execute with notes
              </span>
            </div>
          )}

          {/* Inbox Rows Toolbar */}
          {blocks.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-6 py-2 text-[11px] text-muted-foreground">
              <div className="flex items-center gap-2.5">
                {actionableOpenBlocks.length > 0 ? (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none hover:text-foreground">
                    <Checkbox
                      checked={allBlocksSelected}
                      onCheckedChange={handleToggleSelectAll}
                      aria-label="Select all actionable items"
                    />
                    <span>
                      {selectedItems.size > 0
                        ? `${selectedItems.size} of ${actionableOpenBlocks.length} selected`
                        : `${openBlocks.length} item${openBlocks.length === 1 ? "" : "s"}${resolvedBlocks.length > 0 ? ` · ${resolvedBlocks.length} completed` : ""}`}
                    </span>
                  </label>
                ) : (
                  <span>
                    {openBlocks.length} item{openBlocks.length === 1 ? "" : "s"}
                    {resolvedBlocks.length > 0 ? ` · ${resolvedBlocks.length} completed` : ""}
                  </span>
                )}

                {starredInScreenCount > 0 && (
                  <button
                    type="button"
                    onClick={handleSelectStarred}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400 cursor-pointer"
                  >
                    <Star className="size-3 fill-amber-400 text-amber-400" />
                    Select starred ({starredInScreenCount})
                  </button>
                )}

                {selectedItems.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedItems(new Set())}
                    className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                  >
                    Clear
                  </button>
                )}

                {actionableOpenBlocks.length > 0 && infoOpenBlocks.length > 0 && (
                  <div className="inline-flex items-center rounded-md border border-border/70 bg-background/60 p-0.5 text-[10.5px]">
                    {(
                      [
                        { key: "all", label: `All (${openBlocks.length})` },
                        { key: "tasks", label: `Tasks (${actionableOpenBlocks.length})` },
                        { key: "info", label: `Info (${infoOpenBlocks.length})` },
                      ] as const
                    ).map((pill) => (
                      <button
                        key={pill.key}
                        type="button"
                        onClick={() => setSectionFilter(pill.key)}
                        className={cn(
                          "rounded px-1.5 py-0.5 font-medium transition-colors cursor-pointer",
                          sectionFilter === pill.key
                            ? "bg-primary/12 text-primary"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {pill.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="hidden sm:flex items-center gap-2 text-[10.5px] text-muted-foreground/80">
                <span>
                  <kbd className="rounded border border-border bg-muted px-1 py-0 font-mono text-[9.5px]">J</kbd>
                  <kbd className="ml-0.5 rounded border border-border bg-muted px-1 py-0 font-mono text-[9.5px]">K</kbd>{" "}
                  nav
                </span>
                <span>
                  <kbd className="rounded border border-border bg-muted px-1 py-0 font-mono text-[9.5px]">S</kbd> star
                </span>
                <span>
                  <kbd className="rounded border border-border bg-muted px-1 py-0 font-mono text-[9.5px]">X</kbd> select
                </span>
                <span>
                  <kbd className="rounded border border-border bg-muted px-1 py-0 font-mono text-[9.5px]">C</kbd> comment
                </span>
              </div>
            </div>
          )}

          {/* Hairline-Divided Inbox Rows */}
          {blocks.length === 0 ? (
            <div className="border-b border-border/70 px-6 py-10 text-center">
              <h3 className="text-sm font-medium text-foreground">No blocks in this screen</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                This palette spec did not include any content blocks.
              </p>
            </div>
          ) : (
            <>
              {openBlocks.length === 0 ? (
                <div className="border-b border-border/70 px-6 py-8 text-center">
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    <CircleCheck className="size-4" />
                    All items completed or deferred
                  </div>
                </div>
              ) : (
                (() => {
                  const renderBlockRow = (block: PaletteBlock, idx: number) => {
                const isActionable = isActionableBlock(block, screen.actionableOverrides);
                const isFocused = idx === focusedIndex;
                const isSelected = isActionable && selectedItems.has(block.id);
                const isStarred = starredSet.has(block.id);
                const isExecutingThis = executingItemId === block.id;
                const isDeferringThis = deferringItemId === block.id;
                const itemExec = screen.itemStates?.[block.id];
                const itemPriority =
                  screen.itemPriorities?.[block.id] ??
                  (block.kind === "task" ? block.priority : undefined);
                const isDeferred = itemExec?.state === "deferred";
                const blockComment = comments[block.id] ?? "";
                const blockAttachments = attachmentsByKey[block.id] ?? [];
                const commentOpen =
                  Boolean(openComments[block.id]) ||
                  blockAttachments.length > 0 ||
                  (readOnly && Boolean(blockComment.trim()));
                const hasAnyBlockComment = Boolean(blockComment.trim()) || blockAttachments.length > 0;

                return (
                  <section
                    key={block.id || idx}
                    ref={(el) => {
                      blockRefs.current[idx] = el;
                    }}
                    onClick={() => setFocusedIndex(idx)}
                    className={cn(
                      "group relative flex items-start gap-2.5 border-l-2 px-6 py-3.5 transition-colors",
                      isDeferred && "opacity-60",
                      isFocused
                        ? "border-l-primary bg-accent/25"
                        : isSelected
                          ? "border-l-transparent bg-primary/[0.04] hover:bg-primary/[0.07]"
                          : "border-l-transparent hover:bg-accent/15",
                    )}
                  >
                    {/* Left Gutter: Select Checkbox (actionable only) + Star */}
                    <div
                      className="flex shrink-0 items-center gap-1.5 pt-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isActionable && (
                        <Checkbox
                          checked={isSelected}
                          onCheckedChange={(v) => handleToggleSelectItem(block.id, v === true)}
                          aria-label={`Select ${block.title || block.id}`}
                          className={cn(
                            "transition-opacity",
                            !isSelected && "opacity-45 group-hover:opacity-100",
                          )}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleStar(block.id)}
                        aria-label={isStarred ? `Unstar ${block.title || block.id}` : `Star ${block.title || block.id}`}
                        title={isStarred ? "Unstar item (S)" : "Star item (S)"}
                        className={cn(
                          "rounded p-0.5 transition-colors cursor-pointer",
                          isStarred
                            ? "text-amber-400 hover:text-amber-500"
                            : "text-muted-foreground/35 opacity-60 hover:text-amber-400 group-hover:opacity-100",
                        )}
                      >
                        <Star
                          className={cn("size-3.5", isStarred && "fill-amber-400")}
                        />
                      </button>
                    </div>

                    {/* Main Row Body */}
                    <div className="min-w-0 flex-1">
                      {/* Line 1: Full-width Title + Compact Badges + Primary Actions */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                          {block.tone && !block.badge && (
                            <span
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                block.tone === "green" && "bg-emerald-500",
                                block.tone === "amber" && "bg-amber-500",
                                block.tone === "red" && "bg-rose-500",
                                block.tone === "info" && "bg-sky-500",
                              )}
                            />
                          )}
                          <h2 className="text-[14px] font-semibold leading-snug tracking-tight text-foreground">
                            {block.title || block.id}
                          </h2>
                          {block.badge && (
                            <Badge
                              className={cn(
                                "shrink-0 whitespace-nowrap rounded-md px-1.5 py-0 text-[10px] font-medium",
                                TONE_BADGE_CLASS[block.tone ?? "info"],
                              )}
                            >
                              {block.badge}
                            </Badge>
                          )}
                          {(() => {
                            const ownLinear = screenLinearIssues.filter((i) => i.blockId === block.id);
                            if (ownLinear.length === 0) return null;
                            return ownLinear.map((issue) => {
                              const label = formatLinearIssueLabel(issue);
                              const issueUrl = resolveLinearIssueUrl(issue, linearWorkspace);
                              const tone = getLinearStateTone(issue.stateType, issue.state);
                              const tooltip = [
                                issue.parentIdentifier
                                  ? `Sub-issue of ${issue.parentIdentifier}`
                                  : undefined,
                                label,
                                issue.title,
                                issue.state ? `[${issue.state}]` : undefined,
                                issueUrl,
                              ]
                                .filter(Boolean)
                                .join(" · ");
                              const pillClass = cn(
                                "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none transition-colors",
                                tone.badge,
                              );
                              const content = (
                                <>
                                  <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
                                  {issue.parentIdentifier && (
                                    <span className="opacity-65" aria-hidden="true">
                                      ↳
                                    </span>
                                  )}
                                  <span>{label}</span>
                                  {issue.state && (
                                    <span className="font-sans text-[9.5px] opacity-75">
                                      · {issue.state}
                                    </span>
                                  )}
                                </>
                              );
                              return issueUrl ? (
                                <a
                                  key={issue.id}
                                  href={issueUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title={tooltip}
                                  className={cn(pillClass, "hover:underline")}
                                >
                                  {content}
                                </a>
                              ) : (
                                <span
                                  key={issue.id}
                                  onClick={(e) => e.stopPropagation()}
                                  title={tooltip}
                                  className={pillClass}
                                >
                                  {content}
                                </span>
                              );
                            });
                          })()}
                          {(() => {
                            const ownPrs = screenPrs.filter((p) => p.blockId === block.id);
                            const effectivePrs = ownPrs.length > 0 ? ownPrs : isActionable ? topLevelPrs : [];
                            if (effectivePrs.length === 0) return null;
                            return effectivePrs.map((pr) => (
                              <a
                                key={pr.id}
                                href={pr.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                title={pr.title ? `${pr.title} — ${pr.url}` : pr.url}
                                className={cn(
                                  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none transition-colors",
                                  pr.status === "merged"
                                    ? "border-violet-500/40 bg-violet-500/10 text-violet-700 hover:bg-violet-500/20 dark:text-violet-300"
                                    : pr.status === "closed"
                                      ? "border-rose-500/40 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                                      : pr.status === "draft"
                                        ? "border-border bg-muted/60 text-muted-foreground hover:bg-muted"
                                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300",
                                )}
                              >
                                <GitPullRequest className="size-2.5 shrink-0" />
                                {formatCompactPrLabel(pr)}
                              </a>
                            ));
                          })()}
                          {itemExec && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const nextState =
                                  itemExec.state === "running" || itemExec.state === "queued"
                                    ? { ...itemExec, state: "review" as const, updatedAt: Date.now() }
                                    : itemExec.state === "review"
                                      ? { ...itemExec, state: "done" as const, updatedAt: Date.now() }
                                      : null;
                                onUpdateScreen(screen.id, {
                                  itemStates: { [block.id]: nextState },
                                });
                              }}
                              title={
                                itemExec.state === "running" || itemExec.state === "queued"
                                  ? "Click to move to To Review"
                                  : itemExec.state === "review"
                                    ? "Click to approve & mark Done"
                                    : "Click to clear execution badge"
                              }
                              className={cn(
                                "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none transition-colors cursor-pointer",
                                itemExec.state === "running" &&
                                  "border-indigo-500/40 bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
                                itemExec.state === "queued" &&
                                  "border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300",
                                itemExec.state === "review" &&
                                  "border-purple-500/40 bg-purple-500/12 text-purple-700 dark:text-purple-300",
                                itemExec.state === "done" &&
                                  "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
                                itemExec.state === "deferred" &&
                                  "border-zinc-500/40 bg-zinc-500/12 text-zinc-600 dark:text-zinc-300",
                                itemExec.state === "failed" &&
                                  "border-rose-500/40 bg-rose-500/12 text-rose-700 dark:text-rose-300",
                              )}
                            >
                              {itemExec.state === "running" && (
                                <>
                                  <span className="size-1.5 rounded-full bg-indigo-500 animate-pulse" />
                                  <span>Executing · {formatRelativeTime(itemExec.updatedAt)}</span>
                                </>
                              )}
                              {itemExec.state === "queued" && (
                                <>
                                  <span
                                    className={cn(
                                      "size-1.5 rounded-full bg-amber-500",
                                      itemExec.dispatched === "waiter" && "animate-pulse",
                                    )}
                                  />
                                  <span>{itemExec.dispatched === "waiter" ? "Waking…" : "Queued"}</span>
                                </>
                              )}
                              {itemExec.state === "review" && (
                                <>
                                  <Eye className="size-2.5" />
                                  <span>To Review · {formatRelativeTime(itemExec.updatedAt)}</span>
                                </>
                              )}
                              {itemExec.state === "done" && (
                                <>
                                  <Check className="size-2.5" />
                                  <span>Done</span>
                                </>
                              )}
                              {itemExec.state === "deferred" && (
                                <>
                                  <CornerUpRight className="size-2.5" />
                                  <span>Deferred</span>
                                </>
                              )}
                              {itemExec.state === "failed" && <span>Failed</span>}
                            </button>
                          )}
                        </div>

                        {/* Primary Top-Right Controls: Expand/Hide + Execute */}
                        <div
                          className="flex shrink-0 items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {(block.kind === "card" || block.kind === "task") && block.details && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                              onClick={() => {
                                setExpandedCards((prev) => ({
                                  ...prev,
                                  [block.id]: !(prev[block.id] ?? true),
                                }));
                              }}
                            >
                              {(expandedCards[block.id] ?? true) ? (
                                <>
                                  <ChevronUp className="size-3" />
                                  Hide
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="size-3" />
                                  Details
                                </>
                              )}
                            </Button>
                          )}

                          {isActionable && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={submitting || Boolean(executingItemId)}
                                  onClick={() => void handleExecuteItems([block.id], block.id)}
                                  className={cn(
                                    "h-6 gap-1 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary",
                                    !isFocused && "opacity-80 group-hover:opacity-100",
                                  )}
                                >
                                  <Play className="size-2.5 fill-current" />
                                  <span>
                                    {isExecutingThis
                                      ? "Running…"
                                      : itemExec?.state === "queued" && isWaiterLive
                                        ? "Run now"
                                        : "Execute"}
                                  </span>
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>
                                {isWaiterLive
                                  ? "Execute this item now on waiting agent"
                                  : canDispatchCmux
                                    ? `Dispatch this item to ${terminalLabel}`
                                    : "Queue & copy prompt for this item"}
                              </TooltipContent>
                            </Tooltip>
                          )}
                        </div>
                      </div>

                      {/* Optional execution summary line (clean, never squished into a pill) */}
                      {itemExec?.summary && (
                        <div
                          className={cn(
                            "mt-1 text-[11px] font-medium",
                            itemExec.state === "review" && "text-purple-600 dark:text-purple-400",
                            itemExec.state === "done" && "text-emerald-600 dark:text-emerald-400",
                            itemExec.state === "failed" && "text-rose-600 dark:text-rose-400",
                            itemExec.state === "deferred" && "text-muted-foreground font-mono text-[10.5px]",
                            itemExec.state !== "review" &&
                              itemExec.state !== "done" &&
                              itemExec.state !== "failed" &&
                              itemExec.state !== "deferred" &&
                              "text-muted-foreground",
                          )}
                        >
                          {itemExec.summary}
                        </div>
                      )}

                      {/* Line 2: Compact Secondary Action Strip */}
                      <div
                        className="mt-1.5 flex flex-wrap items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isActionable && (
                          <Button
                            type="button"
                            variant={itemExec?.state === "done" ? "secondary" : "ghost"}
                            size="xs"
                            className={cn(
                              "h-6 px-1.5 text-[11px]",
                              itemExec?.state === "done"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-muted-foreground hover:text-emerald-600 dark:hover:text-emerald-400",
                            )}
                            onClick={() => {
                              onUpdateScreen(screen.id, {
                                itemStates: {
                                  [block.id]:
                                    itemExec?.state === "done"
                                      ? null
                                      : { state: "done", updatedAt: Date.now() },
                                },
                              });
                            }}
                          >
                            <Check className="size-3" />
                            <span>
                              {itemExec?.state === "done"
                                ? "Done"
                                : itemExec?.state === "review"
                                  ? "Approve"
                                  : "Mark Done"}
                            </span>
                          </Button>
                        )}

                        <Button
                          type="button"
                          variant={hasAnyBlockComment ? "secondary" : "ghost"}
                          size="xs"
                          className={cn(
                            "h-6 px-1.5 text-[11px]",
                            hasAnyBlockComment
                              ? "text-amber-600 dark:text-amber-300"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                          onClick={() => {
                            setOpenComments((prev) => ({
                              ...prev,
                              [block.id]: !prev[block.id],
                            }));
                            window.setTimeout(() => commentRefs.current[block.id]?.focus(), 15);
                          }}
                        >
                          <MessageSquare className="size-3" />
                          <span>{hasAnyBlockComment ? "Commented" : "Comment"}</span>
                        </Button>

                        {isActionable && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={Boolean(deferringItemId)}
                                className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                                onClick={() => void handleDeferItem(block)}
                              >
                                <CornerUpRight className="size-3" />
                                <span>{isDeferringThis ? "Punting…" : "Punt"}</span>
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                              Defer to Backlog (.maistro/deferred/)
                            </TooltipContent>
                          </Tooltip>
                        )}

                        {itemPriority && (
                          <Badge
                            variant="outline"
                            className={cn(
                              "px-1.5 py-0 font-mono text-[10px] uppercase",
                              itemPriority === "p0" && "border-rose-500/40 text-rose-600 dark:text-rose-400",
                              itemPriority === "p1" && "border-amber-500/40 text-amber-600 dark:text-amber-400",
                              itemPriority === "p2" && "border-sky-500/40 text-sky-600 dark:text-sky-400",
                              itemPriority === "p3" && "text-muted-foreground",
                            )}
                          >
                            {itemPriority}
                          </Badge>
                        )}

                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="h-6 w-6 text-muted-foreground hover:text-foreground"
                              aria-label="More item actions"
                              title="More actions"
                            >
                              <MoreHorizontal className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start" className="w-48">
                            {isActionable && (
                              <>
                                <DropdownMenuLabel className="text-[10.5px] text-muted-foreground">
                                  Priority
                                </DropdownMenuLabel>
                                {(["p0", "p1", "p2", "p3", "none"] as const).map((p) => (
                                  <DropdownMenuItem
                                    key={p}
                                    onClick={() =>
                                      onUpdateScreen(screen.id, {
                                        itemPriorities: {
                                          [block.id]: p === "none" ? null : p,
                                        },
                                      })
                                    }
                                  >
                                    <Flag className="size-3 text-muted-foreground" />
                                    <span className="font-mono text-xs uppercase">
                                      {p === "none" ? "Clear priority" : p}
                                    </span>
                                    {(itemPriority ?? "none") === p && (
                                      <Check className="ml-auto size-3 text-primary" />
                                    )}
                                  </DropdownMenuItem>
                                ))}
                                <DropdownMenuSeparator />
                              </>
                            )}

                            <DropdownMenuItem
                              onClick={() => {
                                const nextActionable = !isActionable;
                                onUpdateScreen(screen.id, {
                                  actionableOverrides: { [block.id]: nextActionable },
                                });
                                if (!nextActionable) {
                                  setSelectedItems((prev) => {
                                    if (!prev.has(block.id)) return prev;
                                    const next = new Set(prev);
                                    next.delete(block.id);
                                    return next;
                                  });
                                }
                              }}
                            >
                              {isActionable ? (
                                <>
                                  <Info className="size-3.5" />
                                  <span>Move to Info</span>
                                </>
                              ) : (
                                <>
                                  <ListTodo className="size-3.5" />
                                  <span>Make Task</span>
                                </>
                              )}
                            </DropdownMenuItem>

                            {(features?.researchDrawer ||
                              features?.aiReviewDrawer ||
                              features?.createSkillDrawer) && <DropdownMenuSeparator />}

                            {features?.researchDrawer && (
                              <DropdownMenuItem
                                onClick={() => {
                                  setSkillDrawerBlock(null);
                                  setReviewDrawerBlock(null);
                                  setResearchDrawerBlock(block);
                                }}
                              >
                                <Compass className="size-3.5 text-sky-500" />
                                <span>Deep Research</span>
                              </DropdownMenuItem>
                            )}

                            {features?.aiReviewDrawer && (
                              <DropdownMenuItem
                                onClick={() => {
                                  setSkillDrawerBlock(null);
                                  setResearchDrawerBlock(null);
                                  setReviewDrawerBlock(block);
                                }}
                              >
                                <Scale className="size-3.5 text-violet-500" />
                                <span>AI Critique</span>
                              </DropdownMenuItem>
                            )}

                            {features?.createSkillDrawer && (
                              <DropdownMenuItem
                                onClick={() => {
                                  setResearchDrawerBlock(null);
                                  setReviewDrawerBlock(null);
                                  setSkillDrawerBlock(block);
                                }}
                              >
                                <Sparkles className="size-3.5 text-primary" />
                                <span>Create Skill</span>
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>

                      {/* 1-line muted summary */}
                      {(block.summary || block.description) && (
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          {block.summary || block.description}
                        </p>
                      )}

                      {/* Indented Block Body */}
                      {((block.kind !== "card" && block.kind !== "task") ||
                        Boolean(block.file) ||
                        Boolean(block.details && (expandedCards[block.id] ?? true))) && (
                        <div className="mt-2.5">
                          <BlockErrorBoundary blockId={block.id}>
                            {renderBlockBody({
                              block,
                              theme,
                              readOnly,
                              decisions,
                              checklists,
                              comments,
                              expandedCards,
                              expandedDiffs,
                              onToggleDiff: (diffId) =>
                                setExpandedDiffs((prev) => ({ ...prev, [diffId]: !prev[diffId] })),
                              copiedRef,
                              onSelectChoice: handleSelectChoice,
                              onToggleChecklist: handleToggleChecklist,
                              onExecuteChecklistItem: (clBlock, subItem) =>
                                void handleExecuteItems([clBlock.id], `${clBlock.id}:${subItem.id}`, {
                                  [clBlock.id]: [subItem.id],
                                }),
                              onCommentChange: handleCommentChange,
                              onCopyFileRef: handleCopyFileRef,
                            })}
                          </BlockErrorBoundary>
                        </div>
                      )}

                      <ItemThread
                        block={block}
                        threadMessages={screen.itemThreads?.[block.id] ?? []}
                        userName={userName}
                        commentOpen={commentOpen}
                        blockComment={blockComment}
                        blockAttachments={blockAttachments}
                        uploading={uploadingAttachmentKey === block.id}
                        sending={askingItemId === block.id}
                        inputRef={(el) => { commentRefs.current[block.id] = el; }}
                        onChange={(text) => handleCommentChange(block.id, text)}
                        onBlur={(text) => persistCommentNow(block.id, text)}
                        onPaste={(e) => void handlePasteImage(block.id, e)}
                        onRemove={(attId) => handleRemoveAttachment(block.id, attId)}
                        onSend={() => void ask(block.id, blockComment, blockAttachments)}
                      />
                    </div>
                  </section>
                );
                  };

                  return (
                    <div className="border-b border-border/70 bg-background">
                      {visibleTaskBlocks.length > 0 && (
                        <div>
                          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-primary/[0.03] px-6 py-1.5">
                            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-primary/90">
                              <ListTodo className="size-3" />
                              Tasks &amp; Decisions
                              <span className="rounded bg-primary/12 px-1.5 py-0 font-mono text-[10px]">
                                {visibleTaskBlocks.length}
                              </span>
                            </span>
                            <span className="text-[10.5px] text-muted-foreground">
                              Select items to execute or decide
                            </span>
                          </div>
                          <div className="divide-y divide-border/70">
                            {visibleTaskBlocks.map((b, i) => renderBlockRow(b, i))}
                          </div>
                        </div>
                      )}

                      {visibleInfoBlocks.length > 0 && (
                        <div className={visibleTaskBlocks.length > 0 ? "border-t border-border/80" : ""}>
                          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-6 py-1.5">
                            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                              <Info className="size-3" />
                              Context &amp; Findings
                              <span className="rounded bg-muted px-1.5 py-0 font-mono text-[10px] text-muted-foreground">
                                {visibleInfoBlocks.length}
                              </span>
                            </span>
                            <span className="text-[10.5px] text-muted-foreground">
                              Read, discuss, or click Make Task to execute
                            </span>
                          </div>
                          <div className="divide-y divide-border/70">
                            {visibleInfoBlocks.map((b, i) =>
                              renderBlockRow(b, visibleTaskBlocks.length + i),
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()
              )}

              {/* Collapsible Completed / Deferred section */}
              {resolvedBlocks.length > 0 && (
                <div className="border-b border-border/70 bg-muted/15">
                  <button
                    type="button"
                    onClick={() => setShowResolved((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 px-6 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      {showResolved ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronUp className="size-3.5 rotate-90" />
                      )}
                      <span>Completed / Deferred</span>
                      <span className="rounded bg-muted px-1.5 py-0 font-mono text-[10px] text-muted-foreground">
                        {resolvedBlocks.length}
                      </span>
                    </span>
                    <span className="text-[11px] font-normal opacity-75">
                      {showResolved ? "Hide" : "Show"}
                    </span>
                  </button>

                  {showResolved && (
                    <div className="divide-y divide-border/60 border-t border-border/60">
                      {resolvedBlocks.map((block) => {
                        const st = screen.itemStates?.[block.id];
                        const isDef = st?.state === "deferred";
                        return (
                          <div
                            key={block.id}
                            className="flex items-center justify-between gap-3 px-6 py-2.5 text-xs opacity-75 hover:opacity-100 transition-opacity"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={cn(
                                    "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0 text-[10px] font-medium",
                                    isDef
                                      ? "border-zinc-500/40 bg-zinc-500/12 text-zinc-600 dark:text-zinc-300"
                                      : "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
                                  )}
                                >
                                  {isDef ? (
                                    <>
                                      <CornerUpRight className="size-2.5" />
                                      Deferred
                                    </>
                                  ) : (
                                    <>
                                      <Check className="size-2.5" />
                                      Done
                                    </>
                                  )}
                                </span>
                                <span className="truncate font-medium text-foreground/85 line-through decoration-muted-foreground/50">
                                  {block.title || block.id}
                                </span>
                              </div>
                              {st?.summary && (
                                <p className="truncate text-[11px] text-muted-foreground">
                                  {st.summary}
                                </p>
                              )}
                            </div>

                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="h-6 shrink-0 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                              onClick={() =>
                                onUpdateScreen(screen.id, {
                                  itemStates: { [block.id]: null },
                                })
                              }
                            >
                              Reopen
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Persistent Notes (flat full-bleed section with internal padding) */}
          <section className="px-6 py-4">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StickyNote className="size-3.5 text-primary" />
                <h2 className="text-xs font-semibold tracking-tight text-foreground">
                  {userName !== "You" ? `${userName}'s Notes` : "Notes"}
                </h2>
                <span className="text-[11px] text-muted-foreground">
                  Persistent &amp; searchable in Decisions
                </span>
              </div>
              <span
                className={cn(
                  "text-[11px] transition-opacity",
                  notesSaveState === "saving"
                    ? "text-muted-foreground opacity-100"
                    : notesSaveState === "saved"
                      ? "text-emerald-600 dark:text-emerald-400 opacity-100"
                      : "opacity-0",
                )}
              >
                {notesSaveState === "saving" ? "Saving…" : "Saved"}
              </span>
            </div>
            <Textarea
              autoGrow
              maxAutoGrowHeight={240}
              placeholder="Jot follow-up context, decisions, links, or paste screenshots…"
              value={notesDraft}
              onChange={(e) => handleNotesChange(e.target.value)}
              onPaste={(e) => void handlePasteImage("_note", e)}
              onBlur={() => persistNotesNow(notesDraft)}
              className="min-h-[68px] bg-background text-xs"
            />
            <AttachmentStrip
              attachments={attachmentsByKey["_note"] ?? []}
              uploading={uploadingAttachmentKey === "_note"}
              onRemove={(attId) => handleRemoveAttachment("_note", attId)}
            />
          </section>
        </div>
      </div>

      {/* Sticky Bottom Action Dock */}
      {showDock && (
        <div className="shrink-0 border-t border-border bg-background/95 px-6 py-2.5 backdrop-blur space-y-2">
          {/* Execution Preview Strip when items are selected */}
          {selectedItems.size > 0 && (() => {
            const selectedList = Array.from(selectedItems)
              .map((id) => blocks.find((b) => b.id === id))
              .filter((b): b is PaletteBlock => Boolean(b));
            if (selectedList.length === 0) return null;
            const totalCheckedSubItems = selectedList.reduce((acc, b) => {
              if (b.kind !== "checklist") return acc;
              return acc + (checklists[b.id]?.length ?? 0);
            }, 0);
            const totalImgs =
              selectedList.reduce((acc, b) => acc + (attachmentsByKey[b.id]?.length ?? 0), 0) +
              (attachmentsByKey["_note"]?.length ?? 0);
            return (
              <div className="rounded-md border border-primary/25 bg-primary/[0.04] px-3 py-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setShowExecPreview((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-foreground">
                    <Zap className="size-3 shrink-0 text-primary" />
                    <span className="font-semibold text-primary">Will run:</span>
                    <span className="truncate text-foreground/90">
                      {selectedList.map((b) => b.title || b.id).join(" · ")}
                    </span>
                    {totalCheckedSubItems > 0 && (
                      <span className="shrink-0 rounded bg-primary/12 px-1.5 py-0 font-mono text-[10px] text-primary">
                        {totalCheckedSubItems} checked
                      </span>
                    )}
                    {totalImgs > 0 && (
                      <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0 font-mono text-[10px] text-muted-foreground">
                        <ImagePlus className="size-2.5" />
                        {totalImgs}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-[10.5px] font-medium text-primary/80 hover:text-primary">
                    {showExecPreview ? "Hide preview" : "Preview"}
                  </span>
                </button>

                {showExecPreview && (
                  <div className="mt-2 space-y-1.5 border-t border-primary/15 pt-2 text-[11px]">
                    {selectedList.map((b) => {
                      const picked = b.kind === "choice" ? decisions[b.id] : null;
                      const pickedLabels =
                        b.kind === "choice" && picked
                          ? (Array.isArray(picked) ? picked : [picked]).map(
                              (v) => b.options.find((o) => o.value === v)?.label || String(v),
                            )
                          : [];
                      const checkedSubItems =
                        b.kind === "checklist"
                          ? (checklists[b.id] ?? []).map(
                              (cid) => b.items.find((it) => it.id === cid)?.label || cid,
                            )
                          : [];
                      const cmt = comments[b.id]?.trim();
                      const imgs = attachmentsByKey[b.id] ?? [];
                      return (
                        <div key={b.id} className="space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-foreground">• {b.title || b.id}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedItems((prev) => {
                                  const next = new Set(prev);
                                  next.delete(b.id);
                                  return next;
                                })
                              }
                              className="text-[10px] text-muted-foreground hover:text-destructive cursor-pointer"
                            >
                              Remove
                            </button>
                          </div>
                          {pickedLabels.length > 0 && (
                            <div className="pl-3 text-muted-foreground">
                              Choice: <span className="text-foreground/90">{pickedLabels.join(", ")}</span>
                            </div>
                          )}
                          {checkedSubItems.length > 0 && (
                            <div className="pl-3 text-muted-foreground">
                              Tasks ({checkedSubItems.length}):{" "}
                              <span className="text-foreground/90">{checkedSubItems.join(" · ")}</span>
                            </div>
                          )}
                          {cmt && (
                            <div className="pl-3 truncate text-muted-foreground">
                              Comment: <span className="text-foreground/90">&ldquo;{cmt}&rdquo;</span>
                            </div>
                          )}
                          {imgs.length > 0 && (
                            <div className="pl-3 text-muted-foreground">
                              {imgs.length} attached screenshot{imgs.length === 1 ? "" : "s"}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {note.trim() && (
                      <div className="border-t border-primary/15 pt-1 text-muted-foreground">
                        Note: <span className="text-foreground/90">&ldquo;{note.trim()}&rdquo;</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
              {selectedItems.size > 0 ? (
                <span className="inline-flex items-center gap-1 font-medium text-foreground tabular-nums">
                  <span>{selectedItems.size} selected</span>
                </span>
              ) : (
                <>
                  {choiceBlocks.length > 0 && (
                    <>
                      <span className="font-medium text-foreground tabular-nums">
                        {decidedCount}/{choiceBlocks.length}
                      </span>
                      <span>decided</span>
                      <span>·</span>
                    </>
                  )}
                  <span className="tabular-nums">
                    {commentCount} comment{commentCount === 1 ? "" : "s"}
                  </span>
                </>
              )}
            </div>

            <Input
              type="text"
              placeholder={
                selectedItems.size > 0
                  ? "Notes for selected items (paste image supported)..."
                  : "Optional note to the agent (paste image supported)…"
              }
              value={note}
              onChange={(e) => {
                markEdited();
                setNote(e.target.value);
              }}
              onPaste={(e) => void handlePasteImage("_note", e)}
              className="h-8 flex-1 min-w-[180px] text-xs"
            />

            {selectedItems.size > 0 ? (
              <Button
                type="button"
                size="default"
                disabled={submitting || Boolean(executingItemId)}
                onClick={() => void handleExecuteItems(Array.from(selectedItems))}
                className="shrink-0 h-8 text-xs"
              >
                {isWaiterLive ? (
                  <>
                    <Zap className="size-3.5 fill-current" />
                    {submitting
                      ? "Executing…"
                      : `Execute Selected (${selectedItems.size}) ⚡`}
                  </>
                ) : canDispatchCmux ? (
                  <>
                    <Terminal className="size-3.5" />
                    {submitting
                      ? "Dispatching…"
                      : `Execute in ${terminalLabel} (${selectedItems.size}) ⚡`}
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" />
                    {submitting
                      ? "Queueing…"
                      : `Queue & Copy (${selectedItems.size})`}
                  </>
                )}
                <kbd className="ml-1 rounded bg-primary-foreground/15 px-1.5 py-0.5 font-mono text-[10px] text-primary-foreground">
                  ⌘↵
                </kbd>
              </Button>
            ) : canSubmit ? (
              <Button
                type="button"
                size="default"
                disabled={submitting}
                onClick={handleSubmit}
                className="shrink-0 h-8 text-xs"
              >
                <Send className="size-3.5" />
                {submitting ? "Sending…" : screen.spec.submitLabel || "Send to Agent ⚡"}
                <kbd className="ml-1 rounded bg-primary-foreground/15 px-1.5 py-0.5 font-mono text-[10px] text-primary-foreground">
                  ⌘↵
                </kbd>
              </Button>
            ) : (
              <Button
                type="button"
                size="default"
                disabled={submitting || Boolean(executingItemId) || (selectedItems.size === 0 && !note.trim())}
                onClick={() =>
                  void handleExecuteItems(
                    selectedItems.size > 0 ? Array.from(selectedItems) : blocks.map((b) => b.id),
                  )
                }
                className="shrink-0 h-8 text-xs"
              >
                <Zap className="size-3.5 fill-current" />
                {note.trim() ? "Execute All with Note ⚡" : "Select items to execute"}
              </Button>
            )}
          </div>
        </div>
      )}
      </div>

      <CreateSkillDrawer
        open={skillDrawerBlock !== null}
        screen={screen}
        block={skillDrawerBlock}
        blockComment={skillDrawerBlock ? (comments[skillDrawerBlock.id] ?? "") : ""}
        onClose={() => setSkillDrawerBlock(null)}
        onCreated={(slug, skillPath) => {
          showToast("success", `Created skill "${slug}" at ${skillPath}`);
        }}
      />

      <ResearchDrawer
        open={researchDrawerBlock !== null}
        screen={screen}
        block={researchDrawerBlock}
        initialPrompt={researchDrawerBlock ? (comments[researchDrawerBlock.id] ?? "") : ""}
        submitting={Boolean(executingItemId)}
        onClose={() => setResearchDrawerBlock(null)}
        onLaunch={(p) => void handleLaunchResearch(p)}
      />

      <ReviewDrawer
        open={reviewDrawerBlock !== null}
        screen={screen}
        block={reviewDrawerBlock}
        initialPrompt={reviewDrawerBlock ? (comments[reviewDrawerBlock.id] ?? "") : ""}
        submitting={Boolean(executingItemId)}
        onClose={() => setReviewDrawerBlock(null)}
        onLaunch={(p) => void handleLaunchReview(p)}
      />

      {!isTicketMaximized && (
        <ArtifactPreviewDrawer
          artifact={previewArtifact}
          theme={theme}
          width={clampedArtifactWidth}
          maximized={isArtifactMaximized}
          isResizing={isResizingArtifact || isParentResizing}
          onToggleMaximize={
            onExpandedPaneChange
              ? () => onExpandedPaneChange(isArtifactMaximized ? null : "artifact")
              : undefined
          }
          onResizeStart={handleArtifactResizeStart}
          onResetWidth={() => setArtifactWidth(DEFAULT_ARTIFACT_WIDTH)}
          onClose={() => openPreviewArtifact(null)}
          onRemove={handleRemoveArtifact}
          onToast={showToast}
        />
      )}
    </div>
  );
}

/* ──────────────────────── Block Renderers ──────────────────────── */

interface RenderBlockBodyArgs {
  block: PaletteBlock;
  theme: "dark" | "light";
  readOnly: boolean;
  decisions: Record<string, string | string[] | null>;
  checklists: Record<string, string[]>;
  comments: Record<string, string>;
  expandedCards: Record<string, boolean>;
  expandedDiffs: Record<string, boolean>;
  onToggleDiff: (blockId: string) => void;
  copiedRef: string | null;
  onSelectChoice: (block: ChoiceBlock, value: string) => void;
  onToggleChecklist: (block: ChecklistBlock, itemId: string) => void;
  onExecuteChecklistItem?: (block: ChecklistBlock, item: ChecklistItem) => void;
  onCommentChange: (key: string, value: string) => void;
  onCopyFileRef: (ref: string) => void;
}

function renderBlockBody(args: RenderBlockBodyArgs) {
  const {
    block,
    theme,
    readOnly,
    decisions,
    checklists,
    comments,
    expandedCards,
    expandedDiffs,
    onToggleDiff,
    copiedRef,
    onSelectChoice,
    onToggleChecklist,
    onExecuteChecklistItem,
    onCommentChange,
    onCopyFileRef,
  } = args;

  switch (block.kind) {
    case "card":
    case "task":
      return (
        <CardBlockBody
          block={block}
          expanded={expandedCards[block.id] ?? true}
          copied={copiedRef === block.file}
          onCopyFileRef={onCopyFileRef}
        />
      );
    case "choice":
      return (
        <ChoiceBlockBody
          block={block}
          value={decisions[block.id] ?? (block.multi ? [] : null)}
          readOnly={readOnly}
          onSelect={(val) => onSelectChoice(block, val)}
        />
      );
    case "checklist":
      return (
        <ChecklistBlockBody
          block={block}
          checkedIds={checklists[block.id] ?? []}
          readOnly={readOnly}
          onToggle={(itemId) => onToggleChecklist(block, itemId)}
          onExecuteItem={
            onExecuteChecklistItem ? (item) => onExecuteChecklistItem(block, item) : undefined
          }
        />
      );
    case "flow":
      return <FlowBlockView block={block} theme={theme} />;
    case "diff": {
      const isExpanded = Boolean(expandedDiffs[block.id]);
      const rawDiffText = typeof block.diff === "string" ? block.diff : "";
      const diffLines = rawDiffText.split("\n");
      let added = 0;
      let removed = 0;
      for (const line of diffLines) {
        if (line.startsWith("+") && !line.startsWith("+++")) added++;
        else if (line.startsWith("-") && !line.startsWith("---")) removed++;
      }
      if (!isExpanded) {
        return (
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-3 py-2 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2">
              <FileDiff className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-mono text-[11px] text-foreground/90">
                {block.path || block.title || "Code diff"}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px]">
                <span className="text-emerald-600 dark:text-emerald-400">+{added}</span>
                <span className="text-rose-600 dark:text-rose-400">-{removed}</span>
              </span>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => onToggleDiff(block.id)}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <ChevronDown className="size-3" />
              <span>Show diff</span>
            </Button>
          </div>
        );
      }
      return (
        <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onToggleDiff(block.id)}
              className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <ChevronUp className="size-3" />
              <span>Hide diff</span>
            </Button>
          </div>
          <DiffBlockView
            block={block}
            theme={theme}
            comments={comments}
            readOnly={readOnly}
            onCommentChange={onCommentChange}
          />
        </div>
      );
    }
    case "code":
      return (
        <CodeBlockView
          block={block}
          theme={theme}
          comments={comments}
          readOnly={readOnly}
          onCommentChange={onCommentChange}
        />
      );
    case "table":
      return <TableBlockBody block={block} />;
    case "metrics":
      return <MetricsBlockBody block={block} />;
    case "compare":
      return <CompareBlockBody block={block} />;
  }
}

function CardBlockBody({
  block,
  expanded,
  copied,
  onCopyFileRef,
}: {
  block: CardBlock | TaskBlock;
  expanded: boolean;
  copied: boolean;
  onCopyFileRef: (ref: string) => void;
}) {
  const html = useMemo(
    () => (block.details ? renderMarkdown(block.details) : ""),
    [block.details],
  );

  if (!block.file && !(block.details && expanded)) return null;

  return (
    <div className="space-y-2">
      {block.file && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onCopyFileRef(block.file!);
          }}
          className="inline-flex items-center gap-1.5 rounded bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
          title="Copy file reference"
        >
          <FileCode2 className="size-3 shrink-0" />
          <span>{block.file}</span>
          {copied ? (
            <Check className="size-3 text-emerald-500" />
          ) : (
            <Copy className="size-3 opacity-60" />
          )}
        </button>
      )}
      {block.details && expanded && (
        <div
          className="palette-prose"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  );
}

function ChoiceBlockBody({
  block,
  value,
  readOnly,
  onSelect,
}: {
  block: ChoiceBlock;
  value: string | string[] | null;
  readOnly: boolean;
  onSelect: (val: string) => void;
}) {
  const selectedSet = new Set(
    Array.isArray(value) ? value : value ? [value] : [],
  );

  return (
    <div className="divide-y divide-border/50 border-y border-border/50">
      {block.options.map((opt, idx) => {
        const isSelected = selectedSet.has(opt.value);
        return (
          <button
            key={opt.value}
            type="button"
            disabled={readOnly}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(opt.value);
            }}
            className={cn(
              "flex w-full items-start gap-2.5 border-l-2 px-2.5 py-2 text-left transition-colors",
              !readOnly && "cursor-pointer hover:bg-accent/35",
              readOnly && "cursor-default opacity-90",
              isSelected
                ? "border-l-primary bg-primary/[0.08]"
                : "border-l-transparent bg-transparent",
            )}
          >
            {/* Indicator */}
            <span
              className={cn(
                "mt-0.5 flex size-3.5 shrink-0 items-center justify-center border transition-colors",
                block.multi ? "rounded-[3px]" : "rounded-full",
                isSelected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-input bg-background",
              )}
            >
              {isSelected && <Check className="size-2.5 stroke-[2.75]" />}
            </span>

            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-foreground">{opt.label}</span>
                {opt.recommended && (
                  <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 px-1.5 py-0 text-[10px]">
                    Recommended
                  </Badge>
                )}
              </div>
              {opt.hint && (
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {opt.hint}
                </p>
              )}
            </div>

            {!readOnly && idx < 9 && (
              <kbd className="mt-0.5 shrink-0 rounded border border-border bg-muted/70 px-1 py-0 font-mono text-[10px] text-muted-foreground">
                {idx + 1}
              </kbd>
            )}
          </button>
        );
      })}
    </div>
  );
}

function ChecklistBlockBody({
  block,
  checkedIds,
  readOnly,
  onToggle,
  onExecuteItem,
}: {
  block: ChecklistBlock;
  checkedIds: string[];
  readOnly: boolean;
  onToggle: (itemId: string) => void;
  onExecuteItem?: (item: ChecklistItem) => void;
}) {
  const checkedSet = new Set(checkedIds);
  return (
    <div className="divide-y divide-border/40 border-y border-border/50">
      {block.items.map((item) => {
        const checked = checkedSet.has(item.id);
        return (
          <div
            key={item.id}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "group/item flex items-start gap-2.5 px-2 py-1.5 transition-colors",
              !readOnly && "hover:bg-accent/30",
              checked && "bg-primary/[0.06]",
            )}
          >
            <label
              className={cn(
                "flex min-w-0 flex-1 items-start gap-2.5",
                !readOnly && "cursor-pointer",
              )}
            >
              <Checkbox
                checked={checked}
                disabled={readOnly}
                onCheckedChange={() => onToggle(item.id)}
                className="mt-0.5"
              />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "text-xs text-foreground",
                      checked ? "font-semibold" : "font-medium",
                    )}
                  >
                    {item.label}
                  </span>
                  {checked && (
                    <span className="rounded bg-primary/12 px-1.5 py-0 text-[9.5px] font-medium text-primary">
                      Will run
                    </span>
                  )}
                </span>
                {item.hint && (
                  <span className="block text-[11px] text-muted-foreground">
                    {item.hint}
                  </span>
                )}
              </span>
            </label>
            {onExecuteItem && (
              <button
                type="button"
                onClick={() => onExecuteItem(item)}
                title={`Execute "${item.label}" now`}
                className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground opacity-0 transition-all hover:bg-primary/10 hover:text-primary group-hover/item:opacity-100 cursor-pointer"
              >
                <Play className="size-2.5 fill-current" />
                <span>Run</span>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function TableBlockBody({ block }: { block: TableBlock }) {
  return (
    <div className="overflow-x-auto border-y border-border/70">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-border/70 bg-muted/40">
            {block.columns.map((col, i) => (
              <th
                key={i}
                className="px-2.5 py-1.5 font-semibold text-muted-foreground whitespace-nowrap"
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/50">
          {block.rows.map((row, rIdx) => (
            <tr key={rIdx} className="hover:bg-accent/25">
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="px-2.5 py-1.5 text-foreground/90">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MetricsBlockBody({ block }: { block: MetricsBlock }) {
  return (
    <div className="grid grid-cols-2 divide-y divide-border/60 border-y border-border/70 sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
      {block.items.map((item, i) => (
        <div key={i} className="px-3 py-2 space-y-0.5">
          <div className="text-[11px] font-medium text-muted-foreground truncate">
            {item.label}
          </div>
          <div className="text-base font-semibold tracking-tight text-foreground tabular-nums">
            {item.value}
          </div>
          <div className="flex items-center gap-1.5">
            {item.delta && (
              <Badge className={cn("px-1 py-0 text-[10px]", TONE_BADGE_CLASS[item.tone ?? "info"])}>
                {item.delta}
              </Badge>
            )}
            {item.hint && (
              <span className="truncate text-[10px] text-muted-foreground">{item.hint}</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function CompareBlockBody({ block }: { block: CompareBlock }) {
  return (
    <div
      className={cn(
        "grid divide-y md:divide-y-0 md:divide-x divide-border/70 border-y border-border/70",
        block.columns.length === 2
          ? "grid-cols-1 md:grid-cols-2"
          : "grid-cols-1 md:grid-cols-3",
      )}
    >
      {block.columns.map((col, i) => (
        <div
          key={i}
          className={cn(
            "px-3 py-2.5 space-y-1.5",
            col.tone && "border-t-2",
            col.tone === "green" && "border-t-emerald-500",
            col.tone === "amber" && "border-t-amber-500",
            col.tone === "red" && "border-t-rose-500",
            col.tone === "info" && "border-t-sky-500",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-foreground">{col.title}</h3>
            {col.badge && (
              <Badge className={cn("px-1.5 py-0 text-[10px]", TONE_BADGE_CLASS[col.tone ?? "info"])}>
                {col.badge}
              </Badge>
            )}
          </div>
          {col.summary && (
            <p className="text-[11px] leading-snug text-muted-foreground">
              {col.summary}
            </p>
          )}
          <ul className="space-y-0.5 text-xs text-foreground/90 list-disc pl-4">
            {col.points.map((pt, pIdx) => (
              <li key={pIdx} className="leading-snug">
                {pt}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
