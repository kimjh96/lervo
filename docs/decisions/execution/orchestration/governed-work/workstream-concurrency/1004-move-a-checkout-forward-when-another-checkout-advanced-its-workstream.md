# ADR-1004: Move a checkout forward when another checkout advanced its workstream

Status: `accepted`
Decision date: 2026-12-26
Amended: 2026-12-28 (a checkout's file becomes the first history of a workstream that has none; the cause of project B's two)
Amends: [ADR-0199](../../../../knowledge/repository/0199-structured-workstream-continuation-state.md) (what a mismatched projection invalidates), [ADR-0526](0526-bind-workstreams-to-branches.md) (a projection that differs from its latest event), [ADR-0423](0423-parallel-bound-workstreams.md) (which first event may start above revision 1)

## Context

Every checkout keeps its own projection of a workstream in `.lervo/state/workstreams/current.json`. The events and content-addressed snapshots of that workstream are shared: they live in the registered repository's store. Two checkouts select the same workstream when one of them has a detached HEAD, or when both belong to one conversation.

When one of them records an update, the other keeps the older projection. ADR-0526 failed verification for any projection that differs from its latest event, so the other checkout failed every read from then on, although nothing of its own had changed. The failure reached further than the workstream:

- **The prompt.** The whole context was replaced by the degraded one, with the reason `knowledge_inspection_failed`. The session got no document freshness, work list, or turn evidence. Its turn had no open-turn marker, so the duty trial ([ADR-0974](../../../../knowledge/store/agent-memory/0974-try-having-an-agent-record-a-texts-duties-before-its-next-step.md)) could not name it.
- **Stop.** The turn was not recorded.
- **The words.** The hook dropped the cause, so nobody was told what to do.

Counts from this Mac on 2026-12-26, read from the event stores and the checkouts:

| Project | Checkouts | At the newest revision | Behind it | No event at all | No projection |
| ------- | --------: | ---------------------: | --------: | --------------: | ------------: |
| A       |       298 |                     96 |        28 |               0 |           174 |
| B       |         8 |                      3 |         0 |               2 |             3 |
| C       |        14 |                     12 |         0 |               0 |             2 |

All 28 projections behind were ancestors of the newest recorded snapshot. In project A, 45 of 473 prompts that day were degraded with this reason, and in project B 35 of 67. The hook did not keep the thrown error, so how many of those had this cause is unknown.

## Decision

### An ancestor moves forward

When the projection differs from the newest event of its workstream, Lervo walks back from that event through `previousSnapshotContentHash`. When the walk reaches the projection, the newest snapshot descends from it, and Lervo restores the newest snapshot into the checkout. The replaced bytes are in a recorded event, so nothing is lost.

The walk reads events only on a mismatch. It ends when the chain is older than the projection or reaches the workstream's first event, whose predecessor can be another workstream's snapshot. So its cost follows what was recorded since, not the length of the history.

### Any other difference is kept and named

Lervo never overwrites a projection that the newest snapshot does not descend from. It may hold words no event has. Each case has its own code:

| Code                               | Meaning                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| `workstream_projection_unrecorded` | No event in the history recorded this snapshot                                  |
| `workstream_projection_diverged`   | Another update of the same revision was recorded later, and the history went on |
| `workstream_history_missing`       | No history, and none could be taken from the file at this read                  |
| `workstream_history_not_recorded`  | Taking the file as the first history failed                                     |
| `workstream_history_elsewhere`     | The events are in the registered repository's store, not in this one            |
| `workstream_projection_invalid`    | The file cannot be read as a snapshot                                           |
| `workstream_event_invalid`         | The event's coordinates do not match the snapshot it names                      |
| `workstream_snapshot_missing`      | The snapshot artifact is gone                                                   |
| `workstream_snapshot_invalid`      | The artifact does not hold the bytes its event names                            |
| `workstream_origin_invalid`        | The origin coordinates do not match each other                                  |
| `workstream_origin_missing`        | The origin artifact is gone or altered                                          |

`apps/cli/src/workstream-problem.ts` owns the codes and their words. The words name a next step only where one leads out of the case.

### A file with no history becomes the first history

A valid projection whose workstream has no snapshot event at all is the only record of that workstream here. Nothing can contradict it, so Lervo records its exact bytes as the workstream's first event in this store and then verifies as usual. The file is not changed. This serves every cause of a missing history, so no command needs its own repair.

