# ADR-0804: Bound health history by stages and the activity window

Status: `proposed`
Decision date: 2026-12-09
Amends: [ADR-0550](0550-measure-find-on-terminal-turns-and-replay-past-changes.md) (the event history bound), [ADR-0599](../../knowledge/maintenance/0599-read-health-history-incrementally-and-fence-non-owners-without-git.md) (the cached history)
Related: [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (the seven-day longest stop and whether it was shown), [repository health](../../../specifications/execution/operating-attention/repository-health.md), pli_6bd86c83

## Context

Health reads one event history for three measures. The longest stop needs every stage record, because a stop that began months ago can still be open or have ended this week. Since ADR-0852 it also needs every stop that ended in the last seven days, to find those no turn showed, and the prepared turns that say whether a stop was shown. Convergence needs the stops that are still open. Find needs only the per-turn activity of the last eight days: injections, references, prepared contexts and observed terminal turns.

The reader kept at most 10,000 events of both kinds together and scanned at most 250,000. On 2026-12-09 this repository's store held 262,758 events. Of these, 28,989 were activity, 24,841 of them inside the eight-day window, and 1,722 were stage or convergence records. The 10,000-event bound filled with activity, so the history was partial. Both the longest stop and Find then stayed `unknown` with `event_history_unavailable_or_bounded`, and ADR-0599 never cached the partial history.

Activity grows with every prompt, at about 3,000 events a day here. A full read paged forward through every stored activity event, so even without the 10,000-event bound, the 250,000-event scan bound would fill in about two months.

Stage records grow too. This host recorded 1,740 of them since 2026-11-28, about 150 a day. A bound on kept stage records would fill again in about two months. One completeness flag for both parts also made Find `unknown` whenever the stage records overflowed, although Find reads none of them.

## Decision

The history keeps two parts, and each part has its own completeness:

- **Stop ledger:** stage and convergence records are folded as they are read into the stops they open and close. The ledger keeps every open stop by obligation and every stop that closed inside the eight-day window, in the order they closed. A stop that closed earlier is dropped, because no measure counts it. The ledger grows with open stops and one window's closed stops, not with all stage volume. `stagesComplete` says that every stage record up to the read was folded. Convergence, the longest stop and the list of stops that ended unshown need this flag.
- **Activity:** `activity` holds each turn's activity inside the eight-day window. It is reduced to type, time, selected count, path-mention count and `stopShown`: whether a prepared turn carried a convergence stop line, or null when the event cannot say. `activityComplete` says that every activity record of the window was read. Find reads only this flag. Whether a stop was shown needs it too: over partial activity that is unknown, and the stop keeps its value.

The closed stops use the eight-day window, not the seven days the measures count. ADR-0852 joins overlapping stops into one window, and cannot tell whether a window that began before the retained turns was shown. A stop dropped here ended before those turns, so any stop it overlaps began before them too, and dropping it changes no answer.

A stop opens on a stopped state, and it closes when its obligation leaves that state or records a different reason. A stage record dated after the read is held as pending. It is folded in order once the clock reaches it, so a record written during a read is not lost from the cached ledger.

A full read uses the store's newest-first pages when the store has them:

1. It reads activity back from the head in pages of 1,000 and stops at the first page that holds no event inside the window. One older event does not end the read, because activity is not stored in time order: a turn settled late, such as one that expired, is stored with its own earlier time.
2. It reads stage records forward by their type index up to that head and folds them.
3. It continues forward from the head, as an incremental read does, so events appended during the read are included.

Each of the first two steps has its own 250,000-event scan bound (the first reads one page more, to see the page that ends a window just under the bound), so a busy window cannot leave the stop ledger partial, and many stage records cannot leave Find partial. The stage step has no time limit, because the longest stop can start at any time. At 150 records a day its bound is about four and a half years away. A store without newest-first pages is still read forward under one bound shared by both kinds. If that read reaches the bound, both parts are partial.

The incremental read from ADR-0599 caches the ledger and the activity only when both parts are complete. A resumed read folds into a copy of the ledger, so a history returned earlier does not change. Activity and closed stops that leave the window between reads also leave the cache.

Resumed reads add up, so the bound on one scan does not bound what they keep. The history therefore keeps at most 250,000 activity records, the newest, and is partial once it holds that many, which is where a full read stops before it can see the window's start. The ledger is partial once it holds 250,000 closed stops. A partial history is not cached.

## Failure meaning and privacy

No event or state is added. `event_history_unavailable_or_bounded` still means that the read failed or a bound was reached. It now applies only to the measures that read the partial part. The backward read loses activity only when at least 1,000 activity events in a row are dated before the window and an earlier-stored one is inside it. The history then still reads as complete. On 2026-12-22, over this repository's 39,997 activity records and 2,399 window starts, ending at the first older event lost up to 46 records at 56 starts, and ending at the first older page lost none. The latest record was stored 7.2 hours after a newer one. It never adds activity from outside the window. A pending stage record is folded after records read later if those carry an earlier time. This happens only when the writer's clock runs backward. The ledger and the reduced activity keep only obligation identifiers, states, failure codes, counts and times. Less payload stays in memory than before.

## Consequences

- On this repository, Find and the longest stop get a value again, and they keep it as stage records accumulate.
- A full read of this store scans about 27,000 events instead of every typed event.
- Find reads its counts from the reduced activity, so the measure does not change. The longest stop, convergence and the unshown stops read the same stops as before, because a stop that closed before the window reaches none of them.

## Verification

- `apps/cli/test/repository-health-events.test.ts`, "reads activity back only to the window, however old the store is". A store holding 250,000 old turns, recent activity and one stop yields a complete history with two newest-first pages. A forward-only store with the same events reaches the scan bound and yields a partial history in both parts.
- The same file, "equals the forward read of a store whose activity is in time order". Both reads return the same ledger and activity. A new failure reason closes one stop and opens the next, and both are kept.
- The same file, "reads past a record dated before the window that was stored late". 999 older records stored late do not hide the turn stored before them, and the read equals the forward one.
- The same file, "calls a window whole just under the bound and partial at it, with older records before it", and "calls the ledger partial when a full read reaches the bound on stage records".
- The same file, "keeps stage history whole past the old 10,000 bound and judges each part alone". With 12,001 stage records, the ledger is complete and keeps the open stop. With more window activity than the scan bound, only the activity is partial.
- The same file, "folds a stage record dated after the read once the clock reaches it".
- `apps/cli/test/repository-health-projection.test.ts`, "measures Find and the longest stop past more stage records than the old 10,000 bound". With 12,002 stage records and recent turns, both measures have values.
- The same file, "keeps the stop measures when only the activity part is bounded". With complete stages and partial activity, Find is unknown while the convergence stop start and the longest stop keep their values. Reading activity completeness in either stop measure fails it.
- The same file, "keeps the earlier of two closed stops of equal length". Two closed one-day stops yield the earlier one as the longest stop.
- The same file, "reads from prepared turns whether a stop of the last seven days was shown". A longer stop that ended before the seven days does not hide a recent one. Partial activity leaves reporting unknown.
- `apps/cli/test/repository-health-events.test.ts`, "bounds the activity resumed reads add up to as a full read bounds it". At 249,999, 250,000 and 250,001 turns, a resumed read and a full read agree on completeness and count, also when one resumed read passes the bound in a single step.
- The same file, "drops a stop that closed before the window and keeps the ledger an earlier read returned" and "calls the ledger partial once resumed reads close as many stops as the bound".
- `apps/cli/test/knowledge-stop-unshown-attention.test.ts`, "raises none for a stop that was shown, is still open, or whose showing is unknown". A history with either part partial yields no unshown stop.
