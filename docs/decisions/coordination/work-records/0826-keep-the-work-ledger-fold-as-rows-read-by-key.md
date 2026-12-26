# ADR-0826: Keep the work ledger fold as rows read by key

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) (how a process reads the ledger it folds)
Amended by: [ADR-0830](0830-keep-each-codes-work-ledger-fold-in-its-own-file.md) (sections 1 and 6)
Amended by: [ADR-0836](0836-fold-plan-items-into-the-kept-work-ledger-fold.md)
Related: [work records: a kept fold](../../../specifications/knowledge/work-records.md), `pli_c7df2503` (the kept fold), `pli_d5b8519c` (kept during `lervo upgrade`), `pli_2ca233a9`, `pli_a242cd5b` (what changed since)

## Context

Since pli_c7df2503, a new process starts from the fold kept beside the store, in `<data directory>/work-ledger/fold.json`, and folds only the work events written after it. That file holds every record ever made and every side map keyed by those records. A process parses all of it before it can answer:

| Store                                       | Records | Open   | Fold file | Start from the fold |
| ------------------------------------------- | ------- | ------ | --------- | ------------------- |
| Copy of the owner's store, 2026-12-17       | 3,624   | 139    | 6.34 MB   | 55 to 378 ms        |
| Synthetic store, ten copies of that history | 36,070  | ~1,390 | 60.3 MB   | 1.0 to 3.0 s        |

In the owner's store, 96% of records have ended (2,621 done, 610 cancelled, 254 aside). Their bodies are 4.5 of the 4.6 MB of records. The side maps keyed by record, session, or message add another 2.1 MB, and every one of them also grows with history.

Two more costs grow with the whole ledger:

- `foldWorkLedger` copies all 22 maps for every call. `WorkDraft.add` calls it once per event of a move, so a move with 4 events copies 4 × 22 maps of every record ever made.
- The file has a 64 MiB bound. About eleven times the owner's current history, no fold is kept, and every process reads every work event again: 227 to 287 s on the synthetic store.

Cause in one sentence: the kept fold is one value that a process must read whole, so a start costs time in every record ever made, not in what the command shows or changes.

The owner rule `rule_e340d7b8` names this a defect: a command's cost must follow what it shows or what changed, never accumulated history.

## Decision

### 1. Rows, not one value

The kept fold becomes a SQLite file, `<data directory>/work-ledger/fold.sqlite`, which replaces `fold.json`. It is still a rebuildable projection: removing it costs one full read, and nothing else depends on it.

- `fold_entries(map, key, seq, position, value)` holds the values of each ledger map and set, one row per key and keep, unique by `(map, key, seq)` and indexed by `seq`. `seq` is the store sequence the keep folded to. `position` is the key's insertion place, so iteration keeps the order of a map folded in memory. A null `value` means the key was deleted at that keep. A set's value is `true`.
- `fold_links(kind, target, item_id)` holds the kept links (section 3). `kind` is `<map>:<link>`. A record's parent and reviewed record never change, but its worker can, when its work is handed over. A link row is written once for each target a record had, and has no `seq`; section 3 says why an old one is harmless.
- `fold_heads(seq, event_id, event_hash, kept_at, head)` holds one row per keep. `head` is small JSON: `changes`, and for each map its size, its next position, and the members of its kept indexes (section 3).
- `fold_meta` holds the schema version, the identity of the code that wrote the rows (`WORK_LEDGER_FOLD_MODULES`, as in `fold.json`), and `pruned_to`, the head below which replaced rows are gone (section 5).

The file is in WAL mode, and a checkpointed log is cut back to 4 MiB. Without the cut, the log of a first keep, which writes every row in one transaction, would stay as large as the fold.

### 2. A read takes rows at or before its head

A process adopts the newest head and checks its last event against the store, by sequence and hash, as it does now. A row is visible to that read when its `seq` is at or before the head's. A lookup takes the newest visible row of its key.

- Another process can keep a newer head at any time. Its rows have a later `seq`, so they never change what an earlier read sees. No read holds a SQLite transaction open, and a long-lived server never pins the write-ahead log.
- The read folds the work events after its head in memory. Each ledger map is a `LayeredMap`: the changes folded since the head, over the rows. `foldWorkLedger` copies those changes, not the history. A ledger folded without a file, as in tests and a store's first read, keeps every key in memory.
- A read remembers at most 4,096 looked-up rows of each map, so repeated lookups of one key read SQLite once and the memory of a long-lived read stays bounded.

### 3. What a command lists comes from small indexes

Most readers list a few records and look up others by ID. Two things decide whether a list costs time in history:

- **Kept indexes.** The head keeps the members of two indexes, in the map's order: `records.indexed("open")`, the records whose state is `open`, and `waits.indexed("held")`, the waits not yet ended. A member's value is still read by key. The domain reads them through `openRecords(ledger)` and the waits and next-step modules.
- **Links.** `records.linked("parent", id)`, `records.linked("reviews", id)`, and `records.linked("workerConversation", workspaceId)` read `fold_links` and the links folded since the head. A read keeps only the link rows whose record still has that target, so a stale row is harmless. The domain reads them through `childrenOf`, `reviewsOf`, and `workedIn`.
- **Ranged links.** `linkedFrom(link, from)` reads the keys whose target is at or after `from`, in the targets' string order. `changedOrder` links each record to its place in the store's order, written as 16 zero-padded digits so the string order is the number order. `changedAt` links each record to the ISO time it last changed. `changedAfter` and `changedSince` (`work-record-changes.ts`) read them, so a read of what changed since a place or a time costs the records changed since. A record changed again leaves its old link row behind; the read drops it because the record's current value no longer names that target.

Iterating a whole map, as `records.values()` does, still gives every key in order, closed records included. It reads every visible row. A test (`work-ledger-kept-reads.test.ts`) builds a 200-turn history, serves it from rows whose whole read throws, and checks that `lervo work list`, `lervo work next`, and the moves (name next, wait, done, return, assign) give the same answers as a fold in memory. It also checks that a move judges whether a conversation's work is finished without a whole read, and that a keep after a move writes fewer than 60 rows. The paths that still read a whole map are listed in section 7.

### 4. When a fold is kept

A read keeps rows once it has folded 500 work events past its head, as now. `lervo upgrade --apply` keeps them however few it folded (pli_d5b8519c). One keep writes a row for each key that changed since the read's head, the new links, and the new head, in one transaction. Its cost follows the changes, not the history. A keep starts with `BEGIN IMMEDIATE` and checks that the newest head is still the one its read started from. When another process kept a head in between (`moved`), the read adopts that head, folds what is past it, and keeps once more; a second move is left to the other process and noted as `busy`. A keep that waits more than 2 s for SQLite's write lock is not kept (`busy`), and the read goes on without it.

### 5. A bound on the file

Each keep also prunes, in the same transaction:

- every head but the newest whose next head was kept more than 1 hour ago;
- every row that a newer row of the same key at or below the oldest remaining head replaces, and every deletion row there. It reads only the rows kept since `pruned_to`, the head it pruned to last, and then moves `pruned_to` up.

A head stays readable for 1 hour after a newer one is kept. A read adopts the newest head again after 30 minutes, half of that. A lookup more than 1 hour after its read adopted a head fails with `work_ledger_fold_pruned` and never answers from a partial history. So the file holds the current values plus at most one hour of replaced ones, and it grows with the ledger, not with each keep.

### 6. A fold that does not belong to this store or code

The file is not read in these cases:

- the newest head's last event is not in the store with the same hash, so the store has another or a shorter history; the read folds from the start, and its keep replaces every row;
- `fold_meta` names other code or another schema version; the next keep replaces every row;
- the file is not a database, or SQLite finds it corrupt; a process that may write removes it and makes it again, and a read-only one reads from the start.

The folder must be a directory, not a symbolic link. A keep checks that the file at the fold's path is the one its process opened; when it was removed or replaced, it opens the path again.

A process whose fold modules an install has since replaced keeps nothing (`superseded`), as now.

### 7. Paths that still read whole maps

After this change, `lervo work list`, `lervo work next`, every move, the work each prompt is shown, the hook before each tool call (`workChangedElsewhere`), and each turn's judgment (`workClosedSince`) read no whole map of records or waits. Whether the owner holds work for its delegate (`ownerHoldsWork`) is read from the open-records index. The last two read the `changedOrder` and `changedAt` ranged links (section 3); they were left to follow-up `pli_a242cd5b` at first, and this change takes them in because the measurements in "Measured results" showed `workClosedSince` slower at ten times the history than before.

These still read a whole map. The live counts are from a copy of the owner's store on 2026-12-18 and from the synthetic store with ten times its history:

| Path                                                                  | Map                   | Runs                                          | Live keys (owner, 10x)                             |
| --------------------------------------------------------------------- | --------------------- | --------------------------------------------- | -------------------------------------------------- |
| `conversationParties`, `agentParties` (`partiesWhere`)                | `records`             | a conversation's close, an agent's retirement | 3,624, 36,240                                      |
| agent memory growth (`agent-memory-growth-work.ts`)                   | `records`             | once per memory cycle                         | 3,624, 36,240                                      |
| `pushedLandingCommits` (`work-record-pushed.ts`)                      | `pushed`              | the work room's landing look                  | 118, 1,180                                         |
| `limitCleared` (`work-record-turns.ts`), the work room's records pass | `holds`, `sessions`   | a turn's end, the work room                   | 190 and 212 in both: one per party or conversation |
| `unbackedParties` (`work-record-names.ts`), the work room's words     | `unbacked`, `reached` | a conversation's close, the work room         | 7 and 18 in both                                   |

