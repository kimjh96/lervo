# ADR-0917: Bound the disk that carried conversation indexes take

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0910](0910-keep-a-conversation-index-that-holds-the-only-copy.md) (indexes that hold carried items had no bound), [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md#conversation-index) (how a segment is stored, and what the limit may shorten), [Lervo ADE session-host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md#tool-detail) (a preview may hold no lines), [ADE performance](../../../../foundation/ade-convention/performance.md) (an index with carried items is not a projection)
Related: pli_78a1566a

## Context

ADR-0910 keeps every index that holds carried items, because the items exist nowhere else. That left those indexes without a bound. On the owner's Mac on 2026-12-23, 20 of them held 828,126 items in 813 MiB, and they grew by about 31 MiB a day. In the three largest, about 89% of the bytes were tool activity and about 9% were messages.

## Decision

**Indexes that hold carried items share a limit of 512 MiB. Their full segments are compressed at once, and only past the limit does the session host drop the output of tool calls that succeeded, oldest first. No message, item, position, or image is removed.**

- **Packing comes first, because it loses nothing.** A full segment of carried items is rewritten as a zlib stream behind a four-byte head. It holds the same 256 records at the same positions. The last segment of an index is never packed.
- **Shortening comes only past the limit.** The oldest full segment among all these indexes loses the output lines of its tool calls that succeeded. The preview then counts them as omitted, so the line says how many are missing. What the tool was asked, how it ended, and its images stay. So do the diff of an edit and the output of a call that failed: they can be the only account of what changed or went wrong. In a sample of 367 real segments they were 6% of the bytes, and the output of calls that succeeded was 46.6%.
- **A rewrite cannot lose the only copy.** The new segment is decompressed and compared before it is used, synced beside the old one, and renamed over it. A segment that does not read back whole is left as it is. An index that meets a file error is left for the next pass, and the pass goes on with the others.
- **It runs behind the owner's work.** A pass runs once after the session host starts and after each carry. It does one segment at a time and rests 50 ms after each. A carry and a pass never change indexes at the same moment. A later pass looks from the newest segment back to the first packed one, so its cost follows what was added.
- **Nothing is silent.** `session.carried_reduced` records the segments packed and shortened and the bytes freed. `session.carried_over_limit` records the bytes when nothing is left that the pass could shorten. `session.carried_limit_failed` records the session and the reason. None holds conversation text or a path.

## Measurements

The 20 real indexes were cloned, and a release build of the final code ran on the clones without the rests. The load average was between 8 and 15:

| State                               | Size    | Open and last 100 items, p50 / p95 / max | A page of 100 items, p50 / p95 / max |
| ----------------------------------- | ------- | ---------------------------------------- | ------------------------------------ |
| Before                              | 814 MiB | 0.19 / 0.83 / 0.93 ms                    | 0.05 / 0.57 / 3.98 ms                |
| Limit of 512 MiB                    | 282 MiB | 0.21 / 1.18 / 1.82 ms                    | 0.77 / 1.67 / 7.29 ms                |
| Limit forced to 150 MiB, to shorten | 167 MiB | 0.26 / 1.97 / 7.35 ms                    | 0.45 / 1.48 / 40.91 ms               |

Opens were sampled 100 times and pages 2,000 times.

- At 512 MiB, 2,996 segments were packed and none was shortened. All 829,151 items were byte-identical.
- At the forced limit, all 2,996 segments were shortened and the limit was still not met, which the pass reported. 462,005 items lost only output lines of calls that succeeded, and the other 367,146 were byte-identical.
- The first pass worked for 30.5 s over 2,999 steps, so with its rests it takes about 3 minutes. Its longest step took 289 ms. The next pass took 11 ms.
- A page from a packed segment is slower to read, because the whole segment is decompressed. The 41 ms page was seen once, and its cause is unknown.
- An earlier run of nearly the same code, with a load average between 23 and 47, had a longest step of 1.47 s. A carry that starts during a step waits for that step.

## Alternatives

- **Remove the oldest carried items.** This loses messages and moves every later position.
- **Shorten at once, without packing.** This drops output that 282 MiB can hold.

- **Drop diffs and failed output too.** The least size of the 20 indexes was then about 154 instead of 167 MiB, for the loss of what changed and what went wrong.

## Consequences

- At 31 MiB a day before packing, shortening would begin about three weeks after installation. This assumes that growth and the packing ratio stay the same.
- Messages are never dropped, so they still grow without a bound. About 167 MiB is the least these 20 indexes can take today. Past the limit with nothing left to shorten, the session host reports it and removes nothing.
- An output line dropped from a carried item cannot be brought back, because its transcript is gone.
- A session host from before this decision reads a packed segment as `conversation_index_corrupt`, never as wrong items. If it joins such an index to a later session, the items of the packed segments are lost. Opening alone can lose items too, in one case: a start that stopped after it cut an index back to its carried items, and before it added the next one, can leave a packed segment last. An older session host repairs the last segment, and cuts that one to nothing. Returning to an older session host is therefore unsafe for these conversations once a pass has run.
- The session store gains the dependency `flate2`, which the standard library has no replacement for.

## Verification

- Store tests: a packed segment gives the same items and takes less disk; a damaged one, even by its checksum alone, is reported and never rewritten; a segment that is not full is not packed.
- Limit tests: messages, positions, images, diffs, and the output of failed calls stay; the oldest output goes first and only past the limit; an index that cannot be written holds back no other; the last segment stays plain; a pass that cannot meet the limit says so.
- On the installed build: `session.carried_reduced` is recorded, and the size of the indexes with a `carried.` marker is at most 512 MiB.

### Installed reading

App 0.27.19 was installed on the owner's Mac on 2026-12-23T18:55Z. This was read at 23:26Z the same day, 4.5 hours later, from the diagnostics log and the index folders:

- `session.carried_reduced` was recorded twice, at 19:00:15Z and 19:06:44Z. The two passes packed 3,023 segments, shortened none, and freed 564,144,035 bytes (538 MiB).
- The 20 indexes with a `carried.` marker took 283.3 MiB, or 290.2 MiB of disk blocks, against the limit of 512 MiB. The largest took 30.3 MiB.
- `session.carried_limit_failed` and `session.carried_over_limit` were recorded 0 times.
- Unknown: the daily growth after packing. The reading covers less than a day, and the agents were stopped for about four hours of it.
