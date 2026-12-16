---
name: delegate-claude
license: MIT
description: Delegate UX, design, polish, or second-opinion reviews and focused subtasks to the local Claude Code CLI (`claude -p`). Use when asking Claude for a second opinion, UI/UX review, or design polish.
---

# Delegate to Claude Code (`claude -p`)

Delegate a UX/design review, polish pass, or second opinion to your locally installed `claude` CLI using your existing Claude subscription login.

## Guardrails

1. **Prefer local subscription login:** Prefix commands with `env -u ANTHROPIC_API_KEY` and do **not** pass `--bare` so `claude` uses your local OAuth/keychain session instead of billing an API key.
2. **Prevent delegation loops:** Check `$AGENT_DELEGATION_CHAIN`. If `claude` is already present, handle the task yourself instead of recursing; otherwise append your harness name when calling `claude`.
3. **Scope & safety:** State clearly whether `claude` is performing a read-only review or editing files in a specific directory/worktree. Never print or commit secrets, and instruct it to stop and return questions if anything is ambiguous or destructive.

## Commands

### Read-Only Second Opinion / UX & Design Review

```sh
env -u ANTHROPIC_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}maistro" \
  claude -p "<self-contained prompt with files and review focus>" \
  --permission-mode plan \
  --output-format json
```

### Edit / Implementation Subtask

```sh
env -u ANTHROPIC_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}maistro" \
  claude -p "<self-contained prompt with explicit scope and verification steps>" \
  --dangerously-skip-permissions \
  --output-format json
```

### Resume a Session

Parse `session_id` from the JSON output and continue:

```sh
env -u ANTHROPIC_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}maistro" \
  claude -p "<follow-up or user answer>" \
  --resume "<session_id>" \
  --output-format json
```

## Useful Flags

- `--model <alias>` — e.g. `opus`, `sonnet`, `haiku`.
- `--effort <low|medium|high|max>` — control reasoning depth.
- `--add-dir <path>` — grant read/write access to an additional directory.
