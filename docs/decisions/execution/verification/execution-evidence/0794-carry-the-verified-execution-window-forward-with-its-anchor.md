# ADR-0794: Carry the verified execution window forward with its anchor

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0778](0778-resume-execution-evidence-verification-from-a-recorded-anchor.md) (a resumed collection no longer reads its window newest first)
Amended by: [ADR-0813](0813-extend-the-carried-execution-window-from-its-own-head.md) (the window is carried from the event its header names, not only when that is the anchor), [ADR-0834](0834-read-only-the-carried-window-members-a-reader-can-use.md) (a reader with smaller bounds reads only its own tail, and a write trims from kept totals), [ADR-1199](../../../knowledge/maintenance/preparation/following/1199-answer-a-cited-unit-from-an-index-of-the-evidence-window.md) (the file holds the units of its members and of the verification results too, and a lint brings the window forward without reading the members it holds)
Related: [ADR-0437](../../../knowledge/repository/0437-stream-validated-recent-execution-evidence.md), [ADR-0554](../0554-bound-what-a-reader-retains-never-history-length.md), [ADR-0776](../../../operations/trace/0776-read-attentions-knowledge-lifecycle-as-recorded-for-its-revision.md), `pli_76f2dada`

## Context

ADR-0778 made a collection resume after a recorded anchor: it validates only the execution events appended since, then reads its whole window again newest first through the type index and validates each member again. The appended part is small. The window is not. Repository policy sets it, and `~/Lervo/lervo` allows 131,072 events and 128 MiB, so the four pages of the lifecycle compilation hold up to 131,072 events and 64 MiB.

A CPU profile of `lervo terminal status` in `~/Lervo/lervo` on 2026-12-09 spent 6.08 s in `collectLocalKnowledgeSources`, 5.71 s of it reading the window newest first. The lifecycle cache rarely spares that read: its key covers the supplemental sources, and execution events are appended during every turn. Stop, `lervo terminal status`, and the first attention of a revision pay it.

## Decision

A collection keeps the window it verified beside its anchor and extends it with the events appended since. It does not read the window again.

### The carried window

`.lervo/state/knowledge/execution-evidence-window.sqlite` (directory 0700, file 0600, WAL) holds one window:

- a `header` row: the source adapter, the project, the `seq`, event ID, and hash of the head the window runs through, and the count and byte bounds it was kept within;
- a `members` row per event, oldest first by an increasing position: the event ID, its type, the source content, and the content's SHA-256.

It holds the same content the collector returns as evidence, under the same privacy validation. Losing it costs one newest-first read.

