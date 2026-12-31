# ADR-1145: Show a report after a held answer and fold only one-line messages

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0985](../../../knowledge/store/turn-judgment/0985-mark-the-answer-a-hook-held-and-ask-for-one-closing-line.md) (the interface folds every word between the mark and the turn's end), [ADE design patterns](../../../../specifications/execution/product-surfaces/ade-design-patterns.md) ("Words after a held answer")
Related: pli_abc88b8b118e6339d6174d06, pli_834204cc4744d8b669712d80

## Context

ADR-0985 asks a held turn to end with one short line, and the interface folds everything the agent says after the held answer behind one quiet line. Agents also write reports there: a check ended, or something the answer said was wrong. Those folded too, so the conversation ended on the older answer.

The rows the installed app stores since 2026-12-28T18:40Z, read on 2026-12-30, hold 498 ended held turns with 1,172 messages after the answer:

| Messages after the answer | Count | Length                                     | Place in the turn |
| ------------------------- | ----- | ------------------------------------------ | ----------------- |
| One line                  | 1,159 | median 58, p95 139, longest 269 characters | any               |
| Several lines             | 13    | all over 260 characters                    | the last message  |

Of the 406 turns ended by 2026-12-30T05:40Z, 11 had a message over 260 characters. All 11 were read: each is newer than the answer, and 2 take back what the answer asked of the owner.

## Decision

- **A message of one line folds; a message of several lines shows.** A line is a line break in the message's own text, once blank ends are trimmed. The answer is then the same in every window, live and after a restart.
- **The quiet line counts only what folds**, and messages after a report fold behind a new line below it.
- **An exact repeat of the held answer folds**, however many lines it has, so the answer shows once.
- **A line still being written has no row.** Whether it folds is not known until it ends or a second line begins, so a row or a count before that could be taken back. A message that shows never folds again.
- **A message that so far says only what a held answer begins with has no row either** (amended 2026-12-31, pli_161f699e). It may turn out to be that answer again, which folds. It gets its row at the first letter that differs, or when it ends as something else. Before this, a repeat of several lines showed from its second line on and stayed, because a message that shows never folds, so the answer stood twice.
- **What a hold asks for stays.** It still asks for one short line and nothing the owner must read. This decision covers what an agent writes anyway.

## Alternatives

- **Fold by length.** The two kinds part at about 260 characters today, but any number is a guess about the next message, and one closing line already has 269.
- **Show every message after the answer.** 1,159 of 1,172 are the closing lines ADR-0985 folds.
- **Decide when the message ends.** A long report would leave the reader before the older answer and then land in one block.

## Limits

- A message of one line that says something new still folds. The quiet line opens it.
- When an earlier page brings the hold's mark while such a message is being written, the message gives up its row until it ends or says something else.
- A long report that begins word for word as the held answer shows only from where the two differ, with all it says by then. None of the 16 messages of several lines after a held answer in 613 stored conversations repeats the answer (read 2026-12-31), so how often this happens is not known beyond that.

## Verification

`apps/ade/test/held-words.test.ts` holds each rule, and `apps/ade/scripts/held-answer-checks.mjs`, which `check-main-area.mjs` runs, holds them in WebKit in light and dark.
