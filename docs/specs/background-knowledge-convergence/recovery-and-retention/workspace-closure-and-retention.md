# Workspace closure and retention

## Closure

After verified integration, an integrator closes its clean checkout under its current lease: `active` → `sealing` → `sealed` → `integrated`. Its exact seal and canonical completed integration attempt provide evidence. Only integrator workspaces permit the final direct transition; workers retain the existing queued integration lifecycle. Closing a writer session proves no current Lervo writer, without inferring absence of unmanaged work.

## Cleanup

Each cycle retires at most eight convergence checkouts on every host, owner or not, under the repository's knowledge worker lock ([ADR-0518](../../../decisions/operations/storage/0518-retire-settled-convergence-checkouts-on-every-host.md)). A checkout qualifies when its record is the exact private path for its assignment, lease generation, and execution kind, and one of these holds:

- `obligation_settled`: the obligation recorded its terminal event and the assignment holds no lease.
- `integration_recorded`: the assignment completed and holds no lease, and the stage that landed the integration the checkout names as its evidence recorded its result ([ADR-0961](../../../decisions/operations/storage/0961-retire-an-integrated-checkout-once-its-stage-is-recorded.md)). Without the attempt, the baseline event, or the stage record, the checkout stays. An attempt record that does not read keeps only its own checkouts: the cycle goes on, and attention shows `integration_attempt_unreadable` from `.lervo/state/knowledge/unread-integration-attempts.json` until no checkout stays for it.
- `assignment_closed`: the assignment is cancelled, or failed after its final permitted attempt, and holds no lease.
- `lease_superseded`: the checkout never sealed and a later lease generation replaced it.

Retirement fences the record as `recovery_required` with reason `convergence_retirement`, removes the worktree with marker-checked forced Git removal, and records `removed`. Uncommitted bytes in the checkout are discarded: a seal binds only committed bytes, only Lervo writes under the private root, and drafts and verification results stay in CAS. Neither target reachability nor the current delegation is required, so ADR-0482 absorption and delegation renewal cannot strand a checkout. A reopenable failed attempt, a sealed checkout of an open obligation, and an integrated one whose stage is not recorded yet stay until one of these reasons holds. The record of a retired checkout keeps its seal and its integration evidence, from which a restarted stage finds what already landed. Cleanups journaled by earlier releases finish through exact journal recovery. `lervo state prune` never inventories these worktrees.

## Compaction and archival

Each cycle first cancels, with reason `requested`, at most sixteen unfinished stage assignments whose obligation recorded its terminal event. No turn runs a stage of an ended obligation, so nothing else would finish them. An assignment that holds a live lease stays until the lease ends. `packages/repository-knowledge-runtime/src/workforce-retention.ts` does this and the archival below.

At 256 assignment projections, compaction preserves the latest 128 and every active, unresolved, dependent, or remaining workspace consumer. At most sixteen canonically terminal convergence assignments are archived per cycle. A reader that listed the projections before one was archived leaves that one out, as a later listing would; a projection that is there and does not read still fails the listing (`packages/agent-workforce/src/assignment-state.ts`, `packages/agent-workforce/src/workforce-state-io.ts`).

Under the coordination lock, exact original file bytes enter private CAS and the canonical archive event is appended before projection removal. Append failure retains the projection; crash replay reuses the same event coordinate.

An assignment that the workforce refuses to cancel or archive, such as while another process holds the coordination lock, stays as it is for the next cycle, and the rest of the cycle goes on. A held lock ends both steps for that cycle, because every transition takes the same lock. `packages/repository-knowledge-runtime/src/left-assignments.ts` records what was left in `.lervo/state/knowledge/left-assignments.json`, and attention shows it as `stage_assignment_left`:

- Fields: `schemaVersion`, `assignments` (the first 20, each an assignment ID with the failure code), and `total`.
- Privacy: it holds IDs, codes, and a count, no path and no content.
- Meaning: no file means that the last cycle left nothing. A file that does not read is shown as unknown, never as none. An assignment that was not tried because the lock was held is not counted.

Ordinary assignments, unresolved identities, canonical events, and private proof remain intact. Existing hard capacity limits stop unresolved growth.

## Artifact retention

Checkout retirement does not itself release CAS proof. [ADR-0534](../../../decisions/operations/storage/0534-bound-installed-runtimes-and-convergence-artifacts.md) adds [project CAS collection](project-cas.md) under the same host-local worker exclusion. Open work, latest settled stages, historical normalization lineage, terminal lifecycle receipts and all other subsystem references remain reachable. Only old unreferenced convergence candidates can be removed.
