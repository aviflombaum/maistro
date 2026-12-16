---
name: delegate-codex
license: MIT
description: Delegate architecture, invariants, edge-case reviews, or focused subtasks to the local OpenAI Codex CLI (`codex exec`). Use when asking Codex for an architectural review, invariant check, or second opinion.
---

# Delegate to Codex (`codex exec`)

Delegate an architecture review, invariant/edge-case check, or focused implementation subtask to your locally installed `codex` CLI using your existing ChatGPT/Codex subscription login.

## Guardrails

1. **Prefer local subscription login:** Prefix commands with `env -u OPENAI_API_KEY` so `codex` uses your local ChatGPT/Codex auth instead of billing an API key.
2. **Prevent delegation loops:** Check `$AGENT_DELEGATION_CHAIN`. If `codex` is already present, handle the task yourself instead of recursing; otherwise append your harness name when calling `codex`.
3. **Scope & safety:** Use `-s read-only` for reviews and `--worktree` (or `-C <dir>`) when parallel edit isolation is needed. Never print or commit secrets, and instruct it to stop and return questions if anything is ambiguous or destructive.

## Commands

### Read-Only Architecture & Invariant Review

```sh
env -u OPENAI_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}maistro" \
  codex exec \
  -s read-only \
  --json \
  "<self-contained prompt with files, invariants, and edge cases to check>"
```

*(For a quick working-tree diff review, `env -u OPENAI_API_KEY codex exec review` also works.)*

### Edit / Implementation Subtask

```sh
env -u OPENAI_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}maistro" \
  codex exec \
  --dangerously-bypass-approvals-and-sandbox \
  --json \
  "<self-contained prompt with explicit scope and verification steps>"
```

### Resume a Session

Parse the thread/session ID from the JSONL output and continue:

```sh
env -u OPENAI_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}maistro" \
  codex exec resume "<session_id>" \
  "<follow-up or user answer>"
```

## Useful Flags

- `-m, --model <MODEL>` — select a specific model.
- `-C, --cd <DIR>` — set working directory.
- `--worktree` — run in an isolated git worktree for concurrent edits.
- `-o, --output-last-message <FILE>` — write the final response to a file.
