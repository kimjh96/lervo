# Measurements of the terminal runtime's validator members

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0857](../../decisions/execution/verification/0857-load-the-terminal-runtimes-validators-from-members-beside-it.md) was measured. [The evidence](terminal-runtime-validator-members.json) holds each run.

## Builds

Before is `dist/terminal-hook.js` from a full workspace build of `238f1cec3`. After is the CLI rebuilt with this change on the same workspace build. Both are built on this machine with Node.js 26.5.1.

| Build  | `terminal-hook.js` | Complete map in it |    Members beside it |
| ------ | -----------------: | -----------------: | -------------------: |
| Before |    8,401,605 bytes |    5,974,335 bytes |                 none |
| After  |    2,443,980 bytes |                  0 | 233, 9,660,438 bytes |

The members are the shared runtime's existing `repository-runtime-validator-<schema>.cjs` files, already in the package. Each member bundles what its validator needs, so together they are larger than the complete map. A host runtime directory holds them once, and the store keeps two directories, the current one and its predecessor.

## Method

A temporary project was initialized with this change's CLI under a temporary `HOME`, so no run touched the host's Lervo state. That initialization published the after runtime with its members through the store, and the host runtime verified as current.

Each run is one Node process that does what the launcher does after its checks: it sets the launch receipt and imports the runtime with the hook's arguments and a Claude hook payload on standard input. The process reports the time from its start to exit, the resident set size and used heap at exit, and how many validator members it required. Four hooks ran: `SessionStart`, `UserPromptSubmit`, `PreToolUse` with `--knowledge` on a `Read`, and `Stop`. Each round ran every hook before and then after; twenty rounds ran under `nice -n 19`. The one-minute load average was between 4.6 and 7.7 on 10 cores.

The median and p95 interpolate linearly between ranks. Every run exited 0.

## Results

| Hook               | Before p50 | After p50 | Before p95 | After p95 | Before RSS p50 | After RSS p50 | Members after |
| ------------------ | ---------: | --------: | ---------: | --------: | -------------: | ------------: | ------------: |
| `SessionStart`     |     199 ms |     76 ms |     225 ms |    104 ms |        173 MiB |        96 MiB |             1 |
| `UserPromptSubmit` |     241 ms |    139 ms |     284 ms |    164 ms |        179 MiB |       106 MiB |             9 |
| `PreToolUse`       |     184 ms |     71 ms |     196 ms |     87 ms |        171 MiB |        95 MiB |             1 |
| `Stop`             |     273 ms |    212 ms |     362 ms |    296 ms |        180 MiB |       108 MiB |             4 |

Before evaluated the complete map at every start, whatever the hook validated. After required only the members of the schemas the hook looked up, the same count in every run of a hook.

## Limits

- The project was freshly initialized. The change removes work that every hook process did at start, which does not depend on accumulated history; how the hooks' other work scales with history is not measured here.
- The launcher hashes the runtime's bytes before it imports it, and that step is not in these runs. It reads 2.4 MB instead of 8.4 MB after this change.
- The installed release remains to be measured.
