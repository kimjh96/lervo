# ADR-1168: Start a session past the transcript bound with its earlier session's context

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0821](0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md) (the new session starts with the earlier one's context, not empty), [ADR-0719](../../../knowledge/store/0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (its rule handlers also run at a `fork` start), [ADR-0854](../../../knowledge/store/turn-judgment/0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (the check of an agent's words reads a different transcript from its own first line, past the lines copied into it)
Related: [ADR-1095](1095-ask-a-compaction-for-the-state-of-the-work-and-an-index.md) (what a compaction's summary holds), [ADR-0726](../../../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (the restored working state), pli_32662e48, pli_a2d17da6

## Context

Past `HOSTED_TRANSCRIPT_BOUND_BYTES` an agent's next turn starts a new session (ADR-0821). That decision held that the new session lacks only the last compaction's summary and tail, and that the working state, records, memory, and rules make up for it. They do not.

Counted for the 24 hours from 2026-12-30T04:46:39Z, in the four replaced conversations whose earlier transcript was still on disk:

| What the next summaries still hold                                     | Replaced session | Compaction      |
| ---------------------------------------------------------------------- | ---------------- | --------------- |
| Binding words missing, or left as a bare name, three compactions later | 79 of 160        | 4 of 475        |
| Facts used later that the start gave                                   | 28.8% of 285     | 75.0% of 36,464 |

Of the 79, 30 were prohibitions, and 63 stood nowhere in what the start gave or in the owner rules. Of the 285 facts, 225 stood in the earlier session's last summary. While prohibitions were missing, one agent did what one of them forbids. How many more conversations were replaced and removed that day is not known; at least six were.

## Decision

**A session that continues another past the bound starts with the context that one ended with.**

- **How.** The launch asks the provider for a new session under the new ID with the earlier session's context. For Claude Code that is `--resume <earlier> --fork-session --session-id <new>`. The provider copies what follows the last compaction, its summary included, into the new transcript. The earlier transcript is not changed, and ADR-0821 still removes it once the new session has run.
- **A capability, not a provider name.** An adapter declares `continuesContext`, takes the start `{ kind: "continue", from }`, and refuses it with `continue_unsupported` when it does not (`packages/adapter-contract/src/hosted-session.ts`). `contextCarriable` says whether the earlier record holds a stretch short enough to copy. For Claude Code that is a compaction within the record's last 256 MiB (`packages/adapter-claude/src/hosted-session-continuation.ts`), because without one the new record would start past the bound.
- **Never silently.** When the context cannot be taken along, the session starts empty as before, and says why. `apps/cli/src/hosted-context-carry.ts` owns the codes. The launch writes `earlier_context_not_carried (<code>)` with the session and what it means on the core's log and keeps the outcome as `context` in the launch record (`apps/cli/src/hosted-launch-record.ts`), and the new session's start tells the agent.

| Code                                  | Meaning                                                     |
| ------------------------------------- | ----------------------------------------------------------- |
| `context_carry_unsupported`           | The provider starts no session from another's context       |
| `context_carry_terminal_conversation` | The conversation runs in the provider's terminal interface  |
| `context_carry_record_gone`           | The provider keeps no record of the earlier session         |
| `context_carry_record_unreadable`     | The earlier record could not be read                        |
| `context_carry_no_recent_compaction`  | No compaction stands near the record's end                  |
| `context_carry_started_empty`         | Lervo asked for the context, and the provider started empty |

- **Copied lines are not the session's own.** The copied words were read, judged, and shown when the earlier session ran. `ownLinesStart` gives the byte where a transcript's own lines start, and `apps/cli/src/transcript-own-start.ts` hands it to what reads a session's first turn, also at the next prompt when no `Stop` closed it (`apps/cli/src/terminal-prompt-turn-start.ts`): the turn judgment, the check of an agent's words, plan and instruction capture, and the conversation the app shows. A copy that does not say when its first input came has no known start. Its first turn is then unknown, never judged by the earlier session's words. A transcript that cannot be read says `transcript_own_start_unreadable (<code>)` and what that leaves unknown on the hook's error output.
- **A fork is a new start for rules.** Claude Code names the start `fork`. The rule handlers' matcher holds it, and the session's delivered set empties, so every rule comes in full once. The restored working state says that the session goes on from an earlier one (`apps/cli/src/session-resume-words.ts`).

## Consequences

- **The first request is larger, on purpose.** It holds what the earlier session's last request held, plus the start's text of about 25,000 tokens. In the four conversations that is 117,695, 155,152, 313,358, and 367,048 tokens, against 25,000 to 50,000 for an empty start. It is what resuming the earlier session would have held, and the next compaction brings it to the usual size.
- **Summaries no longer fall back at a replacement.** The first summary of eight conversations replaced empty had a median of 5,029 tokens. A summary that grows ([ADR-1095](1095-ask-a-compaction-for-the-state-of-the-work-and-an-index.md)) now keeps growing across replacements. [ADR-1201](1201-leave-a-summarys-growth-to-the-open-work-it-carries.md) leaves that growth as it is, and tried the largest context a session can start with.
- The new transcript starts at 0.5 to 3.3 MiB instead of 0.
- A path in the summary that points into the earlier session's own directory leads nowhere once that directory is removed.

Limits:

- Seen with Claude Code 2.1.358 only. `ownLinesStart` rests on the order it writes a copy in.
- A conversation in the terminal interface is not carried. There Claude Code asks whether it trusts the folder first, and a copy does not say when its first input came.
- A fork the provider refuses fails the launch with the provider's own words, and the next launch tries it again.
- The loss was counted in four conversations. What the change gives back is counted again on the installed build, by the same method.

## Verification

- `packages/adapter-contract/test/hosted-session.test.ts`: every adapter continues or refuses as it declares.
- `packages/adapter-claude/test/hosted-session-continuation.test.ts`: a compaction near the end, far from it, quoted in text, and an unreadable record; the own start of a copy, of a copy without an input time, and of a plain transcript; no copied line in the shown conversation.
- `apps/cli/test/hosted-session-rotation.test.ts` and `apps/cli/test/workspace-start-command.test.ts`: the plan and launch of a continued session, and each reason it starts empty.
- `apps/cli/test/transcript-own-start.test.ts`, `apps/cli/test/turn-texts-at-stop.test.ts`, `apps/cli/test/turn-judgment-stop.test.ts` (with `apps/cli/test/turn-judgment-fixture.ts`), and `apps/cli/test/rule-line-check.test.ts`: the first turn starts at its own words, and copied words are neither judged nor counted as missed.
- `apps/cli/test/terminal-session-start.test.ts`: a start without the context says so with its code.
- On this Mac, a real fork of a 260 MiB transcript with the built CLI's launch and hooks: the check of the record took 42 ms, the new transcript began at 1.25 MiB, and the first answer named three prohibitions that only the earlier session held.
- On the installed build: the table above, counted again for conversations replaced after the installation.
