export type Tone = "info" | "green" | "amber" | "red";

export interface BaseBlock {
  id: string;
  title?: string;
  badge?: string;
  tone?: Tone;
  summary?: string;
  description?: string;
  actionable?: boolean;
  linearIssue?: LinearIssueInput;
  linearIssues?: LinearIssueInput[];
}

export interface CardBlock extends BaseBlock {
  kind: "card";
  file?: string;
  details?: string;
}

export interface TaskBlock extends BaseBlock {
  kind: "task";
  file?: string;
  details?: string;
  priority?: ItemPriority;
}

export interface ChoiceOption {
  value: string;
  label: string;
  hint?: string;
  recommended?: boolean;
  selected?: boolean;
}

export interface ChoiceBlock extends BaseBlock {
  kind: "choice";
  multi?: boolean;
  options: ChoiceOption[];
}

export interface ChecklistItem {
  id: string;
  label: string;
  hint?: string;
  checked?: boolean;
}

export interface ChecklistBlock extends BaseBlock {
  kind: "checklist";
  items: ChecklistItem[];
}

export interface FlowNode {
  tag?: string;
  tone?: Tone;
  label: string;
  sub?: string;
}

export interface FlowBlock extends BaseBlock {
  kind: "flow";
  nodes?: FlowNode[];
  mermaid?: string;
}

export interface DiffBlock extends BaseBlock {
  kind: "diff";
  path?: string;
  diff: string;
  lang?: string;
}

export interface CodeBlock extends BaseBlock {
  kind: "code";
  path?: string;
  lang?: string;
  code: string;
  startLine?: number;
}

export interface TableBlock extends BaseBlock {
  kind: "table";
  columns: string[];
  rows: string[][];
}

export interface MetricItem {
  label: string;
  value: string;
  delta?: string;
  tone?: Tone;
  hint?: string;
}

export interface MetricsBlock extends BaseBlock {
  kind: "metrics";
  items: MetricItem[];
}

export interface CompareColumn {
  title: string;
  badge?: string;
  tone?: Tone;
  summary?: string;
  points: string[];
}

export interface CompareBlock extends BaseBlock {
  kind: "compare";
  columns: CompareColumn[];
}

export type PaletteBlock =
  | CardBlock
  | TaskBlock
  | ChoiceBlock
  | ChecklistBlock
  | FlowBlock
  | DiffBlock
  | CodeBlock
  | TableBlock
  | MetricsBlock
  | CompareBlock;

export interface PaletteSpec {
  title?: string;
  subtitle?: string;
  banner?: string;
  workspace?: string;
  tag?: string;
  priority?: ItemPriority;
  artifacts?: ArtifactInput[];
  prs?: PrInput[];
  linearIssues?: LinearIssueInput[];
  model?: string;
  effort?: string;
  harness?: string;
  submitLabel?: string;
  blocks?: PaletteBlock[];
  sections?: unknown[];
  questions?: unknown[];
  [key: string]: unknown;
}

export type TerminalProvider = "cmux" | "ghostty" | "rex";

export interface ScreenProvenance {
  cwd?: string;
  harness?: string;
  model?: string;
  effort?: string;
  sessionId?: string;
  terminal?: TerminalProvider;
  terminalWorkspaceId?: string;
  terminalWorkspaceName?: string;
  terminalTabId?: string;
  terminalSurfaceId?: string;
  cmuxWorkspaceId?: string;
  cmuxWorkspaceName?: string;
  cmuxTabId?: string;
  cmuxPanelId?: string;
  cmuxSurfaceId?: string;
}

export interface ResearchRequest {
  depth: "quick" | "codebase" | "deep";
  prompt: string;
  skills: string[];
}

export interface ReviewRequest {
  reviewer: "claude" | "codex" | "gemini";
  lens: "invariants" | "ux" | "drift" | "general";
  prompt: string;
  skills: string[];
}

export interface AttachmentRef {
  id: string;
  filename: string;
  path: string;
  url: string;
  mimeType: string;
  size?: number;
  createdAt: number;
}

