import type { PaletteBlock, PaletteSpec } from "./types.ts";

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
  blockCount: number;
}

const VALID_KINDS = new Set([
  "card",
  "task",
  "choice",
  "checklist",
  "flow",
  "diff",
  "code",
  "table",
  "metrics",
  "compare",
]);

const VALID_TONES = new Set(["info", "green", "amber", "red"]);

export function validateSpec(spec: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return { ok: false, issues: [{ path: "$", message: "Spec must be a JSON object." }], blockCount: 0 };
  }

  const s = spec as PaletteSpec;
  if (s.title !== undefined && typeof s.title !== "string") {
    issues.push({ path: "$.title", message: "title must be a string." });
  }
  if (s.workspace !== undefined && typeof s.workspace !== "string") {
    issues.push({ path: "$.workspace", message: "workspace must be a string." });
  }
  if (
    s.priority !== undefined &&
    s.priority !== "p0" &&
    s.priority !== "p1" &&
    s.priority !== "p2" &&
    s.priority !== "p3"
  ) {
    issues.push({ path: "$.priority", message: `Invalid priority "${String(s.priority)}". Expected p0, p1, p2, or p3.` });
  }
  if (s.artifacts !== undefined && !Array.isArray(s.artifacts)) {
    issues.push({ path: "$.artifacts", message: "artifacts must be an array." });
  }
  if (s.prs !== undefined && !Array.isArray(s.prs)) {
    issues.push({ path: "$.prs", message: "prs must be an array." });
  }
  if (s.linearIssues !== undefined && !Array.isArray(s.linearIssues)) {
    issues.push({ path: "$.linearIssues", message: "linearIssues must be an array." });
  }
  if (s.blocks !== undefined && !Array.isArray(s.blocks)) {
    issues.push({ path: "$.blocks", message: "blocks must be an array." });
  }

  const blocks = Array.isArray(s.blocks) ? (s.blocks as PaletteBlock[]) : [];
  const seenIds = new Set<string>();

  blocks.forEach((b, idx) => {
    const base = `$.blocks[${idx}]`;
    if (!b || typeof b !== "object") {
      issues.push({ path: base, message: "Block must be an object." });
      return;
    }
    const kind = (b as { kind?: unknown }).kind;
    const wrongType = (b as { type?: unknown }).type;
    if (typeof kind !== "string" || !VALID_KINDS.has(kind)) {
      const hint =
        kind === undefined && typeof wrongType === "string"
          ? ` (found "type": "${wrongType}" — rename "type" to "kind")`
          : "";
      issues.push({
        path: `${base}.kind`,
        message: `Invalid block kind "${String(kind)}"${hint}. Expected one of: ${Array.from(VALID_KINDS).join(", ")}.`,
      });
    }
    const id = (b as { id?: unknown }).id;
    if (typeof id !== "string" || !id.trim()) {
      issues.push({ path: `${base}.id`, message: "Every block should have a non-empty string id." });
    } else if (seenIds.has(id)) {
      issues.push({ path: `${base}.id`, message: `Duplicate block id "${id}".` });
    } else {
      seenIds.add(id);
    }

    const tone = (b as { tone?: unknown }).tone;
    if (tone !== undefined && (typeof tone !== "string" || !VALID_TONES.has(tone))) {
      issues.push({ path: `${base}.tone`, message: `Invalid tone "${String(tone)}".` });
    }
    const blockLinearIssues = (b as { linearIssues?: unknown }).linearIssues;
    if (blockLinearIssues !== undefined && !Array.isArray(blockLinearIssues)) {
      issues.push({ path: `${base}.linearIssues`, message: "linearIssues must be an array." });
    }

    if (kind === "choice") {
      const opts = (b as { options?: unknown }).options;
      const wrongChoices = (b as { choices?: unknown }).choices;
      if (!Array.isArray(opts) || opts.length === 0) {
        const hint = Array.isArray(wrongChoices) ? ' (found "choices" — rename to "options")' : "";
        issues.push({ path: `${base}.options`, message: `choice block requires a non-empty options array${hint}.` });
      } else {
        opts.forEach((opt, optIdx) => {
          if (
            !opt ||
            typeof opt !== "object" ||
            typeof (opt as { value?: unknown }).value !== "string" ||
            typeof (opt as { label?: unknown }).label !== "string"
          ) {
            issues.push({
              path: `${base}.options[${optIdx}]`,
              message: 'Each choice option requires string "value" and "label" fields.',
            });
          }
        });
      }
    } else if (kind === "checklist") {
      const items = (b as { items?: unknown }).items;
      if (!Array.isArray(items) || items.length === 0) {
        issues.push({ path: `${base}.items`, message: "checklist block requires a non-empty items array." });
      } else {
        items.forEach((it, itIdx) => {
          if (
            !it ||
            typeof it !== "object" ||
            typeof (it as { id?: unknown }).id !== "string" ||
            typeof (it as { label?: unknown }).label !== "string"
          ) {
            issues.push({
              path: `${base}.items[${itIdx}]`,
              message: 'Each checklist item requires string "id" and "label" fields.',
            });
          }
        });
      }
    } else if (kind === "flow") {
      const nodes = (b as { nodes?: unknown }).nodes;
      const mermaid = (b as { mermaid?: unknown }).mermaid;
      const hasNodes = Array.isArray(nodes) && nodes.length > 0;
      const hasMermaid = typeof mermaid === "string" && mermaid.trim().length > 0;
      if (!hasNodes && !hasMermaid) {
        issues.push({
          path: `${base}`,
          message: 'flow block requires a non-empty "nodes" array and/or a "mermaid" diagram string.',
        });
      }
    } else if (kind === "diff") {
      const diff = (b as { diff?: unknown }).diff;
      if (typeof diff !== "string") {
        issues.push({ path: `${base}.diff`, message: "diff block requires a string diff." });
      }
    } else if (kind === "code") {
      const code = (b as { code?: unknown }).code;
      if (typeof code !== "string") {
        issues.push({ path: `${base}.code`, message: "code block requires a string code." });
      }
    } else if (kind === "table") {
      const cols = (b as { columns?: unknown }).columns;
      const rows = (b as { rows?: unknown }).rows;
      if (!Array.isArray(cols) || !Array.isArray(rows)) {
        issues.push({ path: `${base}`, message: "table block requires columns and rows arrays." });
      }
    } else if (kind === "metrics") {
      const items = (b as { items?: unknown }).items;
      if (!Array.isArray(items) || items.length === 0) {
        issues.push({ path: `${base}.items`, message: "metrics block requires a non-empty items array." });
      }
    } else if (kind === "compare") {
      const cols = (b as { columns?: unknown }).columns;
      if (!Array.isArray(cols) || cols.length === 0) {
        issues.push({ path: `${base}.columns`, message: "compare block requires a non-empty columns array." });
      }
    }
  });

  return { ok: issues.length === 0, issues, blockCount: blocks.length };
}