- The event is `workstream.snapshot.recorded` with `changeKind` `checkout_projection_import` and the actor `system`. It carries the projection's own revision and status, no previous snapshot, and no source. It never claims that a person or an agent started the workstream.
- Such a history can start above revision 1, and the artifact of its origin can be absent, as after a Hub import. An origin artifact that is present and altered is still refused.
- The prompt, Stop, the settlement worker, the lifecycle inspection, session resume, `lervo workstream current` and `update`, managed runs, and instruction intake take this step through `recordedCurrentWorkstream` in `apps/cli/src/workstream-first-history.ts`. A read-only store records nothing, and the operating attention report, which opens one, keeps naming `workstream_history_missing`.
- A start writes its file before its event and undoes the file when the event fails. The step therefore takes the checkout's knowledge source gate, which a start and an update hold too, and reads the file again inside it. While another write or a managed run holds the gate, or a cut-off write waits for its recovery, the read names `workstream_history_missing` and a later read records.
- Checkouts share the store but not the gate. The step looks for an event again inside the append transaction, so any number of readers leave one event, and a newer event recorded meanwhile stays the newest.

`workstream_history_elsewhere` is not this case: the history exists, in another store.

### A workstream problem costs only the workstream

- **Prompt.** The context is prepared as usual. The line that asks for a workstream update carries the code and its words instead. It never says that no workstream exists. The attention report has workstream coverage `unavailable`.
- **Stop and settlement.** The turn is recorded with no final workstream. The lifecycle inspection reports the specific code, so completion still fails closed as ADR-0199 requires.
- **Commands.** `lervo workstream current`, `lervo workstream update`, and managed runs still refuse, with the code first.

Any other error, such as an unreadable store, still fails the caller.

## Failure meaning

- An update writes the projection before its event. A reader between the two sees `workstream_projection_unrecorded` for a moment and changes nothing. The next read finds the event.
- Many reads of one checkout can restore at once. Each stages its own file and renames it into place, so all of them succeed, and each answers with the snapshot it restored.
- A read killed during a restore leaves the old projection or the new one, never a partial file. It can also leave its staged file. The next write of the projection in that checkout removes it.
- When another checkout records again while this one restores, this one stays one revision behind until its next read.
- An update from another checkout during a turn moves this checkout's revision too. It can satisfy the check that a changed turn updated its workstream. Two sessions in one checkout could already do this.

- When the artifact or the event of a first history cannot be written, the read answers `workstream_history_not_recorded` with the cause attached. The file is unchanged, and the next read tries again.

## Consequences

The 28 projections of project A move forward at their next read, without a migration. The two of project B had no history because `lervo repository node move-history` ([ADR-0681](../../../../operations/services/repository-nodes/0681-carry-a-nodes-event-history-into-another-checkout.md)) set aside the store that held their only event and kept their files. Every Stop there failed its lifecycle inspection, 41 of 41 by 2026-12-28, and nobody followed the advice to remove the file and start again. Their next read records the file.

When two checkouts hold different revisions of one workstream that has no history, the first one read is recorded. The other becomes `workstream_projection_unrecorded` and keeps its bytes.

Two updates at the same moment can still record the same revision twice. The later one wins and the earlier one's words stay only in its snapshot. This record names that state for the checkout that holds the earlier one; it does not prevent it.

The hook still reports every other error of this stage as `knowledge_inspection_failed` without its cause. That is separate work.

## Verification

- `apps/cli/test/workstream-behind-another-checkout.test.ts` runs the prompt and Stop hooks in a detached checkout after another checkout recorded two updates. The context is whole, names revision 3, and the turn is recorded. A projection in no event is kept byte for byte and named, and its turn is recorded. In a checkout whose store has no history of its workstream, prompt first or Stop first, the turn is recorded with its final workstream, the file is unchanged, and `lervo workstream update` then succeeds.
- `apps/cli/test/workstream-first-history.test.ts` covers 20 readers over four open stores, two checkouts at different revisions, a history recorded and advanced in between, a read-only store, a history elsewhere, a missing and an altered origin artifact, failed artifact and event writes, a cut-off write, and a start that is part-way or undone.
- `packages/repository-knowledge/test/settled-workstream.test.ts` covers the gate: no second operation runs until the first ends.
- `apps/cli/test/node-history-move.test.ts` moves a real history, which quarantines the new checkout's store, and then records the file that was left.
- `apps/node-runtime/test/supervision-workstream-state.test.ts` covers a bound goal whose history starts at a checkout's file.
- `apps/cli/test/recorded-snapshot-place.test.ts` covers an ancestor, both sides of a doubled revision, an unrecorded snapshot, the end of the walk at the workstream's first event, and the bound on events read.
- `apps/cli/test/recorded-workstream-restore.test.ts` runs 20 reads at once on a checkout that is behind, runs two readers that see different newest events, and refuses a diverged projection with its bytes unchanged.
- `packages/repository-knowledge/test/workstream-selection-file.test.ts` covers 20 writes at once and the staged file of a killed write.
- `apps/cli/test/workstream-command.test.ts` keeps the refusal of an unrecorded projection.
- Not measured yet: the share of degraded prompts in an installed CLI.