export interface ThreadMessage {
  id: string;
  role: "user" | "agent";
  text: string;
  author?: string;
  streaming?: boolean;
  attachments?: AttachmentRef[];
  createdAt: number;
}

export interface ScreenResponse {
  action?: "submit" | "execute" | "execute_selected" | "research" | "review" | "question";
  selectedItems?: string[];
  starredItems?: string[];
  research?: ResearchRequest;
  review?: ReviewRequest;
  question?: string;
  replyMessageId?: string;
  decisions: Record<string, string | string[] | null>;
  checklists: Record<string, string[]>;
  comments: Record<string, string>;
  attachments?: Record<string, AttachmentRef[]>;
  note: string;
}

export type ArtifactKind = "markdown" | "code" | "file" | "url";

export interface ArtifactRef {
  id: string;
  path: string;
  title?: string;
  kind?: ArtifactKind;
  blockId?: string;
  addedBy?: string;
  createdAt: number;
}

export type ArtifactInput =
  | string
  | {
      id?: string;
      path: string;
      title?: string;
      kind?: ArtifactKind;
      blockId?: string;
      addedBy?: string;
      createdAt?: number;
    };

export type PrStatus = "open" | "draft" | "merged" | "closed";

export interface PrRef {
  id: string;
  url: string;
  title?: string;
  number?: number;
  repo?: string;
  status?: PrStatus;
  blockId?: string;
  addedBy?: string;
  createdAt: number;
}

export type PrInput =
  | string
  | {
      id?: string;
      url: string;
      title?: string;
      number?: number;
      repo?: string;
      status?: PrStatus;
      blockId?: string;
      addedBy?: string;
      createdAt?: number;
    };

export type LinearIssueStateType =
  | "backlog"
  | "unstarted"
  | "started"
  | "completed"
  | "canceled";

export interface LinearIssueRef {
  id: string;
  identifier: string;
  url?: string;
  title?: string;
  state?: string;
  stateType?: LinearIssueStateType;
  priority?: number;
  parentIdentifier?: string;
  blockId?: string;
  addedBy?: string;
  createdAt: number;
}

export type LinearIssueInput =
  | string
  | {
      id?: string;
      identifier?: string;
      url?: string;
      title?: string;
      state?: string;
      stateType?: LinearIssueStateType;
      priority?: number;
      parentIdentifier?: string;
      blockId?: string;
      addedBy?: string;
      createdAt?: number;
    };

export type ScreenStatus =
  | "pending"
  | "answered"
  | "shown"
  | "review"
  | "waiting"
  | "filed"
  | "deferred"
  | "done"
  | "superseded"
  | "dismissed";

export type ItemExecState = "queued" | "running" | "review" | "done" | "failed" | "deferred";

export type ItemPriority = "p0" | "p1" | "p2" | "p3";

export interface ItemExecution {
  state: ItemExecState;
  dispatched?: "waiter" | "cmux" | "ghostty" | "rex" | "queued";
  updatedAt: number;
  summary?: string;
}

export interface ScreenRecord {
  id: string;
  workspace: string;
  title: string;
  tags: string[];
  priority?: ItemPriority;
  artifacts?: ArtifactRef[];
  prs?: PrRef[];
  linearIssues?: LinearIssueRef[];
  starredItems: string[];
  itemStates?: Record<string, ItemExecution>;
  itemPriorities?: Record<string, ItemPriority>;
  itemThreads?: Record<string, ThreadMessage[]>;
  actionableOverrides?: Record<string, boolean>;
  itemAttachments?: Record<string, AttachmentRef[]>;
  notes: string;
  supersededBy?: string;
  repoPath?: string;
  branch?: string;
  tag?: string;
  provenance?: ScreenProvenance;
  hasWaiter?: boolean;
  mode: "ask" | "show";
  status: ScreenStatus;
  createdAt: number;
  updatedAt: number;
  answeredAt?: number;
  deliveredAt?: number;
  archivedAt?: number;
  spec: PaletteSpec;
  response?: ScreenResponse;
}

