# ADR-0677: Serve concurrent hooks in context server lanes

Status: `accepted`
Decision date: 2026-11-29
Amends: [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md), whose server served one request at a time
Related: [ADR-0636](0636-answer-a-served-prompt-before-recording-it.md), [ADR-0645](0645-answer-an-unserved-prompt-from-the-cached-base.md), [ADR-0652](0652-refuse-a-write-lervo-could-not-check.md)

## Context

Each host ran one context server, and it served one hook at a time. A hook that arrived while another one held it was declined as `busy`. A prompt then got the cached base or ran in its own process, which loads the 7 MB runtime cold. A claim ran in its own process, and a Stop ran there too.

On the Mac on 2026-11-29, a team of six agents and their worktrees shared the server. Swap use was 56.4 of 57.3 GB, and the load average was about 13.

- In this repository's event store, from 00:00 to 12:10 UTC, 558 prompts and Stops were served and 140 ran in process. Of these, 103 were `declined_busy` (71 Stops and 32 prompts), 17 `declined_runtime_mismatch`, 11 `no_server`, and 9 `unreachable`.
- The server's `context-stats.json`, 4.6 minutes after a restart, counted 133 served hooks and 49 `busy` declines. Of the served hooks, 89 were claims, 31 Stops, and 13 prompts.
- A served prompt answered at a median of 1.29 s and a p95 of 7.4 s. A served Stop answered at 1.73 s and 7.6 s. The records after an early answer took a median of 210 ms for prompts and 277 ms for Stops, with a p95 of 1.4 s and 1.8 s.
- Each decline was matched against the served prompts and Stops recorded in this repository. Of the 103, 21 arrived before the holding hook answered, 14 during its records, and 10 during its drain and cached-base work. The other 58 overlapped nothing recorded here. They overlapped claims, which record no stage observation, Stops that record nothing, or hooks from other repositories.
- 50 of 595 served hooks ran past half the hook budget, 7.5 s. The server exits after each such hook, so that work a deadline abandoned never runs into the next request. The store held 138 stats temporaries left by servers that exited in the middle of a write.

So preparation itself holds the server, not only the records after an answer. One slow hook turns away every session's next hook, whatever its kind.

## Decision

- **The server owns the socket and runs no hook.** It reads and checks each request exactly as before: the line bound, the parse, the runtime, and the environment. A request that passes goes to a free lane. The server passes the connection and the bytes read after the request line over the lane's IPC channel, and the file descriptor travels with the message. With no free lane, the server declines `busy` before `A`, as before. The client protocol does not change.
- **Lanes.** The server starts three lanes as child processes of the same runtime, `runtime-v2.mjs context-server --lane <n>`. A lane serves one request at a time under the single server's rules:
  - it answers `A` and runs the hook only after `G`;
  - it applies the session's values to its own process for that request;
  - it answers, records, drains, and keeps the cached base;
  - it then tells the server it is idle.

  A lane whose work overran or did not drain exits. The server restarts that lane after 200 ms, doubling up to a minute while it keeps failing, and the other lanes keep serving. The server gives a request to the lowest-numbered free lane, so the first lane stays warm and the others take what overflows it.

- **One process per lane keeps the invariants.** Inside one process, the session's `PATH`, `GIT_` variables, and umask apply to the whole process. Launch hand-off is also process-wide, and exiting is the only way to drop abandoned work. With a process per lane, each rule holds per lane without change. ADR-0636's records after an answer hold that lane only.
- **Shared files.**
  - A lane keeps a checkout's cached base only while it holds `base/<key>.lock`, created exclusively. Another lane that finds the hold leaves that checkout to a later prompt. A hold older than a minute outlived the lane that took it, and the next lane takes it over. Without the hold, two lanes could give one marker two identities and record a delivery twice.
  - Only the first lane reads and writes `context-warmth.json`. The others warm only the checkouts they served.
  - Only the server writes `context-stats.json`. Lanes report each served hook and its answer time over IPC. The file adds `lanes`, `servedLanes`, and `laneExits`. The server waits for its last write before it exits, and removes stats temporaries older than a minute when it starts.
