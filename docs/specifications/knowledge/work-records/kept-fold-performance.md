# Kept fold performance

Status: `proposed`
As of: 2026-12-18

Part of [work records](../work-records.md) ([ADR-0826](../../../decisions/coordination/work-records/0826-keep-the-work-ledger-fold-as-rows-read-by-key.md)). This page holds the timings before and after the work ledger fold became rows read by key (`pli_2ca233a9`), and before and after the hook before each tool call and each turn's judgment began to read what changed since from ranged links (`pli_a242cd5b`).

## Warm starts

Measured on 2026-12-18 on the owner's Mac, with other sessions running, under `nice`. Before is `8b012e18d` (`fold.json`); after is the change that added this page. Both read the same two stores: a copy of the owner's store (3,624 records, 139 open) and the synthetic store with ten times its history (36,240 records, 1,390 open). Each warm row is ten fresh processes starting from a kept fold; values are median / p95 in ms. "Since" reads from 2026-12-17T00:00Z, which 153 records (owner) and 1,530 records (10x) changed after; "after" reads from 50 changes before the newest.

| Path, warm                                 | Owner before | Owner after | 10x before    | 10x after |
| ------------------------------------------ | ------------ | ----------- | ------------- | --------- |
| Start from the kept fold                   | 127 / 264    | 16 / 32     | 994 / 2,910   | 140 / 527 |
| Start, then list open records              | 127 / 269    | 18 / 33     | 998 / 2,912   | 168 / 771 |
| Start, then `workChangedElsewhere` (after) | 129 / 266    | 17 / 32     | 1,012 / 2,916 | 146 / 529 |
| Start, then `workChangedElsewhere` (since) | 129 / 270    | 26 / 46     | 1,032 / 2,971 | 278 / 777 |
| Start, then `workClosedSince`              | 140 / 275    | 17 / 40     | 1,046 / 3,139 | 175 / 547 |
| Process memory (MB)                        | 186 / 200    | 170 / 183   | 518 / 612     | 164 / 184 |
| Kept fold file (MB)                        | 6.3          | 11.2        | 60.6          | 106.0     |

## The first read

The first read with no kept fold, as after an install, was measured in four pairs, before and after in turn. On the owner's store, after was faster in each of three pairs: 12.1, 9.4, and 8.1 s before; 10.4, 7.0, and 6.1 s after. At ten times the history, after was faster in two of four pairs and slower in two: 124.2, 82.7, 67.8, and 53.4 s before; 182.2, 81.9, 53.9, and 106.8 s after. The load from other sessions varied more than the difference, so whether this change made that read faster or slower at ten times the history is unknown. `pli_d5b8519c` moves that read into `lervo upgrade`. A host upgrade does it earlier, before the links switch, so the core does not start on a new release without a fold ([ADR-0948](../../../decisions/distribution/host-follower/0948-keep-ledger-folds-before-a-release-runs.md)).

## Reads that are slower on their own

Two reads are slower on their own and faster as a path. Listing the 1,390 open records at 10x takes 41 / 245 ms instead of 4 / 7 ms, and `workChangedElsewhere` since a time takes 67 / 251 ms instead of 47 / 205 ms, because each reads the records it returns from SQLite instead of from a parsed map. Both now cost time in the records they return, so a list of 139 open records or a read of what changed in the last minutes costs a few milliseconds. The file is larger than `fold.json`, but no process reads it whole.
