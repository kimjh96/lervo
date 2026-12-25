# ADR-0834: Read only the carried window members a reader can use

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0794](0794-carry-the-verified-execution-window-forward-with-its-anchor.md) (a reader with smaller bounds reads only its own tail, and a write trims from kept totals), [ADR-0813](0813-extend-the-carried-execution-window-from-its-own-head.md) (the same read applies to a window carried from its own head)
Related: [ADR-0778](0778-resume-execution-evidence-verification-from-a-recorded-anchor.md), `pli_e51f399e`

## Context

ADR-0794 keeps one carried window, and the reader with the largest bounds decides its size. On this Mac the paged knowledge worker keeps it within 131,072 events and 64 MiB. In `~/Lervo/lervo` on 2026-12-18 it held 62,854 members and 55,958,587 content bytes.

`lervo knowledge query` asks for 4,096 events and 16 MiB. It still read every member, hashed every member's content, and built a source for each, then returned the newest 4,096. A `lervo knowledge query` of the installed v0.102.0 under `--cpu-prof` spent 1,395 ms in `readCarriedExecutionWindow`. The query's cost grew with the worker's window, not with what the query uses.

A write had the same shape. It took the carried members and the appended events, kept the longest suffix within the kept bounds, and deleted the members that left. To know which left, it needed every member.

## Decision

A reader reads only the newest members within its own bounds. A write appends and trims the oldest members from totals the database keeps.

### What a reader reads

In the read transaction of ADR-0794, the reader reads the header, then the members newest first. It stops before the first member that would take it past its own event or byte bound. The members it read, oldest first, are its carried sources.

The conditions of ADR-0794 and ADR-0813 apply to the members read: their positions form one unbroken run, each matches its hash, and the store still holds the newest unchanged. A reader no longer checks members it does not read. Its result depends on those members only, so a damaged member outside its bounds does not change what it returns. The next reader whose bounds include that member finds the damage and reads the window newest first.

The reader with the largest bounds still reads the whole window, so the window is checked whole as often as that reader runs.

### What a write does

The `window_totals` table holds one row: the positions of the oldest and the newest member, the member count, and the content bytes. Member positions come from `AUTOINCREMENT`, so no position is used twice, and every build deletes only the oldest members. The members are therefore one unbroken run of positions, and any write that changes them moves the oldest position, the newest position, or both. The two positions name the member set the totals count. The head does not: a build before this decision replaces every member under the same head when its daily audit walks the whole history again.

- An **append** adds the appended members after the carried ones. It reads the totals when their positions match the members' minimum and maximum position, two primary-key lookups, and otherwise counts the members once. It adds the appended members, then deletes the oldest members until the window is within its kept bounds. It walks only the members it deletes, oldest first.
- A **replace** deletes every member and inserts the new window. A full walk, a newest-first read, or appended events that do not fit the kept bounds replace the window.

The header moves to the head, and the totals to the members, in the same `BEGIN IMMEDIATE` transaction as the members. The race rule of ADR-0813 is unchanged: the change applies only while the header names the event the window was read through.

The reader returns the longest suffix within its own bounds of its carried sources and the appended events. Its carried sources hold that suffix's carried part, because they are the newest members within the same bounds.

### Cost

A reader's cost is linear in the members within its own bounds and the events appended since the header. A write's cost is linear in the members it inserts and deletes. Neither grows with the window another reader keeps. A window from a build before this decision has no totals row, so its first append counts its members once.

## Events, states, privacy, and failure meaning

- The window database gains the `window_totals` table. It holds counts and two member positions, no content. A build before this decision ignores the table. When that build changes the members, also under the same head, the positions no longer match, and the next append counts the members again.
- No event or state changes. A window that does not hold is still not a failure and costs one newest-first read.
- Unsafe evidence or a broken link after the header's event still fails the collection with `knowledge_evidence_source_invalid`.

## Alternatives

- **Keep one window per reader's bounds.** Rejected: it doubles the private state and the writes. Each extra window would also have to stay current on every collection.
- **Store the totals in the header row.** Rejected: a build before this decision rewrites the header row and would leave totals it did not update. A separate row that names the members it counts is ignored by that build and detected afterwards.
- **Name the counted members by the head.** Rejected: a build before this decision replaces the members under the same head after its audit expires. An append then trusted stale totals and silently returned a wrong window, 4 sources where the full walk has 20, or kept 350 members within a bound of 200 (Bora's review of #1804).
- **Shrink the window to the query's bounds.** Rejected: the paged worker needs the larger window, and ADR-0794 keeps it for that reason.

## Verification

- `packages/repository-knowledge/test/verified-execution-window.test.ts`, each with a count bound and a byte bound: a window kept within 200 events is carried, and a reader with smaller bounds reads one more member than it can use, nothing newest first, and returns the full walk's sources. The database still holds the full walk's large window. The next large collection carries it, again with nothing newest first. A window with no totals row, with totals that name other members, or that lost its oldest member is counted again and returns and holds the full walk's window. After a build before this decision replaces the members under the same head with a smaller window (20) or a larger one (200), ten appends each return and hold the full walk's window. Three appends after this decision's own writes count no members again.
- Five changes to the source each fail at least one of the tests: reading every member (2), trusting totals through another event (1), stopping one member early (7), never trimming on append (7), and keeping no byte total (1).
- After the review, five more each fail at least one test: trusting any totals row (4), always counting the members again (1), recording no totals (1), and leaving out the oldest (1) or the newest (1) position.
- [`execution-window-tail-read.json`](../../../../evidence/quality/execution-window-tail-read.json): copies of this Mac's window, 12 alternating runs per build and size, built packages at e9233ab6c and this change, `collectRecentExecutionEventSources` with the query's bounds against the live event store. The window collection's CPU time:

  | Window members | Base p50 / p95 | This change p50 / p95 |
  | -------------- | -------------- | --------------------- |
  | 16,384         | 84.5 / 98 ms   | 28.5 / 44 ms          |
  | 62,854         | 413.5 / 600 ms | 32.5 / 38 ms          |

  Every run of both builds and sizes returned the same 4,096 sources. The load average was 24 to 35 from other agents' work. These runs do not measure the whole query or the installed CLI.
