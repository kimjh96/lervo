# Measurements of the terminal hook's coordinate check

Status: `measured`
As of: 2026-12-23

This page records what checking only the named version of the event writer coordinate saves in the terminal hook runtime ([ADR-0503](../../decisions/execution/verification/0503-compile-schema-validators-at-build-time.md#owned-coordinate-json-parsing)).

## Builds and data

Before is the CLI built from `f60b81158`. After is the same tree with this change. Both ran with Node.js 26.5.1 on one Mac in use, at a load average of 40 to 47, in alternating order. The data is a copy of this repository's live stores: a coordinate at event schema 31, an event database of 715 MB, and 291 MB of Lervo knowledge.

`terminal-hook.js` grew from 2,517,047 to 3,034,932 bytes, under its bound of 8,388,608.

## Results

| Measure                                                                 | Samples each | Before p50 / p95  | After p50 / p95   |
| ----------------------------------------------------------------------- | -----------: | ----------------- | ----------------- |
| One later read of the coordinate in a process                           |           24 | 0.398 / 1.290 ms  | 0.006 / 0.010 ms  |
| First read in a process, its validator included                         |           24 | 27.1 / 70.6 ms    | 8.8 / 13.6 ms     |
| CPU of a process that imports the runtime and reads the coordinate once |           40 | 220.2 / 235.5 ms  | 199.6 / 227.1 ms  |
| Resident memory of that process                                         |           40 | 112.9 / 113.9 MiB | 106.3 / 107.4 MiB |

Each later-read sample is the mean of 500 reads after 300 to warm up. For the CPU row, the process after the change imports the runtime with the branches inside but does not run the first check, so its figure leaves out that one execution.

Whole `PreToolUse` calls through the context server, two runs of 102 calls for each build, the first 6 of each run left out:

| Tool | Run | Before p50 / p95 | After p50 / p95 |
| ---- | --: | ---------------- | --------------- |
| Read |   1 | 79.8 / 221.6 ms  | 50.6 / 191.9 ms |
| Read |   2 | 74.5 / 267.0 ms  | 58.7 / 276.5 ms |
| Edit |   1 | 70.9 / 150.3 ms  | 52.7 / 188.2 ms |
| Edit |   2 | 72.7 / 245.7 ms  | 63.1 / 142.7 ms |
| Bash |   1 | 59.4 / 156.6 ms  | 52.9 / 110.8 ms |
| Bash |   2 | 82.3 / 204.0 ms  | 80.4 / 197.4 ms |

The median fell in all six pairs. The 95th percentile rose in two of them, so these runs do not show a gain there. The size of the median's change is larger than the reads alone explain and is not attributed.

## Limits

- The installed release is not measured. Its hook times are read over one whole day after a release that holds this change.
- Wall time to import the runtime was too noisy at this load to compare: 298.9 / 647.7 ms before, 338.5 / 606.3 ms after.
