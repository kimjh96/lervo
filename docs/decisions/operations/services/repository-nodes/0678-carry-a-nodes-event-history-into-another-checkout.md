# ADR-0678: Carry a Node's event history into another checkout

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0676](0676-refuse-a-checkout-move-that-would-leave-event-records-behind.md) (decides the carry it left open), [ADR-0672](0672-move-a-registered-node-to-another-checkout.md) (a move may now carry its store)
Related: [ADR-0489](../0489-migrate-node-configurations-only-inside-the-service-transition.md), [ADR-0470](../0470-admit-every-knowledge-resident-and-run-one-host-resident-service.md), [ADR-0658](../../storage/0658-name-what-stops-cas-retention-and-tombstone-what-it-prunes.md), [repository Node fleet roadmap](../../../../roadmap/coordination/repository-node-fleet/fleet.md)

## Context

The Mac's argo Node, `node_argo_macbook` of `prj_20e9601072f846e7`, runs at `~/orca/argo`. That checkout's event store holds 76,346 records, starting at `evt_c7493a36e60a46eaa0919058ccedd511`. The owner now works in `~/Lervo/argo`, whose store started its own chain of 11 records. ADR-0676 refuses the move with `node_root_move_store_diverged`, because the Node would restart on the 11-record chain and leave the long one behind.

ADR-0676 left one question open: how to carry `.lervo/data` into the new root while the old root is frozen and drained. Copying while the old Node runs is unsafe, since the copy goes stale at its next record. A copy taken before the freeze and checked after it leaves a gap in which records can be lost.

## Decision

### An explicit command carries the history and moves the Node in one transition

`lervo repository node move-history` has three actions:

- `plan --root <new checkout>` reads both checkouts and prints what apply will do. It writes nothing.
- `apply --root <new checkout> --plan <plan-id> --write` runs the move.
- `restore --root <checkout> --write` undoes a move's marker (see "Restore").

The command never runs on its own. `lervo upgrade` keeps refusing a diverged move under ADR-0676, and no follower calls this command. The intended order for argo is: Sena runs `plan`, Orin reviews it, Sena runs `apply`, and the owner is told afterwards.

The command sits under `lervo repository node`, beside `plan`, `apply`, and `status`, because every other Node fleet command lives there. The working name `lervo node move-history` had no command group to join.

The plan inspects the Node exactly as `lervo upgrade` does, with one change: it skips the ADR-0676 comparison, because the carry replaces it. Apply runs the ADR-0672 move through `applyNodeFleetOnboarding`, the same transition `lervo upgrade` uses.

### The plan

The plan reports, without paths:

- Both heads (sequence and hash), the event database size, and the CAS object count and bytes.
- Which source entries are carried and which stay, and which target entries are quarantined.
- The bytes the copy needs and the bytes free, with a 10 percent margin for SQLite's log and staging.
- The readiness limit.

It is blocked when any of these holds:

| Code                                       | Meaning                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------- |
| `node_history_move_not_a_move`             | The project's Node is not registered at another checkout of the project.      |
| `node_history_move_node_not_movable`       | The Node stage cannot move here. The stage reason and blockers follow.        |
| `node_history_move_node_unhealthy`         | The Node is not ready at the checkout it would leave.                         |
| `node_history_move_not_needed`             | The new store already holds every old record. `lervo upgrade` moves the Node. |
| `node_history_move_store_unreadable`       | The two stores could not be read and compared.                                |
| `node_history_move_marker_present`         | A history-move marker already exists in one of the checkouts.                 |
| `node_history_move_store_unrecognized`     | The old checkout's `.lervo/data` holds an entry this release has no rule for. |
| `node_history_move_quarantine_unavailable` | The new checkout's `.lervo` cannot hold a quarantine.                         |
| `node_history_move_space_insufficient`     | The new checkout's file system lacks the bytes the copy needs.                |

The plan ID hashes the project, Node, both roots, the Node stage identity (its plan ID, the configuration move hashes, and the service and runtime hashes), and the list of carried entries. Record counts are left out, because a running Node changes them every minute. Apply plans again and refuses a different ID with `node_history_move_plan_stale` before it writes anything.

