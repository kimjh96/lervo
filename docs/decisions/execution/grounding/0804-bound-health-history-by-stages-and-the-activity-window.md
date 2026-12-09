# ADR-0804: Bound health history by stages and the activity window

Status: `proposed`
Decision date: 2026-12-09
Amends: [ADR-0550](0550-measure-find-on-terminal-turns-and-replay-past-changes.md) (the event history bound), [ADR-0599](../../knowledge/maintenance/0599-read-health-history-incrementally-and-fence-non-owners-without-git.md) (the cached history)
Related: [repository health](../../../specifications/execution/operating-attention/repository-health.md), pli_6bd86c83

## Context

Health reads one event history for two measures. The longest stop needs every stage record, because a stop that began months ago is still the longest. Find needs the per-turn activity of the last eight days: injections, references, prepared contexts and observed terminal turns.

The reader kept at most 10,000 events of both kinds together and scanned at most 250,000. On 2026-12-09 this repository's store held 262,758 events. Of these, 28,989 were activity, 24,841 of them inside the eight-day window, and 1,722 were stage or convergence records. The 10,000-event bound filled with activity, so the history was partial. Both the longest stop and Find then stayed `unknown` with `event_history_unavailable_or_bounded`, and ADR-0599 never cached the partial history.

Activity grows with every prompt, at about 3,000 events a day here. A full read paged forward through every stored activity event, so even without the 10,000-event bound, the 250,000-event scan bound would fill in about two months.

## Decision

The history keeps two parts:

- **Stage records:** `events` holds every stage and convergence record, at most 10,000.
- **Activity:** `activity` holds each turn's activity inside the eight-day window. It is reduced to type, time, selected count and path-mention count, and it has no count bound of its own. A busy repository therefore never makes the history partial.

A full read uses the store's newest-first pages when the store has them:

1. It reads activity back from the head and stops at the first event older than the window.
2. It reads stage records forward up to that head.
3. It continues forward from the head, as an incremental read does, so events appended during the read are included.

The scan therefore grows with the window and the stage count, not with the store's age. A store without newest-first pages is still read forward. The 250,000-event scan bound and the 10,000 stage-record bound still make the history partial, and Find and the longest stop then stay `unknown`.

The incremental read from ADR-0599 caches both parts. Activity that leaves the window between reads also leaves the cache.

## Failure meaning and privacy

No event or state is added. `event_history_unavailable_or_bounded` still means that the read failed or a bound was reached. Activity is appended in time order. If an event carries an older time than events stored before it, the backward read ends the window there. This can drop activity near the window's start. It never adds activity from outside the window. The reduced activity keeps only counts and times, so less payload stays in memory than before.

## Consequences

- On this repository, Find and the longest stop get a value again: 24,841 activity records and 1,722 stage records are well inside both bounds.
- A full read of this store scans about 27,000 events instead of every typed event.
- Find reads its counts from the reduced activity, so the measure does not change.

## Verification

- `apps/cli/test/repository-health-events.test.ts`, "reads activity back only to the window, however old the store is". A store holding 250,000 old turns, recent activity and two stages yields a complete history with one newest-first page. A forward-only store with the same events reaches the scan bound and yields a partial history.
- The same file, "equals the forward read of a store whose activity is in time order". Both reads return the same history.
- `apps/cli/test/repository-health-projection.test.ts`, "measures Find and the longest stop from more recent turns than the stage bound". With 24,000 turns and two stage records, both measures have values.
