# ADR-1117: Read the view's settled answers from its checkout's history

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0494](../../../maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md) (which history proves a no-change assessment), [ADR-1064](../1064-let-an-agents-confirmation-answer-the-background.md) (one more value of `answers`)
Amended by: [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (what an answer keeps, and several suspicions of one document), [ADR-1148](1148-close-an-answered-document-question-from-its-own-receipt.md) (an answered finding is closed from its receipt)
Related: [ADR-0687](../../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-1066](../1066-ask-about-a-document-that-states-a-removed-code-name.md), [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md)

## Context

The freshness stage asks whether a suspect document is still right. When the answer is "no change needed" and an independent review agrees, the answer is kept and the question is settled. A kept answer counts only while its receipt and its recorded event prove it.

Under store authority the stage runs in the checkout's knowledge store view. A view holds files. What runs there is recorded in the checkout's event store. The reader of kept answers looked for the event in the view itself, found no history, and reported no answers.

So no settled answer of the background ever settled a question in a view, and nothing said so. Each new answer also replaced the kept ones, because the writer keeps only what the reader proves. On 2026-12-29 the views of `lervo`, `axli`, and `argo` each held one kept answer, and the reader returned none of them.

Of the 32 questions these repositories asked from 2026-12-27 on, 9 already had a settled answer for the same finding and the same document bytes: 7 of 12 in `lervo`, 2 of 10 in `axli`, and none of 10 in `argo`. One document in `lervo` was asked 8 times.

The tests did not show it. Their fixture kept the event history inside the view, which the product never does.

## Decision

1. **The checkout's history proves what a view settled.** The reader resolves the view to its checkout and looks up the event and the receipt there. Any other root is its own history.
2. **Unread is not none.** When the kept answers, their history, or one receipt cannot be read, the stage reports `own_answers_unreadable` and the observation is incomplete. A finding that is missing from it is not taken as resolved. The staleness report of a lint keeps the same difference, also when Git could not say which files of the working tree changed: the lint warns with `document_settled_answers_unreadable` and the code of why, its findings may then name settled documents, and neither the report nor the lifecycle record nor a knowledge lifecycle inspection ([ADR-0923](../../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md)) is recorded from it.
3. **An unproven answer is not deleted for want of its history.** While the history cannot be read, a new answer is added beside the kept ones. Each is proven again when it is read. A file of kept answers that could not be read is no empty one: it is not replaced, and no review is asked meanwhile, because its answer could not be kept (`freshness_settled_answers_unreadable`). A file that was read and is damaged, if only in one record, is only a projection that was lost: the newest proven answer of each document is read from the recorded events and their receipts, and the next kept answer writes the file again.
4. **An answer closes only its question.** The answer keeps the question in its dependency witness: when the suspicion was raised, and each reason with its target. It settles a suspicion of the same document bytes that was raised no later and for no other reason. One raised while the answer waited for its review is asked by itself, unless it is the very finding the answer was given to: the answer also keeps that finding's digest, which covers the document bytes, the base, the reasons, and what they are about, and not the time. A changed path is covered by its bytes before and after the change. A reason that names a document without a path change, as `linked_document_suspect`, `amended`, `superseded_in_part`, and `target_superseded` do, is covered by the objects the change left at the paths it names (`namedObjects`), so the same reason about other content is another question and is asked. Admission does not ask a finding with the same digest again, so without this rule the same question recorded again would stay open, neither asked nor closed. Until this decision only the time of the review counted, which did no harm because no answer was read in a view.
5. **The place of a view belongs to the knowledge package.** `packages/repository-knowledge/src/knowledge-store-view-location.ts` tells a view from any other root, because readers in that package need it too. A view whose registration is damaged, or names no schema version, is not taken for an ordinary root: work inside it stops with `knowledge_store_view_registration_unreadable`, and the next sync registers the view again.
6. **The test view records in its checkout**, as the product does.

`packages/repository-knowledge/src/document-freshness-assessment-store.ts` owns the reading and the keeping, and `packages/repository-knowledge/src/document-freshness-observation.ts` what an observation says about it.

## States, privacy, and failure meaning

The queue's health field `answers` has one more value, which `lervo knowledge freshness status` prints with its meaning:

| Value                    | Meaning                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `own_answers_unreadable` | The answers the stage settled could not be read. It may ask again what it has answered. |

It wins over the values of ADR-1064, because it covers every question. The value holds no path and no document text. The question in a kept answer holds repository paths, a time, and the finding's digest, as the suspicion does, in the same private state and in the receipt. A receipt that is gone, pruned, or altered proves nothing, so its answer does not count; one that could not be read is unknown. An older version that reads it prints no meaning for it.

## Alternatives rejected

- **Record the event in the view too.** One act would have two records, and a rebuilt view would lose its own.
- **Ask a smaller first question.** It would have made each repeated question cheaper and kept asking it. Measured on 2026-12-30 with a first question that asks only whether four documents still hold: it missed 1 of the 23 stale documents that the full question found, and passed 34 of 34 clean ones after two readings. Settling one document would still cost about 13,700 tokens, over the 10,000 set before the calls, because 9 of 32 went on to the full question. Without repeats the full question costs about 16,700 tokens in `axli` and 13,000 in `argo`. The 28 stale cases were labeled by one reader, and only Claude at low effort was asked.
- **Trust the kept file without its event.** ADR-0494 binds an answer to a receipt that cannot be edited by hand.

## Limits

- An answer that keeps no finding digest closes only what was raised no later. The same question recorded again after it stays open until the document or its evidence changes. Of 3,978 recorded suspicions on 2026-12-29, none was such a repeat.
- An answer from before this decision names no question and settles none. Each view holds at most one, and its document is asked about once more.
- When several suspicions of one document waited, only the newest was asked. [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) asks them together.
- A finding open for one of the reasons that name a document without a path change has another digest from this decision on. It is asked at most once more, and its earlier attempts no longer count.
- Answers that a later one replaced were not restored, although their receipts exist. Since [ADR-1148](1148-close-an-answered-document-question-from-its-own-receipt.md) an open finding whose candidate still names its receipt is closed from it.
- A question whose no-change answer the review rejects is still asked again after its hold. In `argo`, 7 of the 10 questions ended that way.
- How many questions a day this saves is not known until one day is measured on an installed build.
- A settled answer still says nothing about documents that no finding names.
- While the file of kept answers is damaged, each read goes through every recorded answer of the repository. That ends with the next kept answer. Lervo replaces the file by one rename, so this takes a damaged disk or an edit from outside.
- While the kept answers or their history stay unreadable, no knowledge lifecycle is recorded for the repository. Attention shows the code, and the resident tries again after an hour.

## Verification

- `packages/repository-knowledge/test/document-freshness-kept-answers.test.ts`: a damaged file whose history cannot be read says why, and an answer that names the dependency digest of another one proves nothing.
- `packages/repository-knowledge-runtime/test/freshness-settled-answers.test.ts`: answered documents in a view are not asked again, also after a linked file changed; a new question about one is asked, also one raised while an earlier answer waited for its review; the same question recorded again, before or after its answer, is closed and asked once; for `linked_document_suspect`, `amended`, and `target_superseded`, an amended commit with the same content is closed and one with other content is asked again; unreadable history, one unreadable receipt, and a damaged registration are reported, and nothing is deleted.
- `packages/repository-knowledge-runtime/test/freshness-settled-answers.test.ts` also: a lint names a settled document only while the history or the state of the working tree cannot be read, and says so. `packages/repository-knowledge/test/document-drift.test.ts`: neither staleness nor lifecycle is recorded then. `apps/cli/test/terminal-knowledge-lifecycle-recording.test.ts`: neither the resident nor a command records the inspection, and the next one that reads the store does.
- `packages/repository-knowledge-runtime/test/freshness-settled-answers.test.ts` also: a file that cannot be read keeps its bytes and no review is asked until it can; one cut off, and one with one altered answer, names the same settled documents, asks nothing again, and holds both answers after the next one; 4,096 kept answers are read, and a file with more is damaged.
- With the old lookup put back, the first 3 tests fail, and so do 3 older ones that passed only because of the fixture.
- `packages/repository-knowledge/test/document-freshness-question.test.ts`: which question an answer closes, which paths a reason names, and that other content there is another finding.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the status line.
- The built reader, read-only, on the three views of 2026-12-29: 0 answers before and 1 after in each.
