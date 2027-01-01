# ADR-1205: Give the questions of a document check a time of their own

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0982](../0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (a document check that ended its reading may start provider calls and findings past the 10 and the 20 minutes), [ADR-1184](../../../documents/freshness/answers/1184-settle-stale-documents-one-after-another-while-a-turn-has-calls.md) (decision 4: the slot is given up between two findings only once that time is over), [ADR-1025](../../../documents/freshness/1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (the bound of ADR-0982 on a reserved turn: its questions get a time that starts when the reading ends), [ADR-1028](../1028-let-a-convergence-round-finish-past-the-share-of-the-slot.md) (every other step asks for the share: a reserved document check that ended its reading does not, for its own time)
Related: [ADR-1173](../../cycle-observation/1173-keep-what-a-document-check-read-when-its-turn-ends.md) (the reading), [ADR-1070](../../../documents/freshness/1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (a finding that asks nothing)
Work record: `pli_ae480998`

## Context

The reserved document check first reads the repository, and then asks a provider about what it found. Both spend one time: that of ADR-0982, counted from the cycle's admission. After 10 minutes the turn starts no next finding, and after 20 it starts no provider call, while another repository waits. On this Mac one almost always does.

On a busy Mac the reading alone outlasts both. The check of `lervo` that ended on 2027-01-01 at 05:28Z took 3,667 seconds, 2,937 of them to read, and its process got 101 seconds of CPU time. The load was 66. It found 32 documents, took one that could not be asked about, and ended. It could not have asked about any other: its time for calls was over before it knew what to ask.

The host log from 2026-12-29T14:00Z to 2027-01-01T07:10Z has 77 reserved checks, of all repositories:

| Length of the step | Checks | Cut before the end | Ended with findings | Of those, gave an answer |
| ------------------ | -----: | -----------------: | ------------------: | -----------------------: |
| under 10 minutes   |     60 |                  0 |                  45 |                       26 |
| 10 to 20 minutes   |     13 |                  4 |                   9 |                        2 |
| over 20 minutes    |      4 |                  1 |                   3 |                        0 |

Thirteen of the 17 long checks were of `lervo` and `axli`, the two largest repositories. Five of them were cut, and none of the other eight gave an answer. So the repositories with the most to read paid for the reading and got nothing.

## Decision

1. **A document check that ended its reading has 10 minutes to ask.** They count from the end of the reading, whatever it took. In them the turn starts findings and provider calls although another repository waits.
2. **The time ends with the check.** A check that has nothing more to ask, no calls, or no tokens left ends at once, as before. The cycle then gives way before its next step.
3. **An upgrade is still given way to at once**, in that time too.
4. **The reading keeps its bound.** A scan that reaches the 20 minutes is abandoned, and the next check goes on from it (ADR-1173).
5. **The findings are ordered with one Git process.** Each cycle of a turn compared every found document with its committed bytes through a Git process of its own. In the check above that took 227 seconds for 32 documents, and every further finding would pay it again, out of the 10 minutes. On the same view at a load of 20 and the low priority the resident runs in, 32 documents took 1.5 to 2.3 seconds before and 0.03 to 0.16 after, in three runs each. Since one process now answers for all of them, its failure is told apart from a document that is being edited: the check then ends as `unavailable` with the reason `freshness_committed_documents_unread`, writes neither a summary nor its fence, and the next one looks again. A failure after an earlier finding of the turn settled, or while a smaller question is prepared, ends the turn with the same reason in `deferred`.

`packages/repository-knowledge-runtime/src/full-cycle-hold-bound.ts` owns the time, and `packages/repository-knowledge-runtime/src/freshness-preparation.ts` begins and ends it. No event or state is new. `freshness_committed_documents_unread` is a new reason in a check's result; it holds no path or text.

## Alternatives

- **Raise the 10 and the 20 minutes.** Every step would hold the others up longer, and a busier Mac would pass the new bounds as well.
- **Keep what was found for the next turn.** The next turn would ask without reading again. It would also have to tell which findings still stand after the commits in between, which is most of what the reading does. It is the next step if readings keep getting cut.
- **Ask beside the cycles, without the slot** ([ADR-0962](../0962-read-the-days-ci-runs-outside-the-full-cycle.md) does so for work that only waits). An answer is applied in the knowledge store view, which the cycle owns.
- **Keep one clock, as ADR-1028 chose for convergence.** A convergence round goes on past the 10 minutes, and its stages keep what they made for a later turn. A document check keeps its readings but not what it found, so without time to ask it starts over.
- **Give the background more CPU time.** The owner's work comes first on this Mac.

## Limits

- Another repository can wait up to 10 minutes longer, plus what the finding in hand still does: its call, and the checks and writes that follow it. In the check above everything beside the reading took 731 of the 3,667 seconds. `pastBound` of the slot still counts from the admission, so such a hold reads as past its bound.
- A reading that is cut still asks nothing.
- A document that a commit changes between the reading and its question makes the answer `source_changed`, and its calls are lost. A later check asks again. How often this happens is counted with the installed day.
- A document whose name holds a control character is read by a Git process of its own, whose failure still reads as an uncommitted edit.
- The reading is not made shorter here. Its `questions` step still starts Git once or more for each document (ADR-1173).
- How many findings an installed long check settles is not known yet. After one installed day the table above is read again, with the tokens, the findings left, and how long the other repositories waited.

## Verification

- `packages/repository-knowledge-runtime/test/full-cycle-hold-bound.test.ts`: the time lasts ten minutes from the end of the reading, ends when the check says so, and never holds off an upgrade.
- `packages/repository-knowledge-runtime/test/freshness-preparation.test.ts`: another repository waited for an hour while the check read; the check still settles all three findings from that one reading, and the cycle then gives way. Without the time it settles none. When Git gives no committed bytes, no finding counts as settled or absent, and the next turn settles all three.
- `packages/repository-knowledge-runtime/test/committed-blob-hashes.test.ts` and `packages/repository-knowledge-runtime/test/freshness-narrower-question.test.ts`: an absent path, a Git that ended early, and a smaller question that waits are three answers.
- `packages/repository-knowledge-runtime/test/loop-progress.test.ts` and `packages/repository-knowledge-runtime/test/cycle-convergence-record.test.ts`: the resident hands the time to its cycle, and the cycle to the check.
