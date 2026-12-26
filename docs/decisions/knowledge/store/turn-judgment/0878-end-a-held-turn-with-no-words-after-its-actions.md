# ADR-0878: End a held turn with no words after its actions

Status: `accepted`
Decision date: 2026-12-22
Amended by: [ADR-0985](0985-mark-the-answer-a-hook-held-and-ask-for-one-closing-line.md) (the closing text asks for one short line)
Amends: [ADR-0770](0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md) (what `HELD_MESSAGE_SHOWN` asks), [ADR-0731](../../../coordination/work-records/0731-name-the-record-behind-every-next-step-at-turn-end.md) ("The hold."), [next steps](../../../../specifications/knowledge/work-records/next-steps.md), [ADE coordination](../../../../specifications/execution/product-surfaces/ade-coordination.md) ("What the agent does next")
Related: pli_e1dc60cb49ad339da9de7133, pli_f04ac257

## Context

A `Stop` hook holds a turn only after its answer is shown (ADR-0770). Every hold ends with `HELD_MESSAGE_SHOWN`, which until this change said: "end with nothing more, or with one short line on what you did." The agent then took the actions the hold named and almost always wrote that line. The line came after the answer, so it, not the answer, was the last message the owner read.

Claude Code transcripts of this repository from 2026-12-21T00:00Z, read on 2026-12-22 for pli_e1dc60cb:

| What                                                | Count       |
| --------------------------------------------------- | ----------- |
| Turns                                               | 872         |
| Held turns                                          | 182         |
| Held turns that ended with words after the hold     | 176         |
| Of them, the last words shorter than 260 characters | 132         |
| Median length of the words after the hold           | 105.5 chars |
| Median length of the answer the hold followed       | 974 chars   |

An independent count for the review of this change, on a different window of the same transcripts, found 96 held turns in 320, all 96 with words after the hold. The two counts differ in window and turn split; both show that nearly every held turn ended with words after the hold.

The `Stop hook feedback` lines are meta lines of the transcript, so the ADE hides the hold and shows the short line as the turn's last message. In the axli lead conversation the product owner counted 94 of 139 owner messages that came after a hold, 71 of them after a last message shorter than 260 characters.

The cause: the closing text of every hold allowed one more line after the actions, and that line became the last message, below the answer.

## Decision

`HELD_MESSAGE_SHOWN` says that the answer is shown and stays the last message the owner and the team read, that work handed over now carries it, and that the agent takes the actions the hold names and then ends without any more words, because a line after the actions would become the last message, below the answer. It allows no closing line.

Two hold reasons asked for words, which the closing text now forbids in the same answer. Each asks for an action instead:

- A conflict (`reconciliationMessage`) asked the agent to mention the holder with the change it needs, or to end its turn saying what waits on the paths. It now asks the agent to give the holder the change with `lervo work assign`, or to put what waits on the paths on a record of its own with `lervo work assign`.
- A check Lervo could not finish (`unverifiedReconciliationMessage`) asked the agent to end its turn saying that uncommitted work waits on the check, and to name its files. It now asks the agent to put that work on a record of its own that names its files and the check it waits on.

A record keeps what waits where the team and the next turn find it, and a line below the answer did not. `joinStopBlocks` still says the closing text once at the end, and a call still carries the turn's earlier answer ends and `@` messages (`callWords`, ADR-0731), so the agent called after a hold gets the answer with or without a closing line.

`apps/cli/test/stop-hold-contract.test.ts` checks that the closing text allows no closing line and says that the answer stays last, and that no hold source asks for words after the actions: to end the turn saying something, to mention an agent, or to add a short line or a brief sentence.

## Consequences

- A held turn that follows the text ends on its answer, so the owner reads the answer last.
- No model call is added: the hold is the same hold with different words.
- A model that still writes a line after the hold leaves that line last. One installed day measures how many held turns still end with words after the hold, against 176 of 182 before. If many still do, the next step is in the ADE, which can show the answer above words written after a hold; that is not decided here.
