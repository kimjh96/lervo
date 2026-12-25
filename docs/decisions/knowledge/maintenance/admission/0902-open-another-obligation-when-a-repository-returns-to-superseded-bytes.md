# ADR-0902: Open another obligation when a repository returns to superseded bytes

Status: `proposed`
Decision date: 2026-12-23
Amends: [ADR-0600](../0600-rewind-an-obligation-whose-own-commits-were-undone.md) (what discovery does when the obligation of the observed baseline was superseded, and what the cap of three counts)
Related: [ADR-0434](../../repository/canonicalization/0434-converge-background-canonicalization-normalization-and-knowledge.md), [ADR-0847](../../semantics/canonical-review/0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md), [discovery](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/discovery-and-stages/discovery.md), `pli_2e21c40b`

## Context

An obligation's id is a hash of the snapshot, policy, debt, and delegation. When a repository goes from bytes A to B and back to A, as a branch switch or an undone edit does:

1. The obligation of A was superseded when discovery saw B.
2. Back at A, discovery computes the id of A again, finds its baseline event, and opens nothing.
3. ADR-0600 rewinds only an open obligation, and the one of A has ended.
4. The obligation of B is open, but its bytes are gone, so its stage is stale and never requeued.

No stage runs until the repository reaches bytes it was never at. In a test, 12 turns after the return ran 0 stages.

The event stores on the Mac hold obligations that were superseded while their last stage was stale: 322 of 1,553 in `argo`, 25 of 497 in `axli`, and none in `lervo` (432), `flemo` (11), `shiflo` (29), and `digimon` (4). A return leaves this trace, and so does an ordinary change during a stage. How many were returns is unknown.

## Decision

- **A superseded obligation gets a successor for the same bytes.** Discovery opens another obligation with its own id, derived from the first id and its place in the sequence. The first id is unchanged, so existing obligations keep theirs. The ended obligation is not reopened: its terminal event stays immutable.
- **Only `superseded` leads to another opening.** An obligation that ended `current` stays ended, as before.
- **The cap of three counts across all openings of the same bytes.** An obligation was undone once for each rewind, and once more when it was superseded at a snapshot other than its baseline, which means it had committed. A return without a commit does not count, so switching branches never reaches the cap.
- **Past the cap, the new obligation opens and stops.** It records one `attention_required` assessment with `knowledge_effect_undone_repeatedly`, bound to the current bytes, and is not enqueued. The stop is visible, and it supersedes the obligation of the bytes that are gone.

### Alternatives

- **Reopen the ended obligation.** Readers treat a terminal event as final: retention releases its artifacts, and replay drops it.
- **Add the time to the id.** Two discoveries of the same bytes would then open two obligations, and nothing would connect the openings that the cap must count.
- **Requeue the stage of B.** Its bytes are gone, so it fails again, which is the loop that ADR-0600 stopped.

## States, events, privacy, and failure meaning

No event type, field, state, or failure code is added. `knowledge_effect_undone_repeatedly` can now also follow a `repository.knowledge.baseline.requested` event directly. Its meaning and recovery are those of ADR-0600. The records hold only hashes and counts.

## Consequences

- A repository that returns to earlier bytes continues at its next turn. It starts at `assessment`, with the review progress that ADR-0847 carries.
- Discovery reads two events by id for each earlier opening of exactly these bytes. On a copy of the `lervo` store (391,588 events), that took 0.05 ms at p50 after 1 return, 0.38 ms after 10, and 2.09 ms after 50.
- Stage history is read only when an earlier opening was undone. That took 40 ms at p50 on the same copy (1,826 stage records, 5 runs), and it grows with that history.
- An owner who undoes finished work gets no re-apply when the bytes and debt equal those of an obligation that ended `current`. Lervo then waits for the next change, as before.
- If the repository moves from Lervo's commit to other bytes and later returns to the baseline, the commit counts as undone even when the owner only switched branches. The fourth time, Lervo stops for those bytes and reports attention. Any other change clears it.

## Verification

`packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`:

- the repository returns five times to bytes whose obligation was superseded after one and after three stages; a stage runs after each return, and the work then completes;
- the same when the superseded obligation never ran a stage, and another discovery of the same bytes records nothing;
- commits undone across superseded obligations are applied four times in all, then one attention is recorded and nothing more;
- rewinds of a superseded obligation count toward its successor's cap, both when it opens and when it rewinds.

## Rollout

The change reaches the Mac with the next CLI release. It needs no migration: a repository that is stalled this way continues at its first full cycle after the install.
