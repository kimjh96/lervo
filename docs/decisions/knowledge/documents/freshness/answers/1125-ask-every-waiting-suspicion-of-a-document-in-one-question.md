# ADR-1125: Ask every waiting suspicion of a document in one question

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0940](../0940-keep-a-settled-suspicion-settled-when-its-set-is-dropped.md) (when a newer entry covers an open one), [ADR-1117](1117-read-the-views-settled-answers-from-its-checkouts-history.md) (what an answer keeps, and its limit on several suspicions), [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (decisions 2 and 11: a joined question makes way for a smaller one before its evidence is read a second time)
Amended by: [ADR-1134](1134-ask-about-a-large-folder-by-the-list-of-its-changes.md) (decision 8: what is left out is a reason, and the smaller question is asked in the same cycle), [ADR-1137](1137-let-an-agent-answer-what-the-background-asks.md) (decision 1: reading the queue does not stop at an entry whose every reason is answered), [ADR-1164](1164-begin-only-a-document-question-that-its-turns-can-finish.md) (decision 8: no bound on the given-up questions)
Related: [ADR-0716](../0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (the queue), [ADR-1064](../1064-let-an-agents-confirmation-answer-the-background.md) (each reason is answered alone), [ADR-1066](../1066-ask-about-a-document-that-states-a-removed-code-name.md) (names an answer carries on)

## Context

Each change that touches what a document names records a suspicion of its own. The queue gave the freshness stage one suspicion per document: the newest entry that decides it. An older one with another reason was not asked, not counted, and not shown. When the newest was answered, or an answered one was recorded again, the older one stayed behind it.

A read-only count on 2026-12-30 in four store views shows how often documents have more than one:

| View  | Documents with an open suspicion | With more than one | The newest names every reason | Most on one document |
| ----- | -------------------------------- | ------------------ | ----------------------------- | -------------------- |
| lervo | 68                               | 37                 | 8                             | 69                   |
| flemo | 14                               | 6                  | 0                             | 4                    |
| axli  | 2                                | 1                  | 0                             | 6                    |
| argo  | 19                               | 10                 | 4                             | 3                    |

So 42 of these 103 documents had a reason that nobody would have asked about. The count leaves out the kept answers, so it is an upper bound.

Two more places relied on one suspicion per document. The store of answers keeps one assessment per document, so the answer to a second question would delete the answer to the first, which would then be open again. And retention took an older open entry for covered as soon as a newer entry decided the document, so past 512 sets it could drop an open question without counting it.

A first version of this decision joined by size alone. Evidence is refused for other reasons too, and one refused path keeps the whole question from being sent (ADR-1070). Its review showed what follows: a document whose older change is in `src/api-token.ts`, in `logs/run.ts`, or in a folder of 300 files was never asked about its newer, ordinary change, while the code before asked it. None of the 54 documents above was in this state, but nothing kept the next one out of it.

## Decision

1. **The queue returns every suspicion that waits.** For each document it reads from the newest entry back and stops behind the first one that settles the document: an update, a confirmation, or a turn that still has it open. Entries of one time, one for each checkout of a turn, do not hide each other. The list an agent sees keeps one entry per document.
2. **Each one is closed by itself.** A suspicion is closed when the document was edited after it was raised, or when a kept answer covers it. Two Git processes look up the revisions of all waiting suspicions.
3. **The open ones become one question.** It holds every reason once, starts before the oldest change, and is as new as the newest suspicion in it. A single open suspicion is asked unchanged, so its finding keeps its digest.
4. **A question stays small enough to be sent.** The changes joined in one question are at most 64 KiB, and its reasons at most 256. When not everything fits, suspicions are taken newest first while they fit, and the others wait for the next question. When nothing fits since the oldest change, the newer half is tried, then the half of that, down to the newest alone.
5. **An answer carries the earlier ones on.** An assessment keeps the questions that earlier answers for the same document bytes answered, in the additive field `answeredQuestions`. Of a question the new answer covers too, only the time and the finding's digest stay. At most 64 questions with 256 reasons are kept; past that the oldest go.
6. **Retention covers an open entry only by its reasons.** An older open entry is covered when a newer one settles the document, or when newer open ones ask all that it asks. A newer open entry does not cover one that settled the document, because the queue reads on behind it. Any other older open entry that is dropped is counted.
7. **A given-up question opens again for new content.** The recovery key of a finding includes `namedObjects` (ADR-1117), so evidence that could not be collected is tried again when what a reason names holds other content.
8. **A question given up makes way for a smaller one.** What can be asked is not predicted; the evidence stage's own record says it. When the evidence of a question was read to its end and is not whole, the next observation leaves out the suspicions that name a path in the recorded gaps. When no gap names a path, or every suspicion names one, it tries the newer half. A suspicion that cannot be asked alone is left out together with those that name the same paths, and the others start over. What is left out stays open and visible, and is asked when the others are answered. When no part can be asked, the whole question stands, as before. A gap that no suspicion names, such as a broken link, stands in every part, so nothing is split for it. One observation went past at most 16 given-up questions of a document, until [ADR-1164](1164-begin-only-a-document-question-that-its-turns-can-finish.md) took that bound away.

`packages/repository-knowledge/src/document-freshness-suspicion-queue.ts` owns which suspicions wait, `packages/repository-knowledge/src/document-freshness-joined-suspicion.ts` which are open and what one question joins, `packages/repository-knowledge/src/document-freshness-askable-question.ts` which part of them is asked, `packages/repository-knowledge/src/document-freshness-assessment.ts` what an answer covers and carries, and `packages/repository-knowledge/src/document-freshness-suspicion-retention.ts` what may be dropped. `packages/repository-knowledge/src/document-freshness-finding.ts` maps the joined suspicion to the finding as before. `packages/repository-knowledge-runtime/src/freshness-assessment.ts` writes the carried questions, and `packages/repository-knowledge-runtime/src/freshness-finding-work.ts` builds the recovery key. `packages/repository-knowledge-runtime/src/freshness-given-up-questions.ts` reads from the kept recoveries which questions were given up, `packages/repository-knowledge-runtime/src/freshness-cycle-observation.ts` keeps the replaced ones, and `packages/repository-knowledge-runtime/src/freshness-evidence-recovery.ts` counts them for `packages/repository-knowledge-runtime/src/freshness-review.ts`.

## States, privacy, and failure meaning

`answeredQuestions` holds what `question` in the dependency witness holds: repository paths, reasons, times, and digests, and no document text. It is in the same private state and in the receipt. A kept file in which it is malformed is not read, like any other malformed answer. An older version ignores the field and drops it with its next answer.

The recovery record of a question that a smaller one replaced stays, with the additive field `narrowed: true`; without the record the same question would be raised again. It counts neither as pending nor as exhausted. `lervo knowledge freshness status` shows how many there are in the line `asked in part`, and as `technicalRecovery.narrowed`. The field holds no path or text. An older version ignores it and shows the record as pending until its next cycle drops it.

A revision that Git no longer holds is no failure, because the commits of a store view can be pruned. Without the earlier document the settled hash decides, and without one the suspicion stays open. Without its base a suspicion is joined, and the question starts at the oldest base that is left. When Git cannot answer at all, the observation fails and the stage reports `unavailable`, so nothing is taken for settled. A joined change of more than 64 MiB is not read; it does not fit.

## Alternatives rejected

- **Ask one question after another, oldest first.** On the views above it is one question for each open suspicion with a reason of its own: 187 in lervo and flemo on 2026-12-29, against 34 joined, at about 20,000 tokens each and 150,000 a day.
- **Join without a bound.** On 2026-12-29 three documents would have needed 229,965 to 640,442 bytes of change. Evidence that is cut is not sent, so a document whose newest question can be asked today would not be asked at all.
- **Leave out what the evidence stage would refuse, by its rules, before joining.** Each rule would stand in two places, and a new one would block documents again until someone copied it.
- **Ask with the evidence that was gathered, and name what is missing.** The answer would close a suspicion whose change nobody read (ADR-1070).
- **Only show the hidden ones.** Nobody would answer them.

## Limits

- A newer suspicion with the same reasons answers an older one, as under ADR-1117, although its evidence starts at its own base when the older one did not fit.
- A joined question is another finding than each of its parts. When one of the parts is recorded again with a later time and was never asked alone, it is asked once more.
- When a new suspicion comes while a joined question waits for its review, the finding changes and the review does not settle it, as a newer suspicion did before.
- What fits is measured as the bytes of the diff. The evidence has a bound of its own for each path, so a joined question can still need pages (ADR-0754).
- Each smaller question costs one more cycle, without a provider call, before it is asked. A question whose last read used the document's turn (ADR-1070) waits for the next one.
- A given-up question is not read a second time when a smaller one can take its place, so a failure that would have passed also splits it. The parts are then asked one after the other.
- When a new suspicion comes, the whole question is another one and is given up once more before a part is asked.
- Until ADR-1164 the whole question stood past 16 given-up questions of one document, and what could be asked waited until the document or its suspicions changed. No number of them holds back the others now (ADR-1164, decision 6).
- Suspicions that were dropped before this decision do not come back.
- How many stale documents the joined questions find, and how many tokens a day they use, is not known until an installed release is measured.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-settled-answers.test.ts`: two waiting suspicions are asked in one question; one that waits behind an answered one recorded again is shown and asked; after each answer nothing is open and nothing is asked twice.
- `packages/repository-knowledge/test/document-freshness-joined-suspicion.test.ts`: a single suspicion is unchanged; bases, times, and reasons of a joined one; a change too large to join; a directory, a space, and other scripts in a path; a later base; the bound on reasons; a base that is gone and a Git that fails; closing each by itself.
- `packages/repository-knowledge/test/document-freshness-question.test.ts`: what an answer carries on and the bound.
- `packages/repository-knowledge/test/document-freshness-suspicion-queue.test.ts` and `packages/repository-knowledge/test/document-freshness-suspicion-retention.test.ts`: the order, the entry that ends it, and that no drop loses or reopens a question uncounted.
- `packages/repository-knowledge/test/document-freshness-askable-question.test.ts`: which part is asked by the paths of the gaps, by halves, and past one that cannot be asked alone; the whole question when no part can be asked and when no suspicion names the gap.
- `packages/repository-knowledge-runtime/test/freshness-unaskable-suspicion.test.ts`: the older change in a file whose name may hold a secret, in a name that is not read, in 300 files, and in bytes that are no text; and folders of 250 and 10 files that fit no question together. In each the newer change is asked and reviewed once, the older one stays open with its gap recorded, and the stage rests.
- `packages/repository-knowledge-runtime/test/freshness-removed-names.test.ts`: the stage runs again after a question was given up.
- `packages/repository-knowledge-runtime/test/freshness-given-up-questions.test.ts`: which kept recovery says that a question was given up, at which paths, and that one with a page left does not.
- Seven faults planted one at a time in decisions 1 to 7, and eleven in decision 8, each fail at least one of these tests.
- The built code, read-only, on the views above: of 54 documents with several open suspicions, one question names every reason for 45, some for 3, and the newest alone for 6. Closing and joining took 1.6 s in lervo for 125 queued documents and 0.3 s in flemo, at a load average of 32. A first version that called Git for each suspicion took 19.8 s in lervo.
