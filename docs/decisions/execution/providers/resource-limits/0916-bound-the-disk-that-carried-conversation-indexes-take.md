# ADR-0916: Bound the disk that carried conversation indexes take

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0910](0910-keep-a-conversation-index-that-holds-the-only-copy.md) (indexes that hold carried items had no bound), [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md#conversation-index) (how a segment is stored, and what the limit may shorten), [Lervo ADE session-host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md#tool-detail) (a preview may hold no lines), [ADE performance](../../../../foundation/ade-convention/performance.md) (an index with carried items is not a projection)
Related: pli_78a1566a

## Context

ADR-0910 keeps every index that holds carried items, because the items exist nowhere else. That left those indexes without a bound. On the owner's Mac on 2026-12-23, 20 of them held 828,126 items in 813 MiB, and they grew by about 31 MiB a day. In the three largest, about 89% of the bytes were tool activity and about 9% were messages.

## Decision

**Indexes that hold carried items share a limit of 512 MiB. Their full segments are compressed at once, and only past the limit does the session host drop tool output from them, oldest first. No message, item, position, or image is removed.**

- **Packing comes first, because it loses nothing.** A full segment of carried items is rewritten as a zlib stream behind a four-byte head. It holds the same 256 records at the same positions. The last segment of an index is never packed.
- **Shortening comes only past the limit.** The oldest full segment among all these indexes loses the preview lines of its tool calls. The preview then counts them as omitted, so the line says how many are missing. What the tool was asked, how it ended, and its images stay.
- **A rewrite cannot lose the only copy.** The new segment is decompressed and compared before it is used, synced beside the old one, and renamed over it. A segment that does not read back whole is left as it is.
- **It runs behind the owner's work.** A pass runs once after the session host starts and after each carry. It does one segment at a time and rests 50 ms after each. A carry and a pass never change indexes at the same moment. A later pass looks from the newest segment back to the first packed one, so its cost follows what was added.
- **Nothing is silent.** `session.carried_reduced` records the segments packed and shortened and the bytes freed. `session.carried_over_limit` records the bytes when nothing is left to shorten. `session.carried_limit_failed` records the session and the reason. None holds conversation text or a path.

## Measurements

The 20 real indexes were cloned, and a release build ran on the clones without the rests:

| State                               | Size    | Open and last 100 items, p50 / p95 / max | A page of 100 items, p50 / p95 / max |
| ----------------------------------- | ------- | ---------------------------------------- | ------------------------------------ |
| Before                              | 813 MiB | 0.28 / 1.02 / 2.23 ms                    | 0.06 / 0.63 / 10.39 ms               |
| Limit of 512 MiB                    | 281 MiB | 0.20 / 2.01 / 44.31 ms                   | 0.71 / 1.44 / 3.12 ms                |
| Limit forced to 150 MiB, to shorten | 154 MiB | 0.21 / 0.66 / 1.53 ms                    | 0.34 / 0.87 / 2.78 ms                |

Opens were sampled 100 times and pages 2,000 times.

- At 512 MiB, 2,996 segments were packed and none was shortened. All 828,126 items were byte-identical.
- At the forced limit, 505,253 items lost only preview lines and the other 322,873 were byte-identical.
- The first pass worked for 51.3 s over 2,999 steps, so with its rests it takes about 3.5 minutes. Its longest step took 448 ms. The next pass took 58 ms.
- A page from a packed segment is slower to read, because the whole segment is decompressed. The longest step and the 44 ms open were each seen once, and their cause is unknown.

After these runs, decompression changed to read in 4 KiB pieces, so that a damaged segment keeps what came before the damage. The final code ran on new clones while other work kept the Mac busy, with a load average between 23 and 47, so its times are not comparable with the table:

- The size fell from 813 to 281 MiB, and all 828,303 items were byte-identical. At the forced limit, 505,253 lost only preview lines, the other 323,050 were byte-identical, and the size was 154 MiB.
- A page of 100 items took 0.08 / 2.49 / 36.32 ms before and 0.94 / 2.03 / 20.24 ms at 512 MiB.
- The first pass worked for 88.8 s, and its longest step took 1.47 s. A carry that starts during a step waits for that step.

## Alternatives

- **Remove the oldest carried items.** This loses messages and moves every later position.
- **Shorten at once, without packing.** This drops output that 281 MiB can hold.

## Consequences

- At 31 MiB a day before packing, shortening would begin about three weeks after installation. This assumes that growth and the packing ratio stay the same.
- Messages are never dropped, so they still grow without a bound. About 154 MiB is the least these 20 indexes can take today. Past the limit with nothing left to shorten, the session host reports it and removes nothing.
- An output line dropped from a carried item cannot be brought back, because its transcript is gone.
- A session host from before this decision reads a packed segment as `conversation_index_corrupt`, never as wrong items. If it joins such an index to a later session, the items of the packed segments are lost. Returning to an older session host is therefore unsafe for these conversations once a pass has run.
- The session store gains the dependency `flate2`, which the standard library has no replacement for.

## Verification

- Store tests: a packed segment gives the same items and takes less disk; a damaged one is reported and never rewritten; a segment that is not full is not packed.
- Limit tests: messages, positions, and images stay; the oldest output goes first and only past the limit; the last segment stays plain; a pass that cannot meet the limit says so.
- On the installed build: `session.carried_reduced` is recorded, and the size of the indexes with a `carried.` marker is at most 512 MiB.