### What moves, what stays

Each entry of `.lervo/data` has one rule.

| Entry                                        | Rule                                                | Reason                                                                                                                                                                                                                        |
| -------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events.sqlite`                              | carried                                             | The history itself.                                                                                                                                                                                                           |
| `cas/`                                       | carried, merged with the new checkout's own objects | Records name stored artifacts. Content addressing makes a merge safe. The new checkout's `.lervo/state` may name its own objects, so they stay too.                                                                           |
| `event-contract.json`, `report-storage.json` | carried                                             | They say how to read and write this store.                                                                                                                                                                                    |
| `effect-notices.json`                        | carried                                             | Notices belong to the history that produced them.                                                                                                                                                                             |
| `node-work-admission.sqlite`                 | per root                                            | Each root's Node binds its own scope (ADR-0672).                                                                                                                                                                              |
| `repository-source-gate.sqlite`              | per root                                            | It holds one constant marker row and is the live lock that source reads and knowledge materialization hold right now. Carrying it would carry nothing and could split a held lock. A new root's gate is created on first use. |
| `backups/`, `event-writer-backups/`          | stay at the old root                                | Recovery copies of the old root's own history, taken there.                                                                                                                                                                   |
| `events.sqlite-wal`, `-shm`, `-journal`      | not copied                                          | The snapshot already contains them.                                                                                                                                                                                           |

A source entry outside this table blocks the plan. Examples include `policy.sqlite` and `remote-command-replay.sqlite` of a Node with remote control, whose replay rules need their own decision. Argo has none of them.

### The apply sequence

1. Plan again and compare the plan ID. Prepare the ADR-0672 configuration candidate and its backup.
2. Outside the freeze, stage the CAS in `.lervo/data/.history-move-staging/cas` of the new checkout. The new checkout's own objects are staged first, then the old checkout's. Each copied object is hashed before it takes its name. Objects never change, so staging is safe while the old Node runs.
3. The ADR-0489 transition freezes the old Node's work scope, waits for admitted work to drain, and stops the Node.
4. Inside the transition, before the configuration is replaced, a `moving` marker is written in both checkouts' `.lervo/data`. Then the mover takes and releases each store's write lock once. A writer checks the marker under that lock, so every commit that missed the marker has finished by then.
5. The new checkout's entries, except the per-root ones and the marker, move to `.lervo/quarantine/<time>-<move id>/data/`. A `quarantine.json` beside them records the move and the entries. The marker stays in `.lervo/data` the whole time, so no writer can create a fresh store in the gap. `.lervo/quarantine/.gitignore` ignores the directory, so Git never shows it.
6. The CAS delta is staged, and the old store is snapshotted with `VACUUM INTO` into staging. The snapshot takes the name `events.sqlite` only when complete. The contract, notices, and report selection are copied, and the staged CAS takes the name `cas`.
7. The copy is opened read-only and verified in full: `quick_check`, the foreign-key check, the outbox, and the whole hash chain. Its head must equal the old head by sequence and hash. Every CAS object a carried record names, and the old checkout holds, must exist in the new checkout. The rule for naming is ADR-0658's conservative one. A named hash the old checkout does not hold is an event or content hash, not a stored object.
8. The new checkout's marker is removed. The configuration transition then rewrites only `repositoryRoot`, and the service starts the Node at the new root.
9. Readiness is observed with a 180-second limit instead of 600. A Node that is not ready in time is rolled back.
10. Before the fleet registry records the move, the old head is read again. If it changed, the move is rolled back with `node_history_move_source_drifted`.
11. The registry records the move. The old checkout's marker becomes `moved`, with the new root and the carried head. Staging is removed, and an effect notice is recorded in the new checkout.

`VACUUM INTO` writes one transactionally consistent snapshot. The ADR-0470 activation backup uses it too. `DatabaseSync.backup` needs Node 22.16, and the CLI supports Node 22.13.

### Two changes from the agreed draft

The draft kept the new checkout's marker until the end. That fails readiness every time: the replacement Node's event sync and workstream replication append to its store as it starts. So the new checkout accepts writes once its copy is verified (step 8), and the old checkout stays held until the move ends. The project still has one canonical chain at every moment. The old one is held, and the new one is a verified copy of it.

Because the new checkout can then gain records before a rollback, a rollback deletes the copy only when its head is still the carried head. Otherwise the copy moves into the quarantine as `carried-data/`, so no record is lost. An empty quarantine is removed after its entries go back.

### The marker is enforced by the shared event writer

`<data>/store-move.json` is an owner-only record:

- `moving`: `role` (`source` or `target`), `moveId`, `startedAt`, and the mover's process identity.
- `moved`: `moveId`, `movedAt`, `toRoot`, and `head` (sequence and hash).

`SQLiteEventStore` checks the marker when it opens a writable store and inside every write transaction, after it takes the write lock. The Node, the terminal hooks, and the CLI all write through it. A `moving` marker refuses with `project_store_moving`. A `moved` marker refuses with `project_store_moved`. A marker that cannot be read refuses as `moving`, never as absent. Read-only opens and reads are not affected.

A hook whose writes are refused reports `event_persistence_failed` and answers with degraded context, as it does for any persistence failure. The turn keeps no Lervo record. It is direct provider work, so it stays `unmanaged` (Invariant 6). No event schema value is added for it.

### Rollback

Any failure from step 4 on undoes the move:

- A carry failure (steps 4 to 7) rolls the stores back inside the transition. It then raises a refusal marked `predecessorUnchanged`. The service manager has not replaced the definition or the configuration yet, so it restarts the old Node unchanged and ends the fence. This is a new path in the service manager: before, a transition that failed in `apply` left the old Node stopped.
- If the new Node does not start, the transition restores the configuration, then the stores, and the service manager restarts the old Node.
- If readiness times out or the old head drifted, compensation first releases the old checkout. The old Node must be able to write when it restarts there. Compensation then rolls the service and configuration back as ADR-0672 does. After that, the new checkout gets its quarantined store back.
- If the service state cannot be verified (`service_upgrade_unknown`), only the old checkout is released. The new checkout is left for `restore` once the service is recovered.
- If a rollback step itself fails, apply fails with `node_history_move_rollback_failed` and names `restore` for both checkouts.

### Restore

`restore` undoes a marker in one checkout:

- `moved`: the marker is removed, and the old checkout accepts writes again. Its history then diverges from the checkout the Node moved to. This is the undo named in the effect notice.
- `moving`, when the recorded mover process no longer runs: a source marker is removed. A target gets its quarantined store back, with whatever was carried kept beside it as `carried-data/`.
- `moving`, while the mover may still run: refused with `node_history_move_in_progress`.
- No marker: nothing changes, and the result is `none`.

### Argo's 11 records are quarantined, not merged

Yuna decided this. The 11 records in `~/Lervo/argo` are one workstream snapshot and two unmanaged terminal turns with no content. The snapshot is superseded by the old chain's workstream history. The turns recorded nothing worth keeping. Merging two chains would mean rewriting one of them, so the new store is kept whole in quarantine and never deleted.

## Events, state, and failure meaning

No event is added.

New state:

- `.lervo/data/store-move.json`, the marker above. It names the new root's path only in the old checkout, on this host, and it holds no record content.
- `.lervo/quarantine/<time>-<move id>/` with `quarantine.json` (`moveId`, `quarantinedAt`, `reason`, `entries`), `data/`, and, after a rollback with new records, `carried-data/`. It has the privacy class of `.lervo/data`.
- `.lervo/data/.history-move-staging/`, which exists only during a move.
- An effect notice `node_history_move` in the new checkout, with the plan ID and the carried head hash as targets.

New event store refusals: `project_store_moving` and `project_store_moved`.

New failure codes, each with fixed text and no paths. Apply raises them, and so do the service manager and the Node fleet apply:

- `node_history_move_plan_stale`, `node_history_move_blocked`: nothing was written.
- `node_history_move_copy_failed`, `node_history_move_head_mismatch`, `node_history_move_integrity_failed`, `node_history_move_cas_incomplete`: the carry failed, both stores were restored, and the old Node runs unchanged.
- `node_history_move_source_drifted`: a writer that ignores the marker changed the old store. The move was undone, and the new record stays in the old store.
- `node_history_move_rollback_failed`: run `restore` in both checkouts.
- `node_history_move_node_unavailable` (plan): no installed Node of the project can move here.
- `node_history_move_marker_unreadable`, `node_history_move_in_progress` (restore): nothing was changed.

`node_fleet_readiness_timeout` keeps its meaning. With this command it arrives after at most 180 seconds.

## Compatibility and deploy order

A CLI without this decision ignores the marker. Step 10 catches its writes to the old store. Its writes to the new checkout during the copy go to files that the quarantine and the snapshot rename replace. Install the release on the Mac before applying.

1. Install the CLI release containing this decision on the Mac.
2. In `~/Lervo/argo`, run `lervo repository node move-history plan --root ~/Lervo/argo` and give the plan to Orin.
3. Run `apply` with that plan ID, then confirm with `lervo repository node status` that the argo instance is ready at `~/Lervo/argo`.
4. Release the `~/Lervo/argo` hold afterwards. Later Node upgrades go through `lervo upgrade`, which now finds the stores contained.

To undo the hold on the old checkout, run `lervo repository node move-history restore --root ~/orca/argo --write`. The Node stays at the new checkout.

## Consequences

- A Node's history follows it to another checkout in one bounded transition. The old store keeps every record and refuses new ones.
- No writer of the project can write anywhere during the copy and its verification. Measured at argo's size, this window took 2.3 and 2.8 seconds in two runs. The old checkout is held until the move ends.
- The new checkout's earlier store stays on disk in quarantine. Lervo never deletes or merges it.
- A source with remote-control state or other unknown entries cannot be carried until those entries get a rule.

## Verification

Focused tests with real SQLite event and admission stores at both roots, the ADR-0672 fake launchd, and real CAS objects show:

- **Gate:** a `moving` marker (source or target) refuses appends, outbox writes, and writable opens. Reads still work. A `moved` marker refuses with `project_store_moved`, and an unreadable marker refuses as `moving`.
- **Success:** both checkouts refuse writes during the copy. The old one refuses when the new Node starts. The new head equals the old head. The new checkout's 3 records sit intact in a Git-ignored quarantine. Work admission stays per root. Every named artifact exists. The old checkout ends `moved` and refuses with `project_store_moved`, and the new one accepts writes. Carried notices arrive, and the move's own notice is added.
- **Rollback:** head drift at start, readiness past a 5-second cap (exactly 10 observations), a failing copy, and a missing named artifact each leave the registry, configuration, and service definition at their original bytes. In each case the Node runs at the old checkout, no marker remains, the new store is back with its own head, staging is gone, and the old checkout accepts writes. A copy that gained a record before rollback is kept in the quarantine.
- **Plan:** an unready Node and an unknown data entry block. A carried store blocks as not needed. A changed carried-entry set fails apply as stale before any write. The plan contains neither root path.
- **Restore:** a moved marker is removed and the old checkout writes again. An interrupted move is refused while its mover runs, then undone in both checkouts once the mover is gone.
- **Service manager:** a transition that refuses before replacing anything restarts the unchanged old Node and leaves its scope unfrozen.

The refused window was measured with the carry steps on a synthetic store of argo's size: 76,346 records in a 185 MB database and 17,978 CAS objects. The tests above do not measure it. In two runs, staging outside the freeze took 10.9 and 27.3 seconds, and the refused window took 2.3 and 2.8 seconds. The second run shared the machine with other work. A 177 MB payload scan under the reference rule adds about 0.1 seconds. The Node's start and readiness come after the window and do not extend it.

No installed host has run this change. Sena runs the argo move after the release is installed.
