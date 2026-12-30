# ADR-0985: Mark the answer a hook held and ask for one closing line

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0878](0878-end-a-held-turn-with-no-words-after-its-actions.md) (what `HELD_MESSAGE_SHOWN` asks), [next steps](../../../../specifications/knowledge/work-records/next-steps.md), [ADE core link](../../../../specifications/execution/product-surfaces/ade-core-link.md), [ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md)
Amends: [ADR-0731](../../../coordination/work-records/0731-name-the-record-behind-every-next-step-at-turn-end.md) (a hold allowed no closing line)
Amended by: [ADR-1145](../../../execution/applications/conversation-view/1145-show-a-report-after-a-held-answer-and-fold-only-one-line-messages.md) (only one-line messages fold; a report shows)
Related: [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md), pli_9c3ed3227ab8834706dfa8ed, pli_e1dc60cb49ad339da9de7133

## Context

A `Stop` hook can hold a turn only after its answer is shown. ADR-0878 asked the agent to take the actions a hold names and then end without any more words, so that the answer stays the last message. It named the measure, one installed day, and the next step if words still followed.

They still follow, in every held turn. The Claude Code transcripts of 2026-12-25 (UTC, Claude Code 2.1.354), with ADR-0878 installed:

| What                                                           | lervo     | axli        |
| -------------------------------------------------------------- | --------- | ----------- |
| Turns                                                          | 464       | 277         |
| Held turns                                                     | 94        | 86          |
| Held turns that ended with words after the answer              | 94        | 86          |
| Held turns in which Claude Code asked for visible output       | 66        | 59          |
| Held turns whose last words are shorter than 260 characters    | 67        | 49          |
| Median length of the answer / of the last words, in characters | 944 / 117 | 966 / 219.5 |

Two causes:

- **The provider does not let a held turn end without words.** When the model ends with none, Claude Code sends "Your previous response had no visible output" and calls the model again. ADR-0878's text therefore bought an extra model call in 125 of the 180 held turns and removed no closing line.
- **Lervo dropped the provider's mark of the hold.** Claude Code says which answer a hook held, in its stream and in its transcript. The adapter passed on neither, so the ADE could not tell an answer from the words after it.

The words after the answer are mostly bookkeeping, but not always: of 172 texts read, 59 were longer than 260 characters, and some of them held a new fact or a question. So they may be moved out of the way but never dropped.

## Decision

- **The adapter marks the held answer.** Its stream decoder emits the event `answer_held` right after the answer, once for each answer, however many hooks held it, and its transcript reader sets `answerHeld` on the item. The core turns both into the notice `answer_held` (`ANSWER_HELD` in `@lervo/session-host-contract`), so a rebuilt conversation holds the same marks as the live one. The mark follows any hook that held the turn, not only Lervo's. It reads no words. An adapter whose provider shows no hold emits none; Codex emits none.
- **What counts as held in Claude Code.** In the stream it is a `user` line whose `hook_feedback.event` is `Stop`. In the transcript it is a `stop_hook_summary` line with more `hookErrors` than `failedHookErrorIndexes`. Errors alone do not mean a hold, because a hook that only failed is listed among them and the turn ends all the same. When the line has errors but no list of failed ones, the outcome is unknown, and the item gets neither mark.
- **The same reading marks the turn's end.** Until now an answer whose hooks only failed was not marked as the end of its turn.
- **A session host asks for the notice.** `decoder.open` and `transcript.read` take `heldAnswers`, and a core that knows it advertises `decoder.held_answers`. The core leaves the notice out for a session host that does not ask, because an older interface would show it as a warning.
- **The closing text asks for one short line.** `HELD_MESSAGE_SHOWN` says that the shown message stays the answer, and asks the agent to take the actions and end with one short line that they are done. It says that the line stands below the answer, that nothing the owner must read belongs in it, and that a question for the owner goes to `lervo work ask --to owner`. No other hold text asks for words, as ADR-0878 decided.
- **The interface shows the answer as the turn's last message.** The words between the mark and the turn's end become one quiet row below it that opens. The mark itself shows nothing. [ADE design patterns](../../../../specifications/execution/product-surfaces/ade-design-patterns.md), "Words after a held answer", describes the row. An interface without it shows the closing line last, as before.

## Privacy and failure meaning

`answer_held` has no parameters and carries no text. A missing mark means that no hold was observed, not that none happened; the conversation then shows as it did before.

## Alternatives

- **Keep asking for no words.** The provider asks for them, at the cost of one more model call.
- **Ask for the answer again as the last message.** ADR-0770 removed that: the owner read each answer twice, and it costs the answer's tokens again.
- **Hide the words after the answer.** A third of them are longer than 260 characters, and some hold what the owner needs.
- **Recognize bookkeeping by its words or its length.** It would be a list of cases, and wrong for each new one.

## Verification

- The built transcript reader, run over the real transcripts of 2026-12-25, marked 186 held answers. An independent count of Claude Code's `hook_blocking_error` attachments, run at the same time, gave 186. Over 2026-12-24 to 2026-12-25 the two readings agreed on all 1,284 turns that recorded their hooks: 233 held and 1,051 ended, 288 of the latter with a hook that only failed.
- `hosted-answer-ends.test.ts` and `hosted-transcript.test.ts` in `packages/adapter-claude/test` cover the two readings, `core-link-decoder-open.test.ts` and `workspace-transcript-service.test.ts` in `apps/cli/test` cover who receives the notice, and `apps/ade/core-link/tests/core_link.rs` covers who asks.
- Not measured yet: the installed effect. One installed UTC day counts, by the same scripts, the held turns whose last full message is the answer, the model calls and tokens after a hold, and the hand-overs lost without a record, against the table above.

## Consequences

- A hold should cost fewer model calls, because the agent ends with a line at once. The installed day shows whether it does.
- A turn that ended while a hook only failed now has its end marked in a rebuilt conversation.
- Claude Code's fields are observed, not documented as a contract. If a later version drops them, the marks stop, and the conversation shows as it did before this decision.
