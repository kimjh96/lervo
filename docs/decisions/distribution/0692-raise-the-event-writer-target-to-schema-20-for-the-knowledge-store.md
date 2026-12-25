# ADR-0692: Raise the event writer target to schema 20 for the knowledge store

Status: `accepted`
Decision date: 2026-12-01
Amended by: [ADR-0694](../coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) (the Hub no longer moves first; readers are the CLI, the host resident, and the Node), [ADR-0759](0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md) (the target is the newest schema the release reads, and the rollback floor 0.93.0)
Amends: [ADR-0650](0650-raise-the-event-writer-target-to-schema-16-after-its-readers.md) (the target, and the rollback floor)
Related: [ADR-0687](../knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0669](../execution/providers/hooks/0669-keep-turn-evidence-for-cached-base-and-stop-less-turns.md), [ADR-0679](../execution/orchestration/0679-hold-only-uncommitted-changes-and-narrow-the-lease-at-a-turns-end.md), [event envelope compatibility](../../specifications/execution/events-and-privacy/event-envelope-compatibility.md)
Amended by: [ADR-0651](../operations/storage/0651-prune-superseded-event-writer-backups.md) (since 2026-12-23 a backup holds no copy of `events.sqlite`, so the rollback below 0.77.0 that replaces the store from it is gone)

## Context

The knowledge store writes only once a repository's writer is at schema 20. Its versions, deliveries, observed deliveries, and acknowledgements are all store events. `lervo upgrade` still converges on 16. Without a raised target, 0.77.0 delivers owner rules but records none of it: no delivery, no used share, no observed delivery.

Schema 19 is frozen as 0.76.0 shipped it. 0.76.0 lists 19 among its readers and accepts `lervo event-contract activate --schema-version 19`. If 19 changed later, a 0.77 writer would pass the activation check against 0.76 readers that then refuse the new fields. Knowledge store changes after 0.76.0 are schema 20, which adds no event type.

## Decision

1. **The target is `knowledgeStoreWriteEventSchemaVersion`, 20.** `lervo upgrade`, the host resident, and onboarding converge on it. Every configured reader must report 1 through 20: the Node, the Hub's capability report, and the hook runtime published by an install at least as new as the activating CLI. A 0.76.0 reader reports 1 through 19, so it holds activation with `event_writer_activation_blocked` before any backup or write. The backup goes to `.lervo/data/event-writer-backups/schema-20/`.
2. **The Hub moves first.** A follower installs a published release and runs `lervo upgrade` on its own. The Hub must already read 20, or each repository holds until the Hub does. That hold is expected attention, not a failure. It clears on the next `lervo upgrade` after the Hub moves.
3. **The writers of 17 and 18 open too.** Each checks the selected writer version, so none has written in a repository yet:
   - 17 (ADR-0669): `terminal.turn.cached_base_observed` at a cached-base Stop (`terminal-cached-base-turn-record.ts`), the settlement of a turn a cached-base prompt ended (`terminal-session-start-hook.ts`, `terminal-unobserved-turn-end.ts`), and expired turns after six hours (`terminal-turn-expiry.ts`). Tests at writer 17 cover each, and each records nothing below 17. On the first pass after activation, a turn left open for more than six hours is recorded once as expired. That record is true.
   - 18 (ADR-0679): `assignment.lease.narrowed` at a turn's end (`conversation-lease-events.ts`). Below 18 the narrowing commits without its event; from 18 it carries the event. Covered at writer 18.
     None of these needs a gate beyond the writer version.
4. **19 and 20 share one store.** A repository that activated 19 by hand under 0.76.0 keeps its schema 19 knowledge events, and 0.77 continues the store at 20. The fold reads both in order. A 0.76.0 delivery, which names no adapter, counts under `unknown`.

### Rollback

The rollback floor is now 0.77.0. Once anything writes 20, a 0.76.0 reader refuses that history as `event_schema_unsupported`. This holds for a repository's event store, the Hub's, and the host's knowledge store, which no activation backs up.

- **Stop writing 17 through 20 and stay on 0.77.x.** Follow ADR-0650's procedure:
  1. Copy `schema-20/` outside `.lervo/data`.
  2. Run `lervo host upgrade --follow --pause`.
  3. Restore its `event-contract.json`, which selects 16.
  4. Restart the host resident and every long-running Lervo process.
  5. Check that `lervo event-contract status --json` selects 16.
     History written at 17 through 20 stays, and every 0.77.0 reader reads it.
- **Go below 0.77.0.** First stop writing as above. Then replace each repository's `events.sqlite` from its `schema-20/` copy, which drops every event recorded after activation. Move the host's knowledge store directory aside. The Hub keeps the schema-20 events it received, so lowering it means restoring its database from the backup taken before its 0.77 switch. Lower the CLI and the Hub last. Use this only when 0.77.0 itself cannot run.
- **A repository that 0.77 activated from writer 1** has `coordinate: absent` in its `schema-20/backup.json`, so no saved coordinate selects 16. It cannot stay on 0.77.x with writing stopped. Removing the coordinate returns it to writer 1, and on a local-only checkout the host resident's next scan activates 20 again. Its only rollback goes below 0.77.0:
  1. Pause the follower and stop the host resident service before anything else.
  2. Replace `events.sqlite` from the `schema-20/` copy and remove `.lervo/data/event-contract.json`.
  3. Finish as in "Go below 0.77.0": move the host's knowledge store directory aside, restore the Hub from its backup taken before the 0.77 switch, and lower the CLI and the Hub last.
     On a local-only checkout, 0.76.0's resident then activates its own target, 16. A Node-served checkout reaches 16 only through `lervo upgrade` or the resumed follower.
- **Never use `lervo event-contract rollback` for this.** It returns the writer to version 1. On a local-only checkout, the knowledge resident's next scan then activates 20 again and takes a fresh backup, which replaces the copy that selects 16. With a Node and the Hub, the resident holds, and background knowledge stops.

## Consequences

- A repository records deliveries, used share, and observed deliveries once its writer selects 20. Until then, delivery works from the repository's rule files and records nothing. A deployment reports "on" only for a repository whose coordinate selects 20.
- Before 0.77.0 publishes, the Hub must report 20. Deployment rebuilds the Hub from the tagged commit and switches it before the release is public.
- Each activation keeps another full `VACUUM INTO` copy, `schema-20`. ADR-0651 prunes the superseded copies.
