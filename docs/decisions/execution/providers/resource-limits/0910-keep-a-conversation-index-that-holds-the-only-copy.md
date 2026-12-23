# ADR-0910: Keep a conversation index that holds the only copy

Status: `accepted`
Decision date: 2026-12-23
Amended by: [ADR-0916](0916-bound-the-disk-that-carried-conversation-indexes-take.md) (indexes that hold carried items have their own limit)
Amends: [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md#conversation-index) (which indexes the cap may remove, and what a removal records)
Related: [ADR-0821](0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md) (an agent's next session starts fresh, and the old transcript is removed), pli_d1d4aba2

## Context

The session host kept all conversation indexes under one cap of 1 GiB and removed the least recently opened ones past it. The reason given was that an index is a projection the provider's transcript can rebuild, so removal loses nothing.

ADR-0821 made that false. When an agent's transcript reaches its bound, the session host carries the index to the next session and the core then removes the old transcript. The carried items exist only in the index. The cap still treated that index like any other.

On the owner's Mac on 2026-12-23, 578 indexes held 980.6 MiB of the 1,024 MiB cap. Of these, 20 held carried items, 804.8 MiB together. The three largest indexes grow by about 5 to 24 MiB a day together.

The cap was applied to a replica with the real file sizes and open times, as if no session were open:

| Growth  | Before: indexes removed | Before: carried ones removed | After: indexes removed |
| ------- | ----------------------- | ---------------------------- | ---------------------- |
| 150 MiB | 497 of 578              | 0 of 20                      | 0 of 578               |
| 400 MiB | 563 of 578              | 9 of 20                      | 0 of 578               |

Neither removal left a record: the session host recorded only a dropped carry.

## Decision

**The cap applies only to indexes that can be rebuilt. An index that holds carried items is never removed by it, and every removal is recorded.**

- **What counts as an only copy.** An index with a `carried.` marker, whichever session the marker names and whether or not it can be read. A join or rename that stopped halfway leaves carried items under another name, and a damaged marker says nothing about the items. An index a carry still waits for is kept too, because the core removes the transcript while it plans the start that makes the carry, so a carry that then fails leaves the index as the only copy. The bound of 256 waiting carries therefore drops only a carry with no index on disk.
- **An only copy takes nothing from the cap.** If it did, agents' long conversations would push out every other index, and each of those would be rebuilt whole at its next open.
- **A removal is recorded.** The session host records `session.index_removed` with the session identifier and the code `index_cap`. An index that cannot be removed is recorded as `session.index_remove_failed` with the kind of the file error, such as `PermissionDenied`. It stops neither the other removals nor the start, and the next start tries it again. Neither event holds conversation text or a path.

## Consequences

- The index of a lane whose last session never starts again stays, because its carry waits for good. On 2026-12-23 one carry waited on the owner's Mac.
- A waiting carry with no index of its own can be the link to an earlier one: a third session waits for the second, which has no index and waits for the first. When 256 later carries without an index are recorded, the third session's record is dropped. The first index stays, but nothing carries it on any more, and `session.carry_dropped` names the session.
- The cap no longer bounds the disk that carried indexes use. Tool activity is about 234 of the 261 MiB of the three largest ones, and messages are about 24 MiB. ADR-0916 bounds old tool detail while keeping every message.
- The indexes that can be rebuilt used 175.8 MiB on 2026-12-23, so the cap now leaves them about 848 MiB.
- The session host cannot tell whether the provider removed a transcript by its own cleanup. Claude Code does so 30 days after a session's last write. An index of such a session has no marker, so the cap may still remove it once the indexes without a marker pass 1 GiB. The removal is then recorded.
- Removing a conversation does not remove its index. The specification said it did, but no code does.

## Verification

- Tests in `carried/capped/tests.rs`: an index with carried items stays, with a damaged marker and under a stopped join's name too; it takes nothing from the cap; an index a carry waits for stays until the carry is forgotten, also when more than 256 later carries wait and when only a stopped carry's `.carrying` or `.replaced` index is left.
- A store test that an only copy stays while an index that can be rebuilt goes, and one that an index that cannot be removed hides no other removal.
- A start test that a removal, a failed removal, and a dropped carry are each recorded with their reason, and that the starting session's own index stays.
- On the installed build: the number of indexes with a `carried.` marker does not fall except by a carry, and `session.index_removed` events are counted.
