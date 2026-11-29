# ADR-0680: Hold a project's event writers with a store-move marker

Status: `accepted`
Decision date: 2026-11-29
Related: [ADR-0681](0681-carry-a-nodes-event-history-into-another-checkout.md) (the history move that writes the marker), [ADR-0602](../../../knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) (commits notify under the same write lock)

## Context

ADR-0681 copies a checkout's event store into another checkout while the old Node is stopped. The Node is not the only writer. Terminal hooks record every turn, and CLI commands record their work, in both checkouts. If any of them commits during the copy, the copy is stale, or a fresh store appears where the copy must land.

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

### Precondition: no writer on older code runs

The gate binds only code that has it. Installing a release does not restart every process. The ADE core link (`lervo application serve --stdio`) restarts only with the app, and a host service or a Node keeps the runtime it started with. Such a process appends to either checkout without reading the marker. A record it writes into the old checkout after the copy would then be stranded there.

So a history move refuses while such a writer runs. Plan and apply scan the host's process table (`ps` under `LC_ALL=C`) for Lervo processes:

- Every host-wide kind counts: the ADE core link, the knowledge host, the release follower, the terminal context server, and the repository replica coordinator.
- A scoped process counts when it writes one of the two checkouts. That is a Node by its configured root, a Node knowledge worker by `--root`, and a CLI or hook process by its working directory. A process whose root cannot be read counts.
- Two pointers count as well, because new processes start from them: the host's current hook runtime and the `lervo` on PATH.

A process honors the marker when the bundle directory of the code it loaded names `store-move.json`. Every bundle that writes events includes the gate, and the gate names that file. The terminal context supervisor detects its server mode the same way. The bytes on disk show what a process loaded only if they have not changed since it started. Not every bundle directory is content-addressed: a checkout's `dist/` is rebuilt in place. So for each process the scan reads the inode change time (`ctime`) of its entry file and of the bundle that names the marker. If either changed in a later second than the process started, the code it loaded is unknown, and it counts. The modification time is not used, because packaging preserves it. A process that started through a symbolic link changed in a later second counts the same way. The check errs toward refusal. A change that keeps the content also counts: a mode change, a new hard link, or an extended attribute added or changed. On macOS any extended-attribute change updates `ctime`, and installed files carry extended attributes (`ls -l` shows `@`). Hard links are rare, because an install copies its files instead of linking them to the pnpm store; the 0.72.0 and 0.73.0 installs' `bin.js` each has one link.

The Node being moved is left out of the plan's scan, with every process it started, because the move stops it first. Inside the freeze, after the markers are written and the writers drained, the carry scans again with nothing left out. A writer found then, or an unreadable table, undoes the move before anything is copied.

The Lervo session host is not listed. It keeps its own conversation store and writes no event store, and the hooks of the sessions it hosts run the host's current hook runtime, which is checked. A checkout's generated hook launcher is skipped for the same reason.

Refusals report each writer by pid, kind, CLI version (`null` when its path names none), and whether its marker support is `missing` or `unknown`, together with how to put it on the installed release. A command line or a path outside the scan never leaves it.

### Restore

`lervo repository node move-history restore --root <checkout> --write` undoes a marker in one checkout:

- `moved`: the marker is removed, and the checkout accepts writes again. Its history then diverges from the checkout the Node moved to. This is the undo that ADR-0681's effect notice names.
- `moving`, when the recorded mover no longer runs: a `source` marker is removed. A `target` gets its quarantined store back, and whatever was carried is kept beside it as `carried-data/`.
- `moving`, while the mover may still run: refused with `node_history_move_in_progress`. A mover on another host or in another process namespace counts as possibly running.
- No marker: nothing changes, and the result is `none`.

## Events, state, and failure meaning

No event is added. The marker holds no record content. A `moved` marker names the new checkout's path, on this host only.

New event store refusals:

- `project_store_moving`: a history move holds this store, or its marker cannot be read. Nothing was written. Retry after the move ends.
- `project_store_moved`: this checkout's history was carried elsewhere. Nothing was written. Work in the checkout it moved to, or run restore.

New restore failures, each with fixed text: `node_history_move_marker_unreadable` and `node_history_move_in_progress`. Neither changes anything.

New move refusals, raised by plan, by apply's second plan, and inside the freeze:

- `node_history_move_stale_writer_running`: at least one listed writer runs code without the gate. Nothing was copied, and inside the freeze the move was undone.
- `node_history_move_writers_unreadable`: the process table could not be read. Nothing was copied, and inside the freeze the move was undone.

## Compatibility

A CLI or Node runtime without this decision ignores the marker. The precondition above keeps a move from starting while one runs. As a last line, ADR-0681 rereads the source head before it records a move, so a write that still slips past undoes the move instead of being lost.

## Verification

Focused tests with real SQLite stores show:

- A `moving` marker, in either role, refuses appends, outbox writes, and writable opens, while reads and read-only opens still work.
- A `moved` marker refuses with `project_store_moved`. An unreadable marker refuses as `moving`. Removing the marker lets the same handle append again.
- During an ADR-0681 copy, a hook-style append in either checkout is refused with `project_store_moving`.
- The scan parses `ps` lines whose paths contain spaces. It reports old writers of either root and every host-wide one by pid, kind, and version only, and passes current code. It leaves out the moved Node and its children but not another Node of the same root. It counts a link changed after start, but not one set in the start second, and it counts a bundle rebuilt in place after the process started. It checks both pointers. An unreadable table refuses.
- A stale writer blocks the plan and an unreadable table blocks it too. Either one found inside the freeze undoes the move and restarts the old Node unchanged.
- Restore removes a moved marker, after which the old checkout appends again. It refuses an interrupted move while its mover runs, then undoes both checkouts once the mover is gone.
