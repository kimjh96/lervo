# ADR-0759: Converge the event writer target on the newest schema its release reads

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0692](0692-raise-the-event-writer-target-to-schema-20-for-the-knowledge-store.md) (the target, and the rollback floor), [ADR-0693](../knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) decision 6 (the release that adds a schema's readers raises the target)
Amended by: [ADR-0651](../operations/storage/0651-prune-superseded-event-writer-backups.md) (since 2026-12-23 a backup holds no copy of `events.sqlite`, so the rollback below 0.93.0 is gone)
Related: [ADR-0650](0650-raise-the-event-writer-target-to-schema-16-after-its-readers.md), [ADR-0726](../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md), [ADR-0728](../knowledge/store/0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md), [event envelope compatibility](../../specifications/execution/events-and-privacy/event-envelope-compatibility.md)

## Context

`lervo upgrade`, the host resident, and onboarding converge on `TARGET_EVENT_SCHEMA_VERSION`. That constant named one schema at a time: `knowledgeStoreWriteEventSchemaVersion` (20), then agent memory's 21, then `workRecordEventSchemaVersion` (22). Each raise needed a release that remembered to change it.

Schema 23 (`knowledge.turn.rules_checked` and the `launch` delivery trigger, readers in 0.87.0) and schema 24 (`memoryCharacters` and `memorySelection` on deliveries, readers in 0.93.0) shipped their readers, but no release raised the target. No repository writes either version. Each writer checks the version its repository selected, so the turn rule check, launch deliveries, and the memory measures of ADR-0726's report record nothing. The report cannot start its four weeks.

## Decision

1. **The target is the newest version the release reads.** `TARGET_EVENT_SCHEMA_VERSION` is the last entry of `readableEventSchemaVersions`, typed as that literal. A release that adds a schema's readers raises the target in the same release, as ADR-0693 decision 6 did for 21, and no constant has to be remembered. A test pins the target to the newest readable version.
2. **Activation still waits for every reader.** Every configured reader must report 1 through the target: the CLI, the host resident, the Node, and the hook runtime published by an install at least as new as the activating CLI. A 0.92.0 reader reports 1 through 23, so it holds activation with `event_writer_activation_blocked` before any backup or write. The backup goes to `.lervo/data/event-writer-backups/schema-<target>/`, now `schema-24/`.
3. **The writers of 23 and 24 open.** Each checks its own version before it writes, so nothing changes below its version:
   - 23 (ADR-0728, pli_c15a8772): `knowledge.turn.rules_checked` at a turn's end, and the `launch` trigger of `knowledge.delivery.recorded`.
   - 24 (ADR-0726): `memoryCharacters` and `memorySelection` on a delivery that carries them.
     The runtime's write gates take these versions from `@lervo/event-contract` instead of repeating them as literals.
4. **A schema's readers are frozen once released.** Raising the target with the readers is safe only because a released schema does not change. A change to a released schema is a new version.

### Rollback

The rollback floor is now 0.93.0. Once anything writes 24, a 0.92.0 reader refuses that history as `event_schema_unsupported`, and a running process of an older release refuses the store, so the host resident and every session of an older release must restart after activation.

- **Stop writing 23 and 24 and stay on 0.93.0 or later.** Follow ADR-0692's procedure with `schema-24/` in place of `schema-20/`. The backup copies `event-contract.json` only when the repository had one before activation, so the restored file selects the version the repository wrote before, 22 for a repository an earlier release raised. History written at 23 and 24 stays, and every 0.93.0 reader reads it.
- **A repository that 0.93 activated from writer 1** has `coordinate: absent` in its `schema-24/backup.json`, so no saved coordinate selects a version below 24. It cannot stay on 0.93.x with writing stopped. ADR-0692's procedure for such a repository goes below 0.93.0, so it is gone too (next item), and the repository has no rollback of the writer.
- **Go below 0.93.0: no longer possible.** _Amended on 2026-12-23._ This replaced each repository's `events.sqlite` from its `schema-24/` copy and dropped every event recorded after activation. Activation no longer makes that copy, and `lervo upgrade` removes the one an earlier release left in the rollback point (ADR-0651, Amendment of 2026-12-23). Stay on 0.93.0 or later.
- **Never use `lervo event-contract rollback` for this.** It returns the writer to version 1, and the host resident's next scan activates 24 again with a fresh backup that replaces the saved coordinate.

## Consequences

- A repository records turn rule checks, launch deliveries, and memory measures once its writer selects 24. ADR-0726's four-week report counts from that activation.
- The next schema needs no separate target change: shipping its readers raises the target, and activation holds until every reader reads it.
- An activation keeps only `event-contract.json`, when there was one, and `backup.json`. Until 2026-12-23 it also kept a full `VACUUM INTO` copy of the event store (ADR-0651).
