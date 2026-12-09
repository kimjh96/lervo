# ADR-0804: Bound health history by stages and the activity window

Status: `proposed`
Decision date: 2026-12-09
Amends: [ADR-0550](0550-measure-find-on-terminal-turns-and-replay-past-changes.md) (the event history bound), [ADR-0599](../../knowledge/maintenance/0599-read-health-history-incrementally-and-fence-non-owners-without-git.md) (the cached history)
Related: [repository health](../../../specifications/execution/operating-attention/repository-health.md), pli_6bd86c83

## Context

Health reads one event history for three measures. The longest stop needs every stage record, because a stop that began months ago is still the longest. Convergence needs the stops that are still open. Find needs only the per-turn activity of the last eight days: injections, references, prepared contexts and observed terminal turns.

The reader kept at most 10,000 events of both kinds together and scanned at most 250,000. On 2026-12-09 this repository's store held 262,758 events. Of these, 28,989 were activity, 24,841 of them inside the eight-day window, and 1,722 were stage or convergence records. The 10,000-event bound filled with activity, so the history was partial. Both the longest stop and Find then stayed `unknown` with `event_history_unavailable_or_bounded`, and ADR-0599 never cached the partial history.

Activity grows with every prompt, at about 3,000 events a day here. A full read paged forward through every stored activity event, so even without the 10,000-event bound, the 250,000-event scan bound would fill in about two months.

Stage records grow too. This host recorded 1,740 of them since 2026-11-28, about 150 a day. A bound on kept stage records would fill again in about two months. One completeness flag for both parts also made Find `unknown` whenever the stage records overflowed, although Find reads none of them.

## Decision

The history keeps two parts, and each part has its own completeness:

- **Stop ledger:** stage and convergence records are folded as they are read into the stops they open and close. The ledger keeps every open stop by obligation and the longest closed stop, the earliest of equal ones. These are all that the longest stop and convergence read. The ledger grows with open stops, not with stage volume, so it has no count bound. `stagesComplete` says that every stage record up to the read was folded. The longest stop and convergence read only this flag.
- **Activity:** `activity` holds each turn's activity inside the eight-day window. It is reduced to type, time, selected count and path-mention count, and it has no count bound of its own. `activityComplete` says that every activity record of the window was read. Find reads only this flag.

A stop opens on a stopped state, and it closes when its obligation leaves that state or records a different reason. A stage record dated after the read is held as pending. It is folded in order once the clock reaches it, so a record written during a read is not lost from the cached ledger.

A full read uses the store's newest-first pages when the store has them:

1. It reads activity back from the head and stops at the first event older than the window.
2. It reads stage records forward by their type index up to that head and folds them.
3. It continues forward from the head, as an incremental read does, so events appended during the read are included.

Each of the first two steps has its own 250,000-event scan bound, so a busy window cannot leave the stop ledger partial, and many stage records cannot leave Find partial. The stage step has no time limit, because the longest stop can start at any time. At 150 records a day its bound is about four and a half years away. A store without newest-first pages is still read forward under one bound shared by both kinds. If that read reaches the bound, both parts are partial.

The incremental read from ADR-0599 caches the ledger and the activity only when both parts are complete. A resumed read folds into a copy of the ledger, so a history returned earlier does not change. Activity that leaves the window between reads also leaves the cache.

## Failure meaning and privacy

No event or state is added. `event_history_unavailable_or_bounded` still means that the read failed or a bound was reached. It now applies only to the measures that read the partial part. Activity is appended in time order. If an event carries an older time than events stored before it, the backward read ends the window there. This can drop activity near the window's start. It never adds activity from outside the window. A pending stage record is folded after records read later if those carry an earlier time. This happens only when the writer's clock runs backward. The ledger and the reduced activity keep only obligation identifiers, states, failure codes, counts and times. Less payload stays in memory than before.

## Consequences

- On this repository, Find and the longest stop get a value again, and they keep it as stage records accumulate.
- A full read of this store scans about 27,000 events instead of every typed event.
- Find reads its counts from the reduced activity, so the measure does not change. The longest stop and convergence read the same stops as before, because only the longest closed stop and the open stops ever reached a measure.

## Verification

- `apps/cli/test/repository-health-events.test.ts`, "reads activity back only to the window, however old the store is". A store holding 250,000 old turns, recent activity and one stop yields a complete history with one newest-first page. A forward-only store with the same events reaches the scan bound and yields a partial history in both parts.
- The same file, "equals the forward read of a store whose activity is in time order". Both reads return the same ledger and activity. A new failure reason closes one stop and opens the next, and the longer one is kept.
- The same file, "keeps stage history whole past the old 10,000 bound and judges each part alone". With 12,001 stage records, the ledger is complete and keeps the open stop. With more window activity than the scan bound, only the activity is partial.
- The same file, "folds a stage record dated after the read once the clock reaches it".
- `apps/cli/test/repository-health-projection.test.ts`, "measures Find and the longest stop past more stage records than the old 10,000 bound". With 12,002 stage records and recent turns, both measures have values.
- The same file, "keeps the stop measures when only the activity part is bounded". With complete stages and partial activity, Find is unknown while the convergence stop start and the longest stop keep their values. Reading activity completeness in either stop measure fails it.
- The same file, "keeps the earlier of two closed stops of equal length". Two closed one-day stops yield the earlier one as the longest stop.