- **Stopping.** On SIGTERM, SIGINT, or its follower's disconnect, the server stops accepting and removes its socket at once. It tells every lane to finish, and exits once every lane has finished the hook it holds and exited. A lane also finishes and exits on its own signal, which a service manager sends to the whole group, and when its server's channel disconnects. The follower's supervision does not change: it still starts one server and kills it after 15 seconds.
- **Lane count.** Three. If one server's declines are a loss system, the observed 27% of hooks declined `busy` means an offered load of about 0.37. Three servers would decline about 0.6% at that load, and about 6% at a load of 1. A fourth lane would remove little, and each lane costs a loaded runtime.

### Rejected alternatives

- **Concurrent requests in one process.** Per-request isolation would need every hook path to stop reading `process.env` and the umask, and a process could no longer drop abandoned work by exiting.
- **One socket per lane, chosen by the launcher.** The launcher was 16,382 of its 16,384 bytes. A probe loop needed about 600 more bytes. It also worked only for launchers new enough to probe.
- **Separate lanes for Stops and prompts.** Claims were two thirds of served hooks, and a prompt still blocked the next prompt. A pool covers any mix.

## Consequences

- Four processes run instead of one. On the Mac, each started at about 189 MB resident. After 18 served hooks, the server held 192 MB and each lane 309–318 MB, about 1.1 GB in all. The single server it replaces ran at 140–266 MB. An idle lane pages out under memory pressure like an idle server did, and the lanes after the first take only overflow. `TERMINAL_CONTEXT_LANE_COUNT` sets the trade-off.
- The server's event loop runs no hook, so a Stop's synchronous `ps` and `sysctl` calls no longer delay accepting other sessions' hooks.
- A lane that restarts is cold until it warms, and its first prompt pays for cold code. A lane restart never takes the socket away, so it causes no `no_server` or `unreachable` window.
- Exits after hooks that ran past half the budget remain at about 8% of served hooks. Each such exit now costs one lane. Bounded follow-up: record each lane exit by cause (overrun, undrained work, or abandoned cached-base preparation), then decide whether a hook that drained completely past half the budget still needs to exit. Verify the change against `laneExits` and the stage observations on the Mac.
- The launcher does not change. Every launcher version is served by lanes.
- `context-stats.json` keeps schema version 1. Its new fields are additive.

## Verification

- `terminal-context-lane.test.ts` runs a server with two real lane processes. It serves two held hooks at once, declines a third as `busy` with nothing run for it, and serves the next one in the first lane after both drained. A handed request whose commit arrived with it runs once. A client that leaves before `G` runs nothing and frees the lane.
- `terminal-context-lanes.test.ts`:
  - a request goes to the lowest free ready lane, and to none once every lane is busy;
  - a failed handoff frees its lane;
  - a lane that exits restarts alone, with backoff;
  - finishing waits for every lane and restarts none.
- `terminal-cached-base.test.ts`: two lanes keeping one checkout record one delivery, a hold younger than a minute stands, and an older one is taken over. With the hold removed, the test fails.
- `terminal-context-warmth.test.ts` and `terminal-context-stats.test.ts` cover the remembered checkouts, the per-lane counts, and the removal of stale temporaries.
- End to end, with the built runtime, a store in a temporary home, and a clone of this repository with a copy of its event store:
  - six bursts of a prompt, a Stop, and a prompt served all 18 hooks, six in each lane, with no decline and no lane exit;
  - prompts took 222–405 ms end to end, and Stops 45–110 ms;
  - six hooks at once served three and declined three as `busy`;
  - SIGTERM with three hooks in flight answered all three, removed the socket, wrote the stats without leaving a temporary, and every process exited;
  - SIGKILL of the server made its lanes exit.
