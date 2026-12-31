# ADR-0827: Print nothing when a hook has no answer

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0635](0635-never-block-a-prompt-over-hook-input-lervo-cannot-read.md) (what rejected ingress prints), [ADR-0799](0799-free-a-served-stops-slot-while-its-turn-judgment-calls.md) and [ADR-0784](../../../knowledge/store/turn-judgment/0784-give-a-served-stop-the-launchers-answer-wait-for-its-turn-judgment.md) (what the launcher prints when it stops waiting), [Lervo ADE coordination](../../../../specifications/execution/product-surfaces/ade-coordination.md) (the claim handler's `allow`)
Amended by: [ADR-1073](../resource-limits/1073-ask-a-compaction-to-say-each-thing-once.md)
Amended by: [ADR-1128](../../../knowledge/store/delivery-evidence/1128-say-and-record-what-a-hook-could-not-finish-telling.md)
Related: [ADR-0539](0539-keep-the-terminal-hook-runtime-host-local-behind-a-tracked-launcher.md), [ADR-0822](../../../knowledge/store/0822-end-tool-answers-with-the-every-reply-rules-by-title.md)

## Context

Lervo's terminal hooks printed `{}` whenever they had nothing to tell the provider. Examples:

- the claim handler for a write it allows;
- the knowledge handler for a call with no context;
- the observing `PreToolUse` and `PostToolUse` hooks;
- a `Stop` that does not block;
- a hook whose input it could not read.

Claude Code stores a recorded output for each hook that prints anything. A `{}` answer adds a `hook_success` transcript entry of about 600 to 900 bytes, on every tool call and for every hook group that printed it. An empty answer adds none.

On 2026-12-18 a probe confirmed this. It ran one Claude Code session with two `PreToolUse` hooks on `Bash`: one printed nothing, and one printed `{}`. Over two tool calls, the transcript held two 612-byte `hook_success` entries, both from the `{}` hook. It held none for the empty hook.

Agent transcripts grow without a bound. After [ADR-0822](../../../knowledge/store/0822-end-tool-answers-with-the-every-reply-rules-by-title.md) was installed, `{}` entries were a large share of what remained. The window measured is 2026-12-17 from 11:00Z:

| Transcript      | Bytes since 11:00Z | `{}` entries | Their bytes | Share |
| --------------- | ------------------ | ------------ | ----------- | ----- |
| Juno `a9866d9d` | 17,612,077 B       | 908          | 721,775 B   | 4.10% |
| Noel `d6a5cde8` | 16,622,868 B       | 761          | 645,036 B   | 3.88% |

Over the whole of Juno's 706 MB transcript, `{}` entries totaled about 19.9 MB:

- 18,300 claim answers;
- 4,157 knowledge answers with no context;
- 2,377 observing answers;
- 998 `Stop` answers.

Every provider already reads an empty answer with exit 0 as "go on". The launcher of [ADR-0539](0539-keep-the-terminal-hook-runtime-host-local-behind-a-tracked-launcher.md) answers that way when Lervo is not installed.

## Decision

- **No answer is an empty answer.** A hook with no decision and no context prints nothing and exits 0.
- **The value is named once.** `HOOK_NO_ANSWER` in `packages/adapter-contract` is that answer. Every hook path that had printed `{}` uses it:
  - the claim handler's allow and its missing provider reading;
  - the knowledge, every-reply, heavy-check, session-start, and rule-part handlers with nothing to give;
  - the observing and turnless hooks, and the pre-compact checkpoint;
  - a `Stop` that does not block;
  - the context server's answer for a failed run;
  - a hook that failed before it answered, other than a claim.
- **The launcher.** The tracked launcher cannot import packages. When a served answer carries no output, as when it stops waiting, it prints the same empty answer.
- **What does not change:**
  - every answer that carries a decision or context;
  - a claim that fails, which is still refused as unverified ([ADR-0652](0652-refuse-a-write-lervo-could-not-check.md));
  - exit codes;
  - what Lervo records about each hook. Lervo times hooks by its own stage observations, not by provider transcript entries.

## Rejected alternatives

- **One no-answer value for each provider.** Both providers read an empty answer the same way. A port for a variation that does not exist would add code with no use.
- **Print `{}` only from some hooks.** Each `{}` costs one transcript entry, whichever hook prints it. One rule for every hook keeps a single authority.

## Consequences

- **Transcript growth.** Each tool call that no hook answers adds no `hook_success` entry. Measured above, this removes about 4% of transcript bytes.
- **Test reading.** Tests read an empty answer as no answer. They no longer parse it as an empty JSON object.

## Verification

- Hook tests check an empty answer where they had checked `{}`. Examples are `apps/cli/test/claim-decision.test.ts`, `branch-claim.test.ts`, `conversation-reconciliation.test.ts`, and `terminal-hook-failure-reasons.test.ts`.
- **After release and install.** Count `hook_success` entries whose recorded output is `{}` in transcripts written by the installed build. Count them per 1,000 tool calls, beside the shares above. The expected count is 0.
