# ADR-1181: End an overtaken document proposal with a recorded reason and carry what still merges

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1103](../../semantics/normalization/1103-let-go-of-a-splits-parts-once-its-source-is-written-whole-again.md) (withdrawing a split records why each of its proposals ended)
Related: [ADR-0687](../0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (proposals instead of repository writes), [ADR-1154](1154-hand-aged-document-proposals-to-one-agent-at-a-time.md) (who is handed a waiting proposal), [ADR-1161](../../semantics/normalization/1161-pace-normalization-by-the-proposals-agents-have-not-seen.md) (how many may wait), [ADR-0759](../../../distribution/0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md), `pli_6f44ac4e12a3800cd499b701`

## Context

Lervo fixes an outdated document in its own view of the repository and stores the fix as a proposal for the document's committed bytes. When a commit changes the document, the proposal is overtaken: its base is gone, so no agent is offered it.

- **Overtaken proposals were kept or removed without a word.** The next harvest of the same document removed the older proposal and recorded nothing. Where no harvest followed, the proposal stayed in the store and nobody looked at it again. A document returned to its base, bytes a session had declined, and a split taken back also removed proposals without an event.
- **How many.** On 2026-12-31 at about 14:15 UTC the store of the Lervo repository held 199 proposals: 132 waited, and 67 were overtaken. We merged each of the 67 with the bytes on `main`. 6 were already there. 19 merged cleanly, so their change was missing on `main` and could still be made. 42 conflicted.
- **A conflict is often no loss.** 27 of the 42 only add relations that the current header already states: two agents had written the same `Amended by` line in different words. The other 15 are 12 normalizations and 3 fixes of outdated text.
- **The status said `applied`.** `lervo knowledge freshness status` counted 148 fixes as `applied`. That is the view. How many had reached `main` was not said.

## Decision

1. **A proposal leaves the store in one of three ways.** A commit applied it, a session declined it, or Lervo ended it. An end by Lervo is `knowledge.proposal.recorded` with the state `ended` and one reason, in the version that removes the item:

   | Reason            | What it says                                                                                                                                                 |
   | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `already_held`    | The base branch has the change, as text or as the same header relations.                                                                                     |
   | `carried`         | The change goes on in a proposal for the newer bytes, which `nextProposalId` names.                                                                          |
   | `conflicts`       | It changes the same lines as the newer text, or as the proposal that waits for that text, so an agent would have to choose.                                  |
   | `declined_before` | A session declined the same bytes for the same base.                                                                                                         |
   | `returned`        | The view put the document back to its committed bytes.                                                                                                       |
   | `split_undone`    | The split it belonged to was taken back ([ADR-1103](../../semantics/normalization/1103-let-go-of-a-splits-parts-once-its-source-is-written-whole-again.md)). |

2. **What it said stays readable.** The event names the hashes of the base and of the proposed bytes. The store deletes no content, so both can be read after the end.
3. **Harvest removes no overtaken proposal.** A convergence turn judges them after the harvest. It merges the proposal with the committed bytes, or with the proposal that already waits for them. A clean merge that still changes something is carried. A conflict is `already_held` only when the proposal adds nothing but header relations, leaves the relation lines of its base as they were, and the current header states each relation it adds.
4. **The judgment waits a day.** A document's newest change on the base branch rests for 24 hours first. By then the commit gate has settled what that commit applied, with its commit and session, and a document that changes several times in a day is judged once. A proposal equal to the committed bytes is always left to the gate.
5. **One turn judges at most 20, the oldest first.** One that cannot be judged stays and is tried again. It takes one of the 20 places, so it holds back others only when 20 such are the oldest.
6. **Some are not judged.** Lervo leaves a deletion alone, because an edit since then speaks for the document. It leaves another checkout's proposal to that checkout. It leaves a proposal whose text names a document that is itself still proposed, as the source of a split does: the two end together.
7. **The status says where fixes are.** One line counts the fixes applied in Lervo's view and, apart from each other, those on the base branch, waiting for a commit, overtaken, declined, ended, and unknown. The six add up to the first. A fix is followed by its own proposal, and by the one that carries it on, because an older proposal of the same document can end beside it. A second line says when the overtaken proposals were last reviewed, how many ended and were carried, and what failed.
8. **Event schema 35 carries the end.** Schemas 1 through 34 refuse the state, its reasons, and the three fields. Below a writer of 35 the review ends nothing, because it could not say why. The other two removals still happen there, and their ends stay unknown.

## Consequences

- A carried proposal is a new proposal for new bytes. It waits, ages, and is handed over from the start, and it counts toward the 20 normalization proposals that stop more from being made.
- Proposals removed before schema 35 have no recorded end. The status counts such a fix as unknown.
- `conflicts` drops the fix, not the finding. When the document is still outdated, freshness finds it again on the newer text.
- The rollback floor becomes the first release that reads 35.

## Not covered

- A conflict in a document's text that says the same in other words, outside header relations. It ends as `conflicts`.
- How many fixes of the installed store reach `main` with this. That is known only after a release with schema 35 ran there.
- What the installed release does with the 67. The counts above come from this code reading that store without writing: 33 `already_held`, 19 `carried`, 15 `conflicts`.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-proposal-overtaken.test.ts`: each judgment of `knowledge-proposal-overtaken.ts`, the rest, the bound, schema 34, a failure, and the record of the last review (`knowledge-proposal-review-record.ts`).
- `packages/repository-knowledge-runtime/test/knowledge-store-view-harvest.test.ts` and `knowledge-store-view-split-parts.test.ts`: the reasons `returned`, `declined_before`, and `split_undone`, and an overtaken proposal kept beside a new one.
- `packages/repository-knowledge-runtime/test/freshness-fix-places.test.ts`: `freshness-fix-places.ts` counts each fix once, by its own proposal's end.
- `packages/repository-knowledge/test/document-header-links.test.ts`: when `document-header-links.ts` finds every added relation in the current header, and that a changed note on an older relation is no such case.
- `packages/event-contract/test/knowledge-store-events.test.ts`: the event's shape, and schema 34 refusing it.
