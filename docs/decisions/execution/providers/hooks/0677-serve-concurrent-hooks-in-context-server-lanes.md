# ADR-0677: Serve concurrent hooks in context server lanes

Status: `accepted`
Decision date: 2026-11-29
Amends: [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md), whose server served one request at a time; [ADR-0636](0636-answer-a-served-prompt-before-recording-it.md) (busy only if no lane)
Amended by: [ADR-0705](0705-keep-context-server-lanes-light-and-name-each-replacement.md), [ADR-0711](0711-exit-a-context-server-process-only-for-work-still-running.md), [ADR-0816](0816-name-what-held-each-slot-at-a-busy-decline.md), [ADR-1046](../../../knowledge/store/delivery-evidence/1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md), [ADR-1203](../resource-limits/1203-let-every-hook-wait-for-a-context-server-slot.md)
Related: [ADR-0645](0645-answer-an-unserved-prompt-from-the-cached-base.md), [ADR-0652](0652-refuse-a-write-lervo-could-not-check.md)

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

- **The server keeps serving one hook itself.** It owns the socket and checks each request exactly as before: the line bound, the parse, the runtime, and the environment. While it holds no request, it serves the next one in its own process, as the single server did. The client protocol does not change.
- **A hook that arrives meanwhile goes to a lane.** A lane is a child process of the same runtime, started as `runtime-v2.mjs context-server --lane <n>`. The server passes the connection and the bytes read after the request line over the lane's IPC channel, and the file descriptor travels with the message. A lane serves one request at a time under the server's own rules:
  - it answers `A` and runs the hook only after `G`;
  - it applies the session's values to its own process for that request;
  - it answers, records, drains, and keeps the cached base;
  - it then tells the server it is idle.

  A lane whose work overran or did not drain exits. The server gives an overflowing request to the lowest-numbered free lane.

- **Only the lane holds a passed connection when its client commits.** Node keeps reading a passed handle in the sending process until the receiver acknowledges it, and drops what it reads. Review caught the server reading a client's `G` that way: the lane never saw the commit, and the client lost its answer after 10 s.
  - The server keeps its own copy of the connection until the lane says `received`. It then closes its copy and says `released`, with any bytes it read meanwhile. The lane writes `A` only after that, and a client commits only after `A`.
  - Each passed connection has an id, so a late message about an earlier one is ignored.
  - A client that leaves before the lane held the connection: the server gives the connection up and tells the lane to drop it.
  - A lane that dies before it held the connection: the server closes its copy, the last one, and the client falls back.
  - A channel that closes while the lane waits for `released`, as when the server exits after its own overrun: the lane drops the connection. It wrote no `A`, so the client falls back.
- **A lane outlives its server long enough to finish.** A server that exits takes the IPC channel with it. The lane passes a callback to every send and listens for the channel's errors, because Node otherwise ends a process that sends into a closed channel. It finishes the hook it holds and that hook's records, then exits with code 0.
- **Lanes start on demand.** No lane runs on an idle host. The server starts a lane when a request finds the server and every running lane busy, up to two lanes.
  - That request is declined `busy`: the client waits only 500 ms for `A`. The new lane serves later hooks.
  - While a lane that an overflow started is loading, further declines start no other, so a burst starts one process.
  - The server tells a lane to finish once no request reached it for five minutes.
  - A lane exits with code 75 after an overrun. One that does so after a request reached it exited by design: the server starts a fresh one at once, and a lane loading that way stops no overflow from starting the other lane.
  - Any other exit is a failure: before a request reached the lane, or with another code, as after a crash on the hook it ran. Nothing restarts a failed lane. The next overflow starts it again, and not before 200 ms, doubling up to a minute until the lane serves a request to its end or retires unused.
  - A lane starts with the server's own environment, not with the values of a session the server is serving at that moment.
