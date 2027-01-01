# ADR-1184: Settle stale documents one after another while a turn has calls

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1025](../1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (decision 4: one finding is admitted per reserved turn), [ADR-0909](../0909-apply-freshness-edits-in-the-store-view-beside-queued-convergence.md) (one candidate is admitted per reserved cycle, now one after another in a turn)
Amended by: [ADR-1205](../../../maintenance/admission/slot/1205-give-the-questions-of-a-document-check-a-time-of-their-own.md) (decision 4: the slot is given up only once the questions' own 10 minutes are over)
Related: [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md), [ADR-1129](../../../maintenance/admission/1129-begin-a-turn-with-the-step-that-has-waited-longest.md), [ADR-0982](../../../maintenance/admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md), [ADR-1148](1148-close-an-answered-document-question-from-its-own-receipt.md), `pli_280d6b6d`

## Context

A reserved turn may make eight provider calls (ADR-1025) and stops after one finding, though most findings need two calls. In `lervo`:

| Day (UTC)   | Checks | Checks that asked | Settled by the check | Tokens of 150,000 | Findings at the last check |
| ----------- | -----: | ----------------: | -------------------: | ----------------: | -------------------------: |
| 12-27       |     14 |                11 |                    2 |           100,708 |                        103 |
| 12-28       |     19 |                12 |                    4 |            96,364 |                         92 |
| 12-29       |      3 |                 3 |                    2 |            30,329 |                         88 |
| 12-30       |      3 |                 1 |                    1 |            16,078 |                         92 |
| 12-31 (15h) |      2 |                 1 |                    0 |             8,748 |                         65 |

Turns became rare: a busy Mac serves eight repositories in one queue. ADR-1025 counted on about 18 reserved turns a day and expected the tokens to run out first. With two or three turns, the turns run out first.

The findings of the store view were read on 12-30 at 17:24Z and on 12-31 at 15:50Z: 92 and 58. Of the 92 documents, 62 had left and 28 others had come. The check settled one in that time; how each of the others left was not traced. Of the 58, 26 take one request to ask, 10 take two to five, 7 take more, and 15 cannot be sent whole.

ADR-1025 refused more findings in a turn because "the first finding would still never settle". That holds for findings that are asked side by side. It does not hold when the next one starts only after the first is done.

## Decision

1. **A reserved turn starts the next finding once the one before needs nothing more.** Each cycle still admits one. A review that is due comes before any new finding, so the calls settle some instead of starting many. A turn that begins with a review an earlier turn left goes on in the same way.
2. **It starts one only when the calls left could settle the smallest finding**, one call to ask and one to review or cross-check. The bound of eight calls stays.
3. **All cycles of a turn work from one observation.** Reading the repository is the longest part of a turn. A finding that settled is left out of it, and a document has one place in a turn. What a request carries, and what its answer is bound to, is still read when it is asked, so a source that moved after the observation is asked about as it is then.
4. **Every existing bound holds between two findings.** The turn ends when the slot must be given up (ADR-0982), when the day cannot pay another candidate, when a call was put off, or when a cycle got nowhere.
5. **An answer that is refused without a call does not end the turn.** Its finding is done for now, and the next one gets its turn.

The judgment itself does not change: the same requests, the same model, the same review of a "no change" answer, and the same cross-check of an edit. `packages/repository-knowledge-runtime/src/freshness-reserved-turn.ts` owns what the cycles share, `packages/repository-knowledge-runtime/src/freshness-preparation.ts` when the next one starts, and `packages/repository-knowledge-runtime/src/freshness-pending-review.ts` the cycle that reviews a waiting answer. No event, state, or reason code is added. Each cycle records its own event, and the counts of the step cover all cycles of the turn.

## What this can do to the backlog

This is a reckoning, not a measurement.

- **Before:** 9 findings settled by the check in five days, about 2 a day.
- **After:** up to 4 small findings a turn. Three turns a day make 12, so the tokens decide: a small finding cost 12,000 to 18,500 tokens, and all 9 together cost 28,000 each, with the asks that settled nothing. A day of 150,000 pays for 5 to 8.
- **If findings leave and come as they did on the last day** (62 and 28), the 58 are near zero within two days, with or without this change.
- **If as many leave as come without the check**, as from 12-27 to 12-30, the check alone clears 58 in 7 to 12 days instead of 29. Large documents take longer.
- **The check alone does not keep up with what is new.** 28 documents a day would take 340,000 to 780,000 tokens. The daily budget is the next limit, and this decision does not raise it.

## Alternatives

- **Admit several findings side by side.** The refusal of ADR-1025 stands: the calls would run out before the reviews.
- **Reserve turns more often.** Each needs its own observation and its own wait for the slot, and convergence would get fewer.
- **Take small findings first.** More would settle, and large documents would wait longest, which ADR-1070 ended.
- **Raise the daily token budget now.** Today's is not used up in `lervo`. Whether it pays is for the installed count.

## Consequences

- A reserved turn can hold the slot longer, up to the bounds of ADR-0982. In five turns of 12-30 and 12-31 the step took 178 to 1,195 seconds. The two over ten minutes would have started no second finding while another repository waited.
- `lervo` can spend its whole daily budget. `argo` came close with one finding a turn: 120,039 tokens on 12-30 for 4 findings.
- The summary of the state counts what was open when the last cycle began, so it includes the finding that cycle settled.

## Verification

`packages/repository-knowledge-runtime/test/freshness-preparation.test.ts`:

- Three findings settle in one turn with six calls and one observation, for edits and for "no change", and both calls about a document come before the next document.
- With three calls the turn settles one finding and does not start the second.
- It starts none when it must give way, when a call was put off, or when the day cannot pay.
- It goes on after an answer that was refused without a call, and after a review that an earlier turn left.
- A source that changes after the observation is asked about with its new content.

Not shown: how many findings an installed turn settles, and whether the backlog falls. After one installed day the counts of the table above are read again, with the tokens, the share of answers that a cross-check refused, and each repository's wait for the slot.
