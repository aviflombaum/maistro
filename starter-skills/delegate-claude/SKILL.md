---
name: delegate-claude
license: MIT
description: Delegate design reviews, UX polish and focused implementation to Claude Code using the local claude CLI and subscription login. Use for explicit delegation or a second opinion.
---

# Delegate to Claude Code

## Model selection

Default to the latest Opus with the `opus` alias. Use Fable, Sonnet or Haiku only when explicitly requested. Resolve the requested family using the installed CLI and account. Honor an explicit model ID. Keep OAuth enabled and omit `--bare`. Use `--effort` only when supported. Inspect the final JSON and `modelUsage` for model IDs, distinguishing secondary calls from the main response.

These defaults apply to named delegation. Internal lightweight worker guidance is independent. Report requested and observed models separately. If the CLI falls back, flag the mismatch before relying on the result. If metadata is missing, report the actual model as unverified. Never silently substitute an unavailable family.

## Scope and routing

Set `caller` to the actual originating harness slug (`claude`, `codex` or `agy`). Set `prompt` to a self-contained task naming the working directory, allowed edits, tests and boundaries. For concurrent edits use an isolated worktree. Use the local subscription login. Never disclose credentials. Require the delegate to stop and return questions on ambiguity or risk. No external writes, deployments or destructive actions without explicit approval.

Run the block in a subshell with `action` set to `review`, `edit` or `resume`. For a follow-up, set `session` to the original ID. Skip delegation if the caller or any earlier participant is the target. Use a fresh shell and set `model` according to the policy above. Preserve the model selection when resuming.

```sh
case "${caller:?set the originating harness}" in claude|codex|agy) ;; *) exit 1 ;; esac
case ",${AGENT_DELEGATION_CHAIN:-},$caller," in *,claude,*) exit 1 ;; esac

case "${action:-review}" in
review)
  env -u ANTHROPIC_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}$caller" claude -p --model "${model:-opus}" --permission-mode plan --output-format json "${prompt:?provide task}" ;;

edit)
  env -u ANTHROPIC_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}$caller" claude -p --model "${model:-opus}" --permission-mode acceptEdits --output-format json "${prompt:?provide task}" ;;

resume)
  env -u ANTHROPIC_API_KEY AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}$caller" claude -p --resume "${session:?provide session ID}" --model "${model:-opus}" --output-format json "${prompt:?provide task}" ;;
*) exit 1 ;;
esac
```

If the delegate asks a question, relay it and resume with the answer. Review changed files and test results before reporting completion. Include the session ID for follow-up.