- **One process per concurrent hook keeps the invariants.** Inside one process, the session's `PATH`, `GIT_` variables, and umask apply to the whole process. Launch hand-off is also process-wide, and exiting is the only way to drop abandoned work. The server and each lane run one hook at a time, so each rule holds per process without change. ADR-0636's records after an answer hold that process only.
- **Shared files.**
  - A process keeps a checkout's cached base only while it holds `base/<key>.lock`, created exclusively. Another process that finds the hold leaves that checkout to a later prompt. A hold older than a minute outlived the process that took it, and the next one takes it over. Without the hold, two processes could give one marker two identities and record a delivery twice.
  - Only the server reads and writes `context-warmth.json`. A lane warms only the checkouts it served.
  - Only the server writes `context-stats.json`. Lanes report each served hook and its answer time over IPC. The file adds `lanes`, `servedLanes`, `laneStarts`, `laneExits`, and `laneRetirements`, and counts the server as lane 1. The server waits for its last write before it stops on a signal, and removes stats temporaries older than a minute when it starts.
- **Stopping.** On SIGTERM, SIGINT, or its follower's disconnect, the server stops accepting and removes its socket at once. It tells every lane to finish, and exits once its own hook and every lane's finished and every lane exited. A lane also finishes and exits on its own signal, and when its server's channel disconnects, as it does when the server exits after its own overrun.
- **An exit by design does not grow the restart delay.** The follower doubled its restart delay after every server exit that followed less than a minute of life, up to a minute. The server now tells the follower once it listens, and exits with code 75 after an overrun. A server that listened and then exits with that code exited to drop a served hook's abandoned work, and the follower restarts it after the first delay, 200 ms, however often. A server that exits before it listened, or with another code, still backs off, so one that exits at once never restarts every 200 ms. An older follower ignores the message, and an older runtime backs off, as before.
- **Lane count.** At most two lanes beside the server. If one server's declines are a loss system, the observed 27% of hooks declined `busy` means an offered load of about 0.37. Three processes would decline about 0.6% at that load, and about 6% at a load of 1. A fourth would remove little, and each costs a loaded runtime.

### Rejected alternatives

- **A server that only hands requests on, with every hook in a lane.** An earlier version did that. Its server accepted without delay and kept the socket up when a lane exited, but it was a second process on an idle host: 141 MB of footprint right after it started and 52 MB once settled, left behind by loading the 7 MB runtime. The owner's Mac had 56.4 of 57.3 GB of swap in use. The delay it saves is small: while the server ran 60 hooks itself, 1,333 probe connections were answered within 85 ms.
- **Stopping the first process when idle too.** The first prompt after every pause would start a process and load its code cold.
- **Concurrent requests in one process.** Per-request isolation would need every hook path to stop reading `process.env` and the umask, and a process could no longer drop abandoned work by exiting.
- **One socket per lane, chosen by the launcher.** The launcher was 16,382 of its 16,384 bytes. A probe loop needed about 600 more bytes. It also worked only for launchers new enough to probe.
- **Separate lanes for Stops and prompts.** Claims were two thirds of served hooks, and a prompt still blocked the next prompt. A pool covers any mix.

## Consequences

Measured on the Mac on 2026-11-30 at a load average of 6 to 18. Both sides ran at once, each with its own temporary home and store and its own copy of this repository's checkout, event store, and knowledge state. The old side ran `main` at `e830adc7e` as a single server. Footprint is the `phys_footprint` that `footprint <pid>` reports; it counts compressed and swapped pages, which the resident size leaves out.

- **Idle memory does not grow.** After the same 60 hooks, one at a time (20 sessions of a prompt, a write claim, and a Stop), each side ran one process:

  | State                           | `main`, single server             | This decision, server alone       |
  | ------------------------------- | --------------------------------- | --------------------------------- |
  | Right after start               | 185 MB resident, 141 MB footprint | 186 MB resident, 142 MB footprint |
  | Right after the 60 hooks        | 319 MB resident, 301 MB footprint | 297 MB resident, 260 MB footprint |
  | Five minutes after the last one | 61 MB resident, 183 MB footprint  | 61 MB resident, 176 MB footprint  |

  Both served all 60, and no lane started.