The file keeps the shape of its tables in SQLite's `user_version`, now 2 (ADR-1199). A build that changes the tables changes the shape too. An empty file gets this build's tables and shape in one `BEGIN IMMEDIATE` transaction, so a file another connection is creating is never read as one of another shape. A file of another shape, including a file written before the shape was kept, is a window that does not hold. Its tables are dropped and made again, empty, in that same transaction, and the collection reads newest first. The file itself stays: removing it failed the collections that had it open with I/O errors and missing tables, 7 and 18 of 90 concurrent collections in Bora's probe on #1837, where making the tables again in place failed none. Without the shape, a window of another build's tables would fail every write as a defect and stop every collection (Bora, #1837).

### When a collection carries the window

A collection uses the carried window only when ADR-0778 lets it resume and all of these hold:

- the header names the source adapter, the project, and exactly the anchor's `seq`, event ID, and hash;
- its bounds are at least the bounds this collection asks for;
- the member positions form one unbroken run, and every member's content matches its hash;
- the store still holds the newest member, and the collector derives the same title and content from it.

Otherwise the collection reads the window newest first, as ADR-0778 specifies, and records it.

The collection reads the header and the members in one read transaction, so both come from one snapshot. Read apart, a collection that moved the window between the two reads would pair a header through the anchor with members through a later head, and the events between the two heads would be appended twice.

### What a carrying collection does

1. `visitEventSnapshot` starts after the anchor, as before. An `ExecutionEventWindow` within the carried bounds observes and validates each execution event appended since.
2. When the appended events fit the carried bounds, the window through the head is the longest suffix of the carried members followed by the appended events within those bounds. When they do not fit, the appended events alone are the window. Either is the window a full walk keeps, because that window is the longest suffix of the selected events within both bounds.
3. A collection that asks for smaller bounds returns the longest suffix within its own bounds and keeps the larger window. The recent window of 4,096 events is served from the lifecycle pages this way, and the pages are not shrunk by it.
4. The collection deletes the members that left the window, inserts the appended members, and moves the header to the head, in one `BEGIN IMMEDIATE` transaction. It applies the change only while the header still names the anchor it read. A collection that raced it has already moved the window, and this one writes nothing. A full walk or a newest-first read replaces the whole window. A file that holds no usable database (`SQLITE_CORRUPT` or `SQLITE_NOTADB`) is discarded before a replacement; only such a file is removed, and a failure of the replacement's own write throws as itself. A lock another connection holds leaves the window to that writer. Any other failed write, such as a permission, an I/O error, a full disk, or a defect, throws as itself (pli_53a2e60e).

A carrying collection costs time linear in the events appended since the anchor, plus one sequential read of the carried rows. It writes only the members that enter and leave.

### Where the window is kept

The window is kept when a collection reads, not when an event is appended. An append-time digest or window, as `pli_76f2dada` first proposed, was rejected in ADR-0778 for adding a second writer to every append. It would also need the policy bounds at append time, and a later collection can ask for different bounds. A collection already holds the verified appended events in memory. Carrying them forward keeps one writer for the event log, leaves the append path unchanged, and gives the gate the same O(new events) cost.

### What changes in the guarantee

Under ADR-0778, each execution event was validated when a collection first read it, whenever it was in the window, and at the daily full walk. Now an event in the window is validated when a collection first reads it and at the daily full walk. In between, a carried member relies on its content hash in private state and on the append-only store. The store's own check still runs for the newest member, and the anchor's event still has the hash it had.

A privacy policy change that does not change the adapter identifier applies to carried members at the next full walk. Under ADR-0778 it applied to them at the next collection. Appended events are checked against it at once.

## Events, states, privacy, and failure meaning

- No event or schema changes. The window database is private, rebuildable state under `.lervo/state/knowledge/`. It holds execution evidence the collector already validated and returns, never raw event payloads. In `~/Lervo/lervo` it is about 22 MB for the 20,000-event default bound and about 54 MB for the lifecycle pages under the repository's 64 MiB bound.
- A carried window that does not hold is not a failure. It only costs one newest-first read. That covers a header or member that does not match, a lock another connection holds, a file that holds no usable database, and a window of another shape, whose tables are made again.
- Any other failure to open, read, or write the window, such as a permission, an I/O error, a full disk, or a defect, fails the collection as itself, and the caller classifies it as an operational failure (ADR-0649). Treating it as a window that does not hold once let a statement Node 22.13 finalized under its rows pass, unseen, as a newest-first read on every collection (pli_53a2e60e).
- Unsafe evidence or a broken link after the anchor fails the collection with `knowledge_evidence_source_invalid`, as before. The anchor and the window are not advanced.

## Alternatives

- **Keep the window as one JSON file.** Rejected: every collection would rewrite the whole window, about 50 MB in `~/Lervo/lervo`, to add a few events.
- **Keep a digest of the window at append time.** Rejected for the reasons above.
- **Shrink the lifecycle window.** Rejected: the repository policy chose it, and the cost was the repeated read, not the size.

## Verification

- `packages/repository-knowledge/test/verified-execution-window.test.ts`: over two later hours, a carried collection reads no window newest first, reads only the appended events forward, and returns the full walk's window with count, byte, and no binding bound, and when the appended events alone overflow the window. The database then holds exactly the returned window. A window with an event too large for the byte bound is carried like the full walk. The recent window is served from the larger page window, and the pages carry on after it. A changed header hash, project, or smaller bound, a member that does not match its hash, a member missing from the middle, a newest member the store does not hold under a matching hash, and a file that is not a database each make the next collection read newest first and the one after carry again. When another collection moves the window between the header read and the members read, the collection still returns the full walk's window without a repeated event. Reading the two apart, skipping the unbroken-run check, skipping the discard of an unusable database, or keeping the members that left the window makes these tests fail. A defect while reading the members or while writing them, and a window file without permissions, throw from the collection and through `operationalFailures: "rethrow"`, and become `knowledge_evidence_source_invalid` without it; the next collection carries the window again. Turning such a read or write failure into no window, or treating an unusable database as a failure, makes the test fail. A window whose tables lost a column under another shape, and one written before the shape was kept, are read newest first once and carried again after. A write that replaces an unusable file and then fails throws from the collection; swallowing it, keeping a window of another shape, or no longer checking the shape makes these tests fail. A connection that has the window file open while a collection meets another shape keeps the same file, reads this build's tables and the window just written, and the next collection carries it; removing the file instead makes that test fail. A test pins the text of the tables and their indexes to the shape, so changing them without a new shape fails it. `packages/sqlite-connection/test/sqlite-connection.test.ts` shows that only a file that holds no database counts as unusable, not a held lock or a file the process cannot open.
- On this Mac, against the `~/Lervo/lervo` store of more than 252,000 events with the anchor in a temporary directory, the page collector was timed with the default bound of 20,000 events and with the repository's bound (48,484 sources within 64 MiB). A full walk took 6,886 ms and 5,805 ms. A resumed collection that read the window newest first took 747 ms and 1,086 ms. A carrying collection took 60 ms and 93 ms, and 46 ms and 94 ms the second time. Carrying and reading newest first returned identical pages. The load average was between 16 and 21.
- Whole commands in `~/Lervo/lervo` do not show the difference while the lifecycle cache holds: in three alternating rounds, `lervo terminal status` took 1.0 to 2.6 s and `lervo application attention --json` 1.9 to 2.7 s with both the installed v0.96.0 and this change. The window read is paid when that cache misses, which execution events appended during a turn cause on Stop.
