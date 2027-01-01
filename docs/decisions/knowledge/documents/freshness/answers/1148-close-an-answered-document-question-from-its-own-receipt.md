# ADR-1148: Close an answered document question from its own receipt

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1117](1117-read-the-views-settled-answers-from-its-checkouts-history.md) (its limits on answers that a later one replaced, and on a question left open after its answer)
Related: [ADR-0494](../../../maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md) (the receipt), [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (what an answer carries on)

## Context

A question that was answered with "no change needed" is remembered in two places. The candidate is `verified` and names its receipt. The kept answers hold one assessment for each document, and only they close the document's suspicion.

Admission never asks a finding again whose candidate is `verified`. So when the kept answer is gone while the candidate stands, the finding is neither asked nor closed. It stays in the list until the document or its evidence changes.

A kept answer goes in three ways: a version before ADR-1117 replaced every kept answer with each new one; a version before ADR-1125 replaced the earlier answer of the same document; and a file that is lost or cannot be parsed takes all of them.

On 2026-12-30 the views of five repositories were read. In `flemo`, 6 of 13 open findings stood this way, with candidates verified from 2026-12-26 to 2026-12-29. `lervo` had 0 of 123, `axli` 0 of 14, `argo` 0 of 30, and `shiflo` 0 of 1. All 6 receipts were still there, proven, and for the same document bytes.

## Decision

1. **The candidate's own receipt closes its finding.** After the observation and before admission, the stage looks for open findings that have a `verified` candidate for no change. It reads the receipt the candidate names, proves it as ADR-0494 does, and keeps the answer again. No provider is called.
2. **The kept answer stays the newest.** When the document has a kept answer for the same bytes, the question goes beside it in `answeredQuestions`, within the bound of ADR-1125. Otherwise the receipt's own answer is kept.
3. **An answer that nothing proves is no answer.** When the receipt or its event is gone or altered, is for other bytes, or falls past the bound, the candidate no longer keeps the finding from admission. It is asked once more, under the same turns and budget as any other.
4. **Unread is not gone.** While a receipt cannot be read, the finding stays open, nothing is asked, and the observation says `own_answers_unreadable`. While the kept answers cannot be read, this step does nothing.
5. **The event of a receipt always names the same finding.** It names the newest finding the answer holds, whichever finding is closed by it now, because one receipt has one event.
6. **A cycle that closed something is not the last one.** Another suspicion of the document may have stood behind the closed one, so the stage looks once more.

`packages/repository-knowledge-runtime/src/freshness-answered-findings.ts` owns the step. `packages/repository-knowledge-runtime/src/freshness-assessment-record.ts` keeps an answer, for this step and for the review.

No event, field, or state is new. A version before this decision reads what the step keeps.

## Alternatives rejected

- **Ask again whenever the kept answer is gone.** The six documents above would cost six questions and their reviews for answers that are still proven.
- **Let a verified candidate close its finding without the receipt.** A candidate is private state that can be edited. ADR-0494 binds an answer to its receipt.
- **Keep every answer of a document in the file.** It would not bring back what is already gone, and a lost file would still take all of them.

## Limits

- The stage rests while nothing is committed and the day is the same, so a finding is closed at the first cycle after either.
- Candidates are removed 30 days after they settle, and past the bound on their number. A finding whose candidate is gone is asked again, as before.
- A lost answer whose suspicion is not open now is not looked for.
- A question that only names a removed file, with no suspicion behind it, is not closed from its receipt. It is asked once more each time its answer is lost.
- Keeping an answer again writes `answeredQuestions` also when it is empty. The answer then differs from the one in the receipt, so a second receipt and its event are written.
- When the question goes beside an answer that is still kept, the `answeredNames` of the old receipt are not carried over.
- When the file of kept answers cannot be read, this step waits. What a new answer does to such a file is not decided here.
- How many findings an installed release closes this way is not measured yet.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-settled-answers.test.ts`: with the kept answers gone, the finding is closed without a call; an earlier answer goes back beside the kept ones, which stay as they were; a receipt that is gone is asked about once and closed; while a receipt cannot be read nothing is asked, and it is closed afterwards; a finding about a new change is still asked.
- Seven faults were planted by hand, one at a time, and each made one of these tests fail.
- The built reader, read-only, on the five views: the counts above, and all 6 receipts of `flemo` proven for the same bytes.
