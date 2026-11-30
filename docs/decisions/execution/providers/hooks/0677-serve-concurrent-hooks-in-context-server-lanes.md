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
- **Lanes.** A lane is a child process of the same runtime, started as `runtime-v2.mjs context-server --lane <n>`. A lane serves one request at a time under the single server's rules:
  - it answers `A` and runs the hook only after `G`;
  - it applies the session's values to its own process for that request;
  - it answers, records, drains, and keeps the cached base;
  - it then tells the server it is idle.

  A lane whose work overran or did not drain exits. The server restarts that lane after 200 ms, doubling up to a minute while it keeps failing, and the other lanes keep serving. The server gives a request to the lowest-numbered free lane, so the first lane stays warm and the others take what overflows it.

- **Lanes start on demand.** Only the first lane always runs. The server starts another lane when a request finds every running lane busy, up to three lanes at once.
  - That request is still declined `busy`, because the client waits only 500 ms for `A`. The new lane serves the hooks after it.
  - While a lane is loading, further declines start no other, so a burst starts one process.
  - The server tells a lane after the first to finish once no request reached it for five minutes. An idle host therefore runs the server and one lane.
  - A lane after the first that exits before it loaded its runtime is not restarted. The next overflow starts it again.

- **One process per lane keeps the invariants.** Inside one process, the session's `PATH`, `GIT_` variables, and umask apply to the whole process. Launch hand-off is also process-wide, and exiting is the only way to drop abandoned work. With a process per lane, each rule holds per lane without change. ADR-0636's records after an answer hold that lane only.
- **Shared files.**
  - A lane keeps a checkout's cached base only while it holds `base/<key>.lock`, created exclusively. Another lane that finds the hold leaves that checkout to a later prompt. A hold older than a minute outlived the lane that took it, and the next lane takes it over. Without the hold, two lanes could give one marker two identities and record a delivery twice.
  - Only the first lane reads and writes `context-warmth.json`. The others warm only the checkouts they served.
  - Only the server writes `context-stats.json`. Lanes report each served hook and its answer time over IPC. The file adds `lanes`, `servedLanes`, `laneStarts`, `laneExits`, and `laneRetirements`. The server waits for its last write before it exits, and removes stats temporaries older than a minute when it starts.
- **Stopping.** On SIGTERM, SIGINT, or its follower's disconnect, the server stops accepting and removes its socket at once. It tells every lane to finish, and exits once every lane has finished the hook it holds and exited. A lane also finishes and exits on its own signal, which a service manager sends to the whole group, and when its server's channel disconnects. The follower's supervision does not change: it still starts one server and kills it after 15 seconds.
- **Lane count.** At most three. If one server's declines are a loss system, the observed 27% of hooks declined `busy` means an offered load of about 0.37. Three servers would decline about 0.6% at that load, and about 6% at a load of 1. A fourth lane would remove little, and each lane costs a loaded runtime. Running all three from the start cost about 1.1 GB on a Mac whose swap was nearly full, so the second and third run only while hooks overflow.

### Rejected alternatives

- **Concurrent requests in one process.** Per-request isolation would need every hook path to stop reading `process.env` and the umask, and a process could no longer drop abandoned work by exiting.
- **One socket per lane, chosen by the launcher.** The launcher was 16,382 of its 16,384 bytes. A probe loop needed about 600 more bytes. It also worked only for launchers new enough to probe.
- **Separate lanes for Stops and prompts.** Claims were two thirds of served hooks, and a prompt still blocked the next prompt. A pool covers any mix.

## Consequences

- **Memory.** Measured on the Mac on 2026-11-30, with the built runtime and a clone of this repository:
  - Idle, two processes run: the server and the first lane. Five minutes after the last hook, the server held 68 MB resident and the first lane 395 MB. The first lane does the work of the single server it replaces, so the added idle cost is the server process.
  - The server held 189 MB right after it started. It runs no hook, and its resident size fell to 48–72 MB once it sat idle.
  - Under overflow, each further lane held 302–308 MB after serving. With all three lanes up, the four processes held about 1.1 GB. The second and third lane stop after five unused minutes.
- **The cost of starting on demand.**
  - The hook that finds every running lane busy is declined, as every such hook was before this decision. A prompt then gets the cached base, and a Stop or a claim runs in its own process.
  - A lane process reported ready 201–205 ms after it was spawned.
  - In the measured run, bursts of three hooks at once met one running lane. Three hooks were declined before all three lanes were up: two prompts, answered from the cached base in 39–41 ms, and one Stop, which ran in process in 286 ms. Every hook of the four bursts after that was served.
  - A burst that needs three lanes reaches them after two overflows, because a lane that is loading starts no other.
- The server's event loop runs no hook, so a Stop's synchronous `ps` and `sysctl` calls no longer delay accepting other sessions' hooks.
- A lane that restarts is cold until it warms, and its first prompt pays for cold code. A lane restart never takes the socket away, so it causes no `no_server` or `unreachable` window.
- Exits after hooks that ran past half the budget remain at about 8% of served hooks. Each such exit now costs one lane. Bounded follow-up: record each lane exit by cause (overrun, undrained work, or abandoned cached-base preparation), then decide whether a hook that drained completely past half the budget still needs to exit. Verify the change against `laneExits` and the stage observations on the Mac.
- The launcher does not change. Every launcher version is served by lanes.
- `context-stats.json` keeps schema version 1. Its new fields are additive.

## Verification

- `terminal-context-lane.test.ts` runs a server with real lane processes.
  - A held Stop occupies the only running lane. The next hook is declined as `busy`, with nothing run for it, and starts the second lane.
  - The second lane then serves a hook while the Stop still holds the first.
  - With both busy and no third lane allowed, the next hook is declined again.
  - After both drained, the first lane takes the next hook.
  - A handed request whose commit arrived with it runs once. A client that leaves before `G` runs nothing and frees the lane. A lane that overran does not report itself idle.
- `terminal-context-lanes.test.ts`:
  - only the first lane starts with the server, and an overflow starts the next one, one at a time, up to the count;
  - a request goes to the lowest free ready lane;
  - a lane after the first is told to finish once unused for the idle time, is not restarted, and starts again on the next overflow;
  - a failed handoff frees its lane;
  - a lane that exits on its own restarts alone, with backoff, and one that never became ready waits for the next overflow;
  - finishing waits for every lane and restarts none.
- `terminal-cached-base.test.ts`: two lanes keeping one checkout record one delivery, a hold younger than a minute stands, and an older one is taken over. With the hold removed, the test fails.
- `terminal-context-warmth.test.ts` and `terminal-context-stats.test.ts` cover the remembered checkouts, the per-lane counts, and the removal of stale temporaries.
- End to end, with the built runtime, a store in a temporary home, and a clone of this repository with a copy of its event store:
  - the server started with one lane;
  - six bursts of a prompt, a Stop, and a prompt declined three hooks in the first two bursts, while the second and third lane started, and served the other 15, with no lane exit;
  - served prompts took 158–224 ms end to end, and served Stops 35–95 ms;
  - five minutes without a hook stopped the second and third lane and left the server and the first lane;
  - SIGTERM with three hooks in flight answered all three, removed the socket, wrote the stats without leaving a temporary, and every process exited;
  - SIGKILL of the server made its lane exit.
