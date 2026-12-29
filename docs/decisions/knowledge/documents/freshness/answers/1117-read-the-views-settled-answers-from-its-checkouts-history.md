# ADR-1117: Read the view's settled answers from its checkout's history

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0494](../../../maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md) (which history proves a no-change assessment), [ADR-1064](../1064-let-an-agents-confirmation-answer-the-background.md) (one more value of `answers`)
Related: [ADR-0687](../../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-1066](../1066-ask-about-a-document-that-states-a-removed-code-name.md), [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md)

## Context

The freshness stage asks whether a suspect document is still right. When the answer is "no change needed" and an independent review agrees, the answer is kept and the question is settled. A kept answer counts only while its receipt and its recorded event prove it.

Under store authority the stage runs in the checkout's knowledge store view. A view holds files. What runs there is recorded in the checkout's event store. The reader of kept answers looked for the event in the view itself, found no history, and reported no answers.

So no settled answer of the background ever settled a question in a view, and nothing said so. Each new answer also replaced the kept ones, because the writer keeps only what the reader proves. On 2026-12-29 the views of `lervo`, `axli`, and `argo` each held one kept answer, and the reader returned none of them.

Of the 32 questions these repositories asked from 2026-12-27 on, 9 already had a settled answer for the same finding and the same document bytes: 7 of 12 in `lervo`, 2 of 10 in `axli`, and none of 10 in `argo`. One document in `lervo` was asked 8 times.

The tests did not show it. Their fixture kept the event history inside the view, which the product never does.

## Decision

1. **The checkout's history proves what a view settled.** The reader resolves the view to its checkout and looks up the event and the receipt there. Any other root is its own history.
2. **Unread is not none.** When the kept answers, their history, or one receipt cannot be read, the stage reports `own_answers_unreadable` and the observation is incomplete. A finding that is missing from it is not taken as resolved.
3. **An unproven answer is not deleted for want of its history.** While the history cannot be read, a new answer is added beside the kept ones. Each is proven again when it is read.
4. **An answer closes only its question.** The answer keeps the question in its dependency witness: when the suspicion was raised, and each reason with its target. It settles a suspicion of the same document bytes that was raised no later and for no other reason. One raised while the answer waited for its review is asked by itself, unless it is the very finding the answer was given to: the answer also keeps that finding's digest, which covers the document bytes, the base, the change, and the reasons, and not the time. Admission never asks an answered finding again, so without this rule the same question recorded again would stay open, neither asked nor closed. Until this decision only the time of the review counted, which did no harm because no answer was read in a view.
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
- **Ask a smaller first question.** It would have made each repeated question cheaper and kept asking it.
- **Trust the kept file without its event.** ADR-0494 binds an answer to a receipt that cannot be edited by hand.

## Limits

- An answer that keeps no finding digest closes only what was raised no later. The same question recorded again after it stays open until the document or its evidence changes. Of 3,978 recorded suspicions on 2026-12-29, none was such a repeat.
- An answer from before this decision names no question and settles none. Each view holds at most one, and its document is asked about once more.
- When several suspicions of one document wait, only the newest is asked, as before. An older one with another reason is not asked, and an update or an answer to the newest hides it (`pli_19db7e5379ef5e35f357c61a`). In 27 recorded answers, 1 left the target of such an older suspicion unread.
- Answers that a later one replaced are not restored, although their receipts exist. Their documents may be asked once more.
- A question whose no-change answer the review rejects is still asked again after its hold. In `argo`, 7 of the 10 questions ended that way.
- How many questions a day this saves is not known until one day is measured on an installed build.
- A settled answer still says nothing about documents that no finding names.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-settled-answers.test.ts`: answered documents in a view are not asked again, also after a linked file changed; a new question about one is asked, also one raised while an earlier answer waited for its review; the same question recorded again, before or after its answer, is closed and asked once; unreadable history, one unreadable receipt, and a damaged registration are reported, and nothing is deleted.
- With the old lookup put back, the first 3 tests fail, and so do 3 older ones that passed only because of the fixture.
- `packages/repository-knowledge/test/document-freshness-question.test.ts`: which question an answer closes.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the status line.
- The built reader, read-only, on the three views of 2026-12-29: 0 answers before and 1 after in each.