None of them runs on a path a person waits on for each tool call or turn. The first two run on rare events. The rest grow with parties and conversations, not with records.

### Rejected: drop ended records from the fold

Settling records out of the ledger once they have ended and nothing open refers to them was the first plan. An audit of the 185 places that read the ledger rejected it. 98 read only open records. 53 look up records by ID that may have ended. 15 iterate ended records. 19 read side maps of ended records. Some examples:

- `approvedCommitsOf` and `words` need every review of a record.
- `partiesWhere` needs every party ever named. `conversationWorkFinished` did too, until the `workerConversation` link (section 3).
- A dropped ID that came back at revision 1 would be accepted, where a full fold refuses it.
- `messages` and `changedOrder` entries left behind would make `records.get(...)!` throw.

Rows read by key keep the ledger the same as a full fold, and only change what a read costs.

### Rejected: a faster encoding of the same file

`v8.deserialize` or a binary form would cut the constant, but a start would still cost time in every record.

### Rejected: hold a read transaction for a consistent view

A SQLite read transaction gives a consistent view. But the work room and the context server live for hours, and an open read pins the write-ahead log, so the log grows with every keep. Rows keyed by `seq` give each read the same view without one.

## States, privacy, and failure meaning

- `fold.sqlite` holds the same record bodies, titles, and digests that the event store and `fold.json` hold, with mode `0600` in a `0700` folder. It holds no event payload that the ledger does not.
- `work_ledger_fold_unkept` keeps its reasons. `over_bound` no longer occurs, because rows have no size bound; only a note an earlier release wrote names it, until the next keep removes the note. `unencodable` still occurs when a value does not encode as JSON. `busy` is added: SQLite's write lock was held for more than 2 s, or another process kept a head twice while this read caught up. `unwritable` carries SQLite's code by name (for example `SQLITE_FULL` or `SQLITE_READONLY`) or the file system's code.
- `work_ledger_fold_pruned` is a thrown error, not a state. A long-lived read never holds a head long enough to see it, so it means a caller kept a ledger object for more than an hour.
- `fold.json` is removed when a process that may write first opens `fold.sqlite` after the upgrade. No other migration is needed, because the first read after an install refolds in either case (pli_d5b8519c).

## Consequences

- A start opens the file, reads one head, checks one event, and folds the events since the head. Lists cost time in open records, held waits, and the links asked for.
- A move's fold copies the changes since the head, not 22 maps of history.
- No size bound makes the fold disappear. The file has a pruning bound instead.
- `WorkLedger.records`, `WorkLedger.waits`, `WorkLedger.changedOrder`, and `WorkLedger.changedAt` become an `IndexedMap`: a `ReadonlyMap` with `indexed(index)`, `linked(link, ...targets)`, and `linkedFrom(link, from)`. Every other field keeps its type.
- The 15 places that iterate ended records keep their answers, because iteration still gives every record. Only their cost is named in section 7.

## Verification

- An equality test folds the same events in memory and through rows, keeping at random points across fresh reads, and compares every map, order included.
- A test serves a history from rows whose whole read throws, and checks that `lervo work next`, `lervo work list`, a move, and the finished-conversation check answer as a fold in memory does (section 3).
- The same test checks that `workChangedElsewhere`, from a place in the order and from a time, and `workClosedSince` answer as a fold in memory does for three agents, with fewer than 100 row lookups each.
- Timings before and after this change, on a copy of the owner's store and on the synthetic store with ten times its history, in "Measured results".
- Tests for each part of sections 5 and 6: a replaced store, other code, a pruned head, a held write lock, and two keeps at once.

## Measured results

On 2026-12-18, a start from the kept fold took 127 / 264 ms (median / p95) before and 16 / 32 ms after on a copy of the owner's store, and 994 / 2,910 ms before and 140 / 527 ms after at ten times its history. A start and then each turn's judgment took 1,046 / 3,139 ms before and 175 / 547 ms after at ten times the history. Listing open records and reading what changed since a time are slower on their own at ten times the history, and faster as a path. Whether the first read with no kept fold changed at ten times the history is unknown. The conditions, every path, and the first reads are in [kept fold performance](../../../specifications/knowledge/work-records/kept-fold-performance.md).
