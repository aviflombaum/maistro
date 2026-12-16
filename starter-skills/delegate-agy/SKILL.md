---
name: delegate-agy
license: MIT
description: Delegate wide-context reviews, research sweeps and focused implementation to Antigravity using the local agy CLI and subscription login. Use for explicit delegation or a second opinion.
---

# Delegate to Antigravity

## Model selection

Run `agy models` and choose the latest available flagship Gemini model for this account. Prefer its high reasoning setting for architecture and debugging. Honor explicit family, model and effort requests. Pass the exact listed ID with `--model`. Inspect the returned JSON or conversation metadata for the actual model and conversation ID. Use `--print-timeout` when a time limit is needed.

These defaults apply to named delegation. Internal lightweight worker guidance is independent. Report requested and observed models separately. If the CLI falls back, flag the mismatch before relying on the result. If metadata is missing, report the actual model as unverified. Never silently substitute an unavailable family.

## Scope and routing

Set `caller` to the actual originating harness slug (`claude`, `codex` or `agy`). Set `prompt` to a self-contained task naming the working directory, allowed edits, tests and boundaries. For concurrent edits use an isolated worktree. Use the local subscription login. Never disclose credentials. Require the delegate to stop and return questions on ambiguity or risk. No external writes, deployments or destructive actions without explicit approval.

Run the block in a subshell with `action` set to `review`, `edit` or `resume`. For a follow-up, set `session` to the original ID. Skip delegation if the caller or any earlier participant is the target. Use a fresh shell and set `model` according to the policy above. Preserve the model selection when resuming.

```sh
case "${caller:?set the originating harness}" in claude|codex|agy) ;; *) exit 1 ;; esac
case ",${AGENT_DELEGATION_CHAIN:-},$caller," in *,agy,*) exit 1 ;; esac

case "${action:-review}" in
review)
  AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}$caller" agy -p --model "${model:?select an available model}" --mode plan --output-format json "${prompt:?provide task}" ;;

edit)
  AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}$caller" agy -p --model "${model:?select an available model}" --mode accept-edits --output-format json "${prompt:?provide task}" ;;

resume)
  AGENT_DELEGATION_CHAIN="${AGENT_DELEGATION_CHAIN:+$AGENT_DELEGATION_CHAIN,}$caller" agy -p --conversation "${session:?provide session ID}" --model "${model:?select an available model}" --output-format json "${prompt:?provide task}" ;;
*) exit 1 ;;
esac
```

If the delegate asks a question, relay it and resume with the answer. Review changed files and test results before reporting completion. Include the session ID for follow-up.
