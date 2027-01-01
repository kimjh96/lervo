# Idle timer guard

Status: `active`
As of: 2027-01-01

`scripts/quality/check-idle-timers.mjs` runs in `pnpm architecture:check`. Its scope is the Node runtime, the knowledge runtime, project storage, the event store, the CLI host residents, the Hub, sync, and the conversation platform and Discord adapters. With comments and strings removed, it finds:

- `interval`: a `setInterval` call;
- `rearm`: a `setTimeout`, `setImmediate`, `process.nextTick` or `queueMicrotask` whose callback reaches a function that encloses it, directly or through calls within the module;
- `loop`: such a call, an awaited `sleep` or `delay`, or an awaited module function that arms one, inside a loop;
- `period`: a constant or option whose name contains poll or interval and ends in milliseconds, set to a number.

Each finding must be listed in `scripts/quality/idle-timer-allowlist.json` with a reason and an exact count, and a stale entry fails. Entries that steps 2 and 3 of [ADR-0602](../../decisions/knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) remove say so. The rest run only while bounded work runs, are armed only after a failure, or are rate limits that arm no timer.

## Inventory of periodic work (2026-11-20, v0.29.9)

- Event watchers polled every 1 s and the knowledge resident every 30 s; they now use the FIFO channel. The workstream audit (45 to 60 s) and the supervision audit (15 min, tail 60 s) now verify on open, on an anchor change and at use.
- Step 2: the change loops' and resident's backoff, the projection, continuity and hold checks, the repository watch poll, replica recovery and peer reconcile, peer re-observation, the writer coordinate poll and the CLI host rescan became watches and single deadlines.
- Step 3: the resident, admission-hold and CLI host heartbeats, the owner lease renewal, the admission waiter heartbeat and poll, upgrade preemption and the standby host lock retry became presence and signals.
- Allowlisted: timers that end with their work (provider calls, leases, managed processes, reasoning effects, Discord typing) or are armed only by a change or a failure.
