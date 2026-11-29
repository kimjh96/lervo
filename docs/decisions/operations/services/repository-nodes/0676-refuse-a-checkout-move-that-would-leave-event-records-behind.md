# ADR-0676: Refuse a checkout move that would leave event records behind

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0672](0672-move-a-registered-node-to-another-checkout.md) (when the upgrade stage admits a move)
Amended by: [ADR-0679](0679-carry-a-nodes-event-history-into-another-checkout.md) (decides the carry this ADR left open)
Related: [ADR-0575](../../../distribution/0575-follow-published-releases-on-every-host.md), [repository Node fleet roadmap](../../../../roadmap/coordination/repository-node-fleet/fleet.md)

## Context

ADR-0672 moves a registered Node to another checkout of the same project by rewriting only `repositoryRoot`. Work admission is per root, and so is every other store under `.lervo/data`. A move carries none of them, so the replacement Node reads only the new root's event store.

On the Mac, `~/orca/argo/.lervo/data/events.sqlite` holds 76,346 records. `~/Lervo/argo` has started a separate store with 11. Under ADR-0672 alone, the follower would move the argo Node onto the 11-record chain and leave the 76,346 records behind at a checkout no Node reads.

## Decision

### The plan compares the two event stores

On a move, after the configuration check, the upgrade stage opens both roots' stores through the read-only project storage reader. It checks each checkout's manifest against its store, and both manifests must name the plan's project. The move is admitted only when the new root's store already holds every record of the old one:

- The old root has no event store, or a store with no records.
- Or the new root's store has an event at the old head's sequence, and that event has the old head's hash. The hash chain extends that match to every earlier record.

Otherwise the stage is `blocked` with reason `node_root_move_store_diverged`. The new root has no store, a shorter chain, or a chain of its own. When either store or manifest cannot be read or proved, the reason is `node_root_move_store_unreadable`. Both reasons carry a fixed, path-free blocker message.

Apply compares the stores again before it writes the configuration backup, and fails with the same code. A store that changed after planning therefore changes nothing.

### The refusal belongs to one repository

The Node keeps running at the registered checkout. Neither code is a host failure under ADR-0575. The follower records the repository as blocked, or as failed when apply refused, and continues with the next repository. No host rollback follows.

Neither store is changed, moved, or quarantined. Reconciling two stores requires a decision about which records are canonical. That decision is made outside the upgrade, so an unattended pass never picks a side.

### The comparison only reads

The comparison writes no record, manifest, or file in either checkout. A running Node already holds SQLite's `-wal` and `-shm` files open. Beside a store no process has open, SQLite may create that pair when the reader opens it. Records and every other file stay unchanged.

### What this does not decide

Planning and apply run before the ADR-0489 fence freezes the old root, and the old Node keeps running until then. A record it writes between the apply check and the freeze would be missing from the new root's store. Such a record is not deleted: it stays in the old root's store, which no Node reads after the move. The window matters only for an admitted move. Today a move is admitted when the old root has no records, or after the old store was carried into the new root.

Carrying `.lervo/data` into the new root while the old root is frozen and drained is a separate decision, now [ADR-0679](0679-carry-a-nodes-event-history-into-another-checkout.md). `lervo upgrade` still refuses a diverged move; only the explicit `lervo repository node move-history` command carries a store. That transition compares the two stores once more after the freeze and drain and starts the new Node only when they still match. Until it lands, an operator does not copy a store while the old Node runs. A copy taken then goes stale as soon as the old Node writes one more record.

The comparison covers only the event store. It does not look at the CAS or the other stores under `.lervo/data`, so an admitted move does not prove that the whole `.lervo/data` was carried. Stores are therefore never reconciled by copying `events.sqlite` alone. Copying only that file would admit a move that leaves the old root's CAS artifacts and other stores behind. The only reconciliation is a copy of the whole `.lervo/data`, made while the old root is frozen and drained.

## Events, state, and failure meaning

No event is added.

New stage reasons and apply failure codes, each with fixed text and no paths:

- `node_root_move_store_diverged`: the new root's event store lacks records the registered root holds. At planning, the Node stage is blocked. At apply, nothing was written, not even the backup.
- `node_root_move_store_unreadable`: the two event stores or manifests could not be read, or could not be proved to belong to the plan's project. Nothing is changed.

The comparison reads only the sequence and hash of the event it matches. Neither a stage nor a failure carries a path, an event ID, or a payload.

## Compatibility and deploy order

A CLI without this decision applies the ADR-0672 move without comparing stores. Install this release before the follower runs `lervo upgrade` in a checkout whose Node is registered at another root.

## Verification

Focused tests with real SQLite stores at both roots show:

- **Comparison:** no store or no records at the old root is contained. A missing store or a separate chain at the new root is diverged, which is the argo case. A carried store is contained, stays contained after the new root appends, and is diverged once the old root writes again. A store of another project is unreadable. No comparison changes either checkout's records or files.
- **Upgrade stage:** a move into a separate chain plans `node_root_move_store_diverged` with its blocker and no paths, and the old checkout stays unchanged. A move planned into a carried store fails at apply with the same code once the old root has written again. It calls no service manager and writes no backup.
- **Host follower:** both codes classify as repository failures, not host failures.
- **ADR-0672 moves:** the fleet move tests, whose checkouts are carried copies, still move, restore, and compensate as before.

No installed host has run this change. On the Mac, Sena records the argo outcome once a release containing it is installed.
