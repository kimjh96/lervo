# ADR-0680: Hold a project's event writers with a store-move marker

Status: `accepted`
Decision date: 2026-11-29
Related: [ADR-0679](0679-carry-a-nodes-event-history-into-another-checkout.md) (the history move that writes the marker), [ADR-0602](../../../knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) (commits notify under the same write lock)

## Context

ADR-0679 copies a checkout's event store into another checkout while the old Node is stopped. The Node is not the only writer. Terminal hooks record every turn, and CLI commands record their work, in both checkouts. If any of them commits during the copy, the copy is stale, or a fresh store appears where the copy must land.

All of these writers open and commit through one class, `SQLiteEventStore`. The Node, the hooks, and the CLI share it.

## Decision

### The marker

`<repository>/.lervo/data/store-move.json` sits beside `events.sqlite`. It is owner-only and has two states:

- `moving`: `role` (`source` or `target`), `moveId`, `startedAt`, and `mover`, the local process identity of the command that wrote it.
- `moved`: `moveId`, `movedAt`, `toRoot`, and `head`, the sequence and hash the history had when it was carried.

A history move writes `moving` in both checkouts before it copies. When it ends, it removes the target's marker and turns the source's into `moved`. When it is undone, it removes both.

### The shared writer enforces it

`SQLiteEventStore` checks the marker in two places:

- When it opens a writable store. Opening may create the file or run migrations, so a held store refuses the open too.
- Inside every write transaction, after `BEGIN IMMEDIATE` takes the write lock and before any row is written.

A `moving` marker refuses with `project_store_moving`. A `moved` marker refuses with `project_store_moved`, and its message names the restore command. A marker that cannot be read refuses as `moving`, never as absent. Read-only opens and reads are not checked, so the mover and an operator can still inspect a held store.

Because the check runs under the write lock, the mover can drain writers with one step. After writing the marker, it takes and releases the store's write lock once. Any commit that started before the marker has then finished. Any later commit sees the marker.

With no marker present, the check is one `lstat` per transaction.

### A refused hook turn stays unmanaged

A hook whose write is refused reports `event_persistence_failed`. It answers with degraded context, as for any persistence failure. The turn leaves no Lervo record. It is direct provider work that Lervo did not observe, so it stays `unmanaged` (Invariant 6). The closed set of hook failure reasons is an event schema value, and nothing can be recorded while the store is held, so no reason is added.

### Restore

`lervo repository node move-history restore --root <checkout> --write` undoes a marker in one checkout:

- `moved`: the marker is removed, and the checkout accepts writes again. Its history then diverges from the checkout the Node moved to. This is the undo that ADR-0679's effect notice names.
- `moving`, when the recorded mover no longer runs: a `source` marker is removed. A `target` gets its quarantined store back, and whatever was carried is kept beside it as `carried-data/`.
- `moving`, while the mover may still run: refused with `node_history_move_in_progress`. A mover on another host or in another process namespace counts as possibly running.
- No marker: nothing changes, and the result is `none`.

## Events, state, and failure meaning

No event is added. The marker holds no record content. A `moved` marker names the new checkout's path, on this host only.

New event store refusals:

- `project_store_moving`: a history move holds this store, or its marker cannot be read. Nothing was written. Retry after the move ends.
- `project_store_moved`: this checkout's history was carried elsewhere. Nothing was written. Work in the checkout it moved to, or run restore.

New restore failures, each with fixed text: `node_history_move_marker_unreadable` and `node_history_move_in_progress`. Neither changes anything.

## Compatibility

A CLI or Node runtime without this decision ignores the marker. ADR-0679 rereads the source head before it records a move, so such a write undoes the move instead of being lost. Installing this release on a host makes every writer there honor the marker.

## Verification

Focused tests with real SQLite stores show:

- A `moving` marker, in either role, refuses appends, outbox writes, and writable opens, while reads and read-only opens still work.
- A `moved` marker refuses with `project_store_moved`. An unreadable marker refuses as `moving`. Removing the marker lets the same handle append again.
- During an ADR-0679 copy, a hook-style append in either checkout is refused with `project_store_moving`.
- Restore removes a moved marker, after which the old checkout appends again. It refuses an interrupted move while its mover runs, then undoes both checkouts once the mover is gone.
