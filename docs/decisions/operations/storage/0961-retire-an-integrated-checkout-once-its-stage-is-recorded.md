# ADR-0961: Retire an integrated checkout once its stage is recorded

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0518](0518-retire-settled-convergence-checkouts-on-every-host.md) (a fourth reason to retire a checkout), [ADR-0806](0806-retire-the-convergence-checkouts-made-in-the-store-view.md) (`integration_recorded` is a fourth reason to retire a checkout)
Related: [ADR-0600](../../knowledge/maintenance/0600-rewind-an-obligation-whose-own-commits-were-undone.md), [ADR-0806](0806-retire-the-convergence-checkouts-made-in-the-store-view.md)

## Context

ADR-0518 retires a checkout of a finished assignment only when its whole obligation recorded a terminal event. One obligation integrates one batch after another, and each batch leaves a worker and an integrator checkout. An obligation with a long backlog therefore keeps two checkouts for each batch it ever landed.

We counted the coordination records and folders on the owner's Mac on 2026-12-25, reading only:

| Project | Checkouts standing | Size   | Open obligations they belong to |
| ------- | ------------------ | ------ | ------------------------------- |
| argo    | 50                 | 810 MB | 1                               |
| digimon | 104                | 159 MB | 1                               |

All 154 were `integrated`, their assignments completed, and none held a lease.

What a resumed stage needs is narrower. A stage that ended after it moved the integration ref, but before it recorded its result, is run again with the same input and looks for what already landed. Once the stage is recorded, the next stage has a new input, and no stage works in those checkouts again.

## Decision

1. **`integration_recorded` is a fourth reason to retire a checkout.** It holds when the assignment is completed without a lease, the workspace names an integration attempt as its evidence, that attempt is integrated, and a `current` stage record of the obligation names the attempt's integrator assignment. The worker and the integrator checkout of one attempt share that answer.
2. **What cannot be shown keeps the checkout.** Without the attempt, the obligation's baseline event, or the stage record, the checkout stays until the obligation settles, as before.
   An attempt record that does not read, or whose shape this release does not know, keeps only its own checkouts. The cycle retires the others and goes on with the rest of its work, such as recording the owner's words as rules. While such a record keeps a checkout, attention shows `integration_attempt_unreadable` with the record IDs and the number of checkouts kept.
3. **Retained evidence is read from the records, not from the state of the checkout.** Only an integrated workspace gets an integration attempt as its evidence, and its record keeps that and its seal after the checkout is removed. The lookup for a landed integration therefore accepts a retired checkout. An obligation that restarts from its baseline (ADR-0600) finds what it found before this change.
4. **The rest of ADR-0518 stays:** eight for each cycle on every host, the fence before the removal, and the forced removal that checks the marker.
5. **The cost follows open work.** Stage records are read from the baseline event of the open obligation on, once for each obligation in a cycle, and only while it has an integrated checkout standing. Integration attempts are read once in such a cycle.

## Consequences

- Checkouts standing for one open obligation no longer grow with the batches it landed. The 154 above go in 7 cycles for argo and 13 for digimon.
- A checkout that a failed attempt left, which can still be reopened, stays as before.
- No event is new. One local state file is: `.lervo/state/knowledge/unread-integration-attempts.json`, which retention writes and attention reads.
  - Fields: `schemaVersion`, `recordIds` (the first 20), `total`, and `keptCheckouts`, which counts the integrated checkouts of open obligations that had no readable attempt in that look.
  - Privacy: it holds record IDs and counts, no path and no content.
  - Meaning: no file means that no checkout stays for this reason. A file that does not read is shown as unknown, never as none. Retention writes it only when the answer changes and removes it when none stays.
- Callers that decide who holds an integration target still need every attempt, and stop on one that does not read. They are unchanged.
- An older release does not recognize the integration of a retired checkout: its lookup for a landed integration also asks that the workspace is still `integrated`. After a rollback, a stage that runs again with the input of such an integration finds none and goes on as if nothing had landed, so it may ask the provider and integrate again. A checkout that still stands is found as before. This is read from the code; no rollback was run.
- The reason is written as `reasonCode` of the two workspace events ADR-0518 defined, and holds no private data.

## Verification

- A read-only run of the rule on the owner's records named a recorded stage for 50 of 50 checkouts in argo and 104 of 104 in digimon. Counting an obligation's stage records took 1 to 198 ms in six projects, with up to 6,245 of them.
- A decision test covers the new reason, a stage without a record, an interrupted retirement, and a lease that is held.
- Runtime tests run the real convergence owner on a real repository. Both checkouts of an open obligation go once the stage is recorded, the landed integration is still found, and the obligation finishes. No checkout goes when the owner ends right before the stage record, or between the ref and the live checkout, and both resume.
- Runtime tests cut an attempt record short, and give one a state this release does not know. Only its two checkouts stay, the report names it once, the same turn finishes, and the report goes when the checkouts do. An unreadable attempt beside a readable one keeps nothing. A stage record that is not `current` keeps the checkouts.
- Retention tests take away one condition at a time. An integrated checkout stays when its assignment did not complete, when the assignment still holds a lease, and when the attempt's state is not `integrated` although a stage record names it.
- Not measured yet: the counts in the installed product after a release with this change.
