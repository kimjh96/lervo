# ADR-1161: Pace normalization by the proposals agents have not seen

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0958](0958-take-turns-between-canonical-assessment-and-normalization.md) (normalization no longer runs batch after batch to the last document, and documents that change often come first), [ADR-0992](0992-let-the-next-obligation-review-a-finished-batch.md) (a handed-over batch waits too), [ADR-0920](../0920-let-normalization-pass-a-batch-it-cannot-apply.md) (the cursor only orders documents that equally many recent commits changed, and puts its own document last)
Related: [ADR-1154](../../store/delivery-evidence/1154-hand-aged-document-proposals-to-one-agent-at-a-time.md)

## Context

Under `store` authority a normalized document becomes a proposal, and an agent applies or declines it. Normalization never asked whether anyone had seen the earlier ones. In the `lervo` repository, from 2026-12-24 to 2026-12-30:

| Figure                                          | Count          |
| ----------------------------------------------- | -------------- |
| Calls that made a normalization, and tokens     | 131, 1,813,906 |
| Calls that reviewed one, and tokens             | 98, 13,669,073 |
| Normalization proposals made                    | 236            |
| Of those, applied, declined                     | 19, 14         |
| Of those, shown to a session and still open     | 45             |
| Of those, shown to nobody                       | 158            |
| Documents that still waited for normalization   | 1,393          |
| Proposals judged by their text                  | 165            |
| Of those, with the same words in the same order | 14             |

A proposal is shown to a session whose change touches its document. Any other waits 7 days and is then handed to one agent. Making more did not get more applied; it made older ones.

The owner's product owner decided on 2026-12-31 to slow normalization down, not to stop it: it improves the documents agents read, and the proposals already made are kept.

## Decision

1. **Normalization makes no more while 20 of its proposals wait unshown.** The limit is `MAXIMUM_UNSHOWN_NORMALIZATION_PROPOSALS`. Agents applied 19 in the week above, and a proposal nobody's change touches waits a week, so 20 keeps about a week of their work ready. A larger limit only makes proposals that wait longer.
2. **Only a proposal that was never shown at its present content counts.** One an agent saw and left open is that agent's decision to make, not a reason to stop. New content for a shown document was shown to nobody, so it counts again.
3. **The limit is asked before any call of a batch.** With a full backlog, generation ends its turn without a generation or review call. While assessments remain, assessment goes on. After the last one, the obligation runs every stage behind normalization, and then waits with `knowledge_normalization_backlog_full`. A batch that was generated before the backlog filled is still reviewed.
4. **It goes on by itself.** The wait ends when fewer than 20 wait unshown, and the obligation returns to generation. Showing a proposal wakes nothing by itself: the next full cycle, such as the one a new commit on the default branch starts, reads the count.
5. **Nothing else waits for this limit.** Stale documents, canonical integration, instruction bridges, and missing back links go on as before.
6. **Documents that change often are normalized first.** The order is the number of commits of the last 7 days that changed the document, without Lervo's own, and then the old rotation. Such a document is touched again soon, so its proposal is shown soon. The document the last batch ended with comes last, so one that stays pending holds nothing back. When Git does not answer, the old rotation stands and the batch records `recentChangesRead: false`.
7. **A rewrite with the same words is no proposal.** When the answer for a document has the same words in the same order under the same headings, Lervo keeps the document's own bytes as its normalized form. Paragraphs, bullets, line wrapping, spacing, and table padding may differ. Headings, list numbers, links, emphasis, and code are words here. A source that the output contract refuses keeps the answer.
8. **The proposals already made stay.** They are shown, applied, and declined as before, and they count against the limit.

## States, privacy, and failure meaning

No event type is added. `knowledge_normalization_backlog_full` is a reason of the state `waiting_authority`; it is not a failure. Its private dependency holds `waitingDocuments`, `unshownProposals`, and `limit`. While assessments remain, the skipped turn has the reason `proposals_unshown` in its private proof. The private stage data gains `normalizationPaced`.

The status gains `normalizationBacklog`: `state` `open` or `full` with `waitingDocuments`, `unshownProposals`, and `limit`, or `state` `unread` with `waitingDocuments` and the error's `code`. It holds counts only. It is absent when no document waits, and where the repository keeps its own knowledge, because no proposal waits for an agent there.

A store that cannot be read is never taken for an empty one. Generation then fails as any stage does, and a wait that began goes on.

An earlier version does not know the reason. It keeps the wait until its own evaluation contract releases it, and then normalizes as before.

## Consequences

- In `lervo`, 144 proposals waited unshown on 2026-12-31, so normalization there makes nothing until 125 of them were shown, applied, declined, or outdated. How long that takes is not known.
- Documents wait longer for their first normalization. The status says how many and why.
- Batches of one resident turn are counted only when the turn ends, because harvest stores them then. A turn that starts below the limit can pass it by what it makes.
- Reading the count took 0.5 to 1.2 seconds on the owner's Mac under load, and 6.7 seconds the first time. Counting the commits took 1.8 to 3.0 seconds. Both happen once for a generation turn, and the second not at all while the backlog is full.
- The count reads proposal events back to the oldest proposal that waits. It does not grow with the store's history, but with how long a proposal waits.

## Verification

- `packages/repository-knowledge-runtime/test/normalization-pacing.test.ts`: through the real worker, a full backlog gives no generation and no review call, while a requirement found in a changed source is integrated. The status names the backlog. Another cycle asks nothing. With room for one, every document is normalized. A backlog that cannot be read shows as unread and holds the wait.
- `packages/repository-knowledge-runtime/test/normalization-backlog.test.ts`: with a real store, the count leaves out other kinds and shown proposals, and counts new content for a shown one. It answers the same from the upkeep's view, `null` without a store, and fails on a broken store.
- `packages/repository-knowledge-runtime/test/recently-changed-documents.test.ts`, `packages/repository-knowledge-runtime/test/normalization-pending.test.ts`: the counted commits and the order.
- `packages/repository-knowledge/test/markdown-same-wording.test.ts`: what counts as the same words, and a rewrite without another word that proposes nothing. On the 165 proposals above it finds the 14 that a separate count by characters found, and no other.
- On the owner's Mac, after the release is installed: calls, tokens, and proposals of one week beside the table above. Not measured yet.