export interface ScreenUpdatePatch {
  title?: string;
  workspace?: string;
  tags?: string[];
  addTags?: string[];
  removeTags?: string[];
  priority?: ItemPriority | null;
  artifacts?: ArtifactRef[] | null;
  addArtifacts?: ArtifactInput[];
  removeArtifactIds?: string[];
  prs?: PrRef[] | null;
  addPrs?: PrInput[];
  removePrIds?: string[];
  linearIssues?: LinearIssueRef[] | null;
  addLinearIssues?: LinearIssueInput[];
  removeLinearIssueIds?: string[];
  starredItems?: string[];
  itemStates?: Record<string, ItemExecution | null>;
  itemPriorities?: Record<string, ItemPriority | null>;
  itemComments?: Record<string, string | null>;
  itemThreads?: Record<string, ThreadMessage[] | null>;
  actionableOverrides?: Record<string, boolean | null>;
  itemAttachments?: Record<string, AttachmentRef[] | null>;
  status?: ScreenStatus;
  notes?: string;
  supersededBy?: string | null;
  archived?: boolean;
}

export interface WorkspaceSummary {
  slug: string;
  repoPath?: string;
  lastActiveAt: number;
  archivedAt?: number;
  screenCount: number;
  pendingCount: number;
  undeliveredCount: number;
}

export interface DecisionEntry {
  id: number;
  screenId: string;
  workspace: string;
  screenTitle: string;
  kind: "choice" | "checklist" | "comment" | "line_comment" | "note" | "screen_note";
  blockId: string;
  label: string;
  value: string;
  createdAt: number;
}

export interface LiveAgentSession {
  sessionId: string;
  provider?: TerminalProvider;
  agent: string;
  displayName: string;
  lifecycle?: string;
  workspaceId: string;
  workspaceName: string;
  surfaceId?: string;
  cwd?: string;
  tty?: string;
  selected?: boolean;
  updatedAt: number;
}

export type NotificationKind = "created" | "review" | "done" | "failed" | "reply" | "updated";

export type DispatchJobKind = "execute" | "question" | "artifact";

export type DispatchJobStatus =
  | "queued"
  | "leased"
  | "poked"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface DispatchJobRecord {
  id: string;
  screenId: string;
  workspace: string;
  kind: DispatchJobKind;
  status: DispatchJobStatus;
  itemIds: string[];
  prompt: string;
  response?: ScreenResponse;
  targetHarness?: string;
  targetSessionId?: string;
  targetWorkspaceId?: string;
  targetSurfaceId?: string;
  dispatchedVia?: "waiter" | "cmux" | "ghostty" | "rex" | "queued";
  leaseExpiresAt?: number;
  claimedByPid?: number;
  claimedBySession?: string;
  attempts: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
  claimedAt?: number;
  completedAt?: number;
}

export interface NotificationEvent {
  id: string;
  kind: NotificationKind;
  screenId: string;
  workspace: string;
  title: string;
  message: string;
  author?: string;
  createdAt: number;
}

export interface UiConfigSnapshot {
  userName: string;
  extraSkillDirs: string[];
  port: number;
  standaloneQA: boolean;
  telemetry: boolean;
  openBehavior: "ask" | "always" | "manual";
  linearWorkspace?: string;
  features: {
    reviewStage: boolean;
    aiReviewDrawer: boolean;
    researchDrawer: boolean;
    createSkillDrawer: boolean;
    sweepDone: boolean;
    liveAgents: boolean;
    linear: boolean;
  };
  views: {
    hidden: string[];
    hideEmptySecondary: boolean;
    defaultSort: "pending" | "priority" | "newest" | "oldest";
  };
}

export interface StateBroadcast {
  type: "state";
  version: string;
  userName?: string;
  config?: UiConfigSnapshot;
  uiBuildHash?: string;
  screens: ScreenRecord[];
  workspaces: WorkspaceSummary[];
  liveAgents?: LiveAgentSession[];
  notifications?: NotificationEvent[];
  focusId?: string;
  focusWorkspace?: string;
  soundEnabled: boolean;
  chimeMode?: "ask" | "show";
}

export function slugifyWorkspace(raw?: string | null): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "general";
}