- **What the footprint is.** Five minutes idle, each server held 21 MB of JavaScript heap after a forced collection, in a heap of 91–101 MB. A heap snapshot of each held 38 MB, and the two differed by 0.1 MB. The rest was pages V8 had freed and not returned, malloc memory, and page tables. The lane modules add nothing measurable.
- **Memory under overflow.** Three sessions at once, 90 hooks, started both lanes. Right after them the server held 359 MB of footprint and the lanes 349 MB and 332 MB, against 348 MB for the single server. Five minutes later both lanes had stopped, and the server held 198 MB, against 197 MB.
- **What overflow buys.** There the single server served 54 hooks and declined 36 as `busy`. This decision served 87 and declined 3, each of which started a lane or met one loading. A claim's p95 fell from 556–792 ms to 60–95 ms, and a Stop's from 466–1,398 ms to 309–339 ms.
- **The cost of starting on demand.** The hook that finds every process busy is declined, as before: a prompt gets the cached base, and a Stop or a claim runs in its own process. A lane process reported ready 201–205 ms after it was spawned. A pattern that overflows less often than every five minutes pays one decline each time.
- **The server's event loop still runs its own hook.** A Stop's synchronous `ps` and `sysctl` calls delay accepting the next connection, as before. In the two runs above, this server answered every probe connection within 85 ms, and the single server within 125 ms.
- **The server still exits after its own overrun**, about 8% of served hooks on 2026-11-29, and the socket is gone until the follower restarts it. Its lanes finish and exit with it, so the next overflow starts a lane again. Bounded follow-up: record each exit by cause (overrun, undrained work, or abandoned cached-base preparation), then decide whether a hook that drained completely past half the budget still needs to exit. Verify against `laneExits`, the server's restarts, and the stage observations on the Mac.
- **Why restart delays changed.** Review ran one session's hooks 430 ms apart with every 12th overrunning: 93 of 150 were declined, the longest stretch for 13.8 s. The same sequence as a lane test declined 66 of 150 before the change and 1 after; with every 4th overrunning, 121 before and 1 after.
- **What the handoff costs.** The server must take one more turn of its event loop, for `received`, before the lane answers `A`. With real processes and a stand-in hook:

  | Server's own hook        | Time to `A`, lane answers at once  | Time to `A`, lane waits for `released` |
  | ------------------------ | ---------------------------------- | -------------------------------------- |
  | Leaves the loop free     | p50 0.7 ms, p95 3.3 ms             | p50 0.7 ms, p95 2.6 ms                 |
  | Holds it in 85 ms blocks | p50 160 ms, p95 226 ms, max 236 ms | p50 245 ms, p95 312 ms, max 370 ms     |

  85 ms is the longest delay measured on a real hook, and the second row holds the loop that long back to back. The client waits 500 ms, and one that gives up falls back before committing.

- **Known limit, a recorded follow-up.** Two processes that meet one stale cached-base hold in the same millisecond can both take it over, and then record one delivery twice.
- The launcher does not change.
- `context-stats.json` keeps schema version 1.

## Verification

- `terminal-context-server.test.ts`: the server serves a hook itself while free, hands the next one to a lane with the bytes sent after its request line, declines when no lane is free, and finishes only after its own hook and its lanes.
- `terminal-context-lane.test.ts`, with a real lane process: a held Stop occupies the server, the next hook is declined and starts a lane, and the lane then serves a hook while the Stop still holds the server. The server read no byte of a connection after passing it.
- `terminal-context-lane.test.ts`, over a real IPC channel to a process that exits:
  - a lane finishes its hook and its records after its server exited, where it used to end with `ERR_IPC_CHANNEL_CLOSED`;
  - a client that commits 110 ms after the server exited is served, once the lane answered `A`;
  - a connection still waiting for `released` when the server exits, or one the server cancelled, is dropped.
- `terminal-context-lanes.test.ts`:
  - no lane starts with the server, and an overflow starts one lane at a time;
  - an unused lane is told to finish, and starts again on the next overflow;
  - a lane that served and exits with code 75 is replaced at once, and one that failed, or crashed on its hook, waits longer each time;
  - one session's 150 hooks, 430 ms apart, with every 12th or every 4th overrunning, are declined once, where the lane starts;
  - the server keeps its copy of a passed connection until the lane received its own, then closes it and passes on what it read;
  - a lane that died first leaves no copy open, and a client that left first has its connection cancelled.
- `terminal-context-supervisor.test.ts`: a server that listened and exits with code 75 restarts after 200 ms eight times in a row, and one that exits with another code, or before it listened, backs off.
- `terminal-cached-base.test.ts`: two processes keeping one checkout record one delivery. With the hold removed, the test fails.
