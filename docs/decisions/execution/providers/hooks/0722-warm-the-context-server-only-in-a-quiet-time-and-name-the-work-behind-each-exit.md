# ADR-0722: Warm the context server only in a quiet time and name the work behind each exit

Status: `accepted`
Decision date: 2026-12-05
Amends: [ADR-0705](0705-keep-context-server-lanes-light-and-name-each-replacement.md), [ADR-0711](0711-exit-a-context-server-process-only-for-work-still-running.md), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)
Related: [ADR-0677](0677-serve-concurrent-hooks-in-context-server-lanes.md), [ADR-0717](../../verification/0717-cap-concurrent-heavy-checks-on-one-host.md)

## Context

With release 0.84.0 on the Mac, the follower's log named 29 context server exits from 10:21 to 10:59 UTC on 2026-12-04. Of these, 21 were `undrained` (17 tool hooks, 2 prompts, 2 Stops) and 8 were `run_limit` (4 tool hooks, 3 prompts, 1 Stop). Twenty-five came from the server, lane 1, and four from lanes 2 and 3. A server exit also ends both lanes, because each lane exits when its server's channel closes. So every server exit replaced three processes, which matches the roughly 40 starts measured in those 37 minutes. From 10:21:47 to 10:26:02 the server exited twelve times, 11 to 24 seconds apart. Before that window and for the rest of the day, exits came one or two an hour, and each came in a burst of hooks: an upgrade, or several sessions starting at once.

Everything below was read from the host or measured in a separate copy of the installed 0.85.0 runtime, without touching a running Lervo process.

- **What the log could say.** Each line named a reason and a hook kind, but not which work was still running. A tool hook's work includes its knowledge delivery (a three-second deadline), its work-change line (500 ms), and its claim. Any of these that a deadline gives up on is drained for two seconds before the process exits. The log could not tell them apart.
- **What a new server did first.** A server warmed the four checkouts it remembered as soon as it listened. In the copy, that took 3.2 s of CPU and brought its footprint from 133 MB to 338 MB. Warming one checkout took 0.8 s and 264 MB, and warming none took 0.3 s and 133 MB. A full garbage collection afterwards released nothing.
- **Warming did not hold the server.** The server counted itself busy only while it served a request. A hook that arrived while it warmed ran at once in the same process, beside about three seconds of preparation. It ran slower, and its deadlines abandoned more work. That hook also applied its session's values to the whole process while the warming read them.
- **The cascade.** A burst slowed one hook enough to leave work running past its drain. The replacement server then warmed four checkouts while the burst went on, so its first hooks ran slower still, and the next one exited too. Lanes warm nothing (ADR-0705), and they served about half the hooks but caused 4 of the 29 exits.
- **Load.** Release 0.85.0 caps concurrent heavy checks across sessions (ADR-0717). From then to 02:00 UTC on 2026-12-05 the log named six exits, all at bursts, and no cascade. The cap lowers the load but does not remove what made one exit cause the next.

## Decision

- **Warming waits for a quiet time.** The server warms only after ten seconds in which it received no request itself, and while none holds it. A lane's requests do not count: a lane is its own process and never shares one with warming. It checks ten seconds after it listens and once a minute after that. A server that replaces one during a burst warms nothing until the burst ends.
- **A hook never runs beside warming.** Each request is noted, then waits for any warming in flight before it runs. The wait counts as part of the hook's time. Warming starts only when no request holds the server, so the two never share the process. The wait is bounded at five seconds, about six times one checkout's preparation on an idle host. A hook still waiting then fails as any failed hook does, and the process exits naming `warming`, so warming that never ends cannot hold every hook until its run limit and be logged as the hook's fault.
- **Only the latest checkout is warmed.** The code that warming exercises is shared by every checkout. `context-warmth.json` now remembers one path. A file written by an earlier release that lists four is read for its last one.
- **Each exit names the work still running.** Every deadline, and every place that abandons or tracks work, names it with a fixed code: a stage id, or a name such as `knowledge_delivery`, `work_change`, `claim_decision`, `branch_recheck`, or `prompt_memory`. The exit line adds `running`, the sorted names of the work still running: `{"at": <time>, "contextServerExit": {"lane": <n>, "reason": <reason>, "kind": <kind>, "running": [<name>, ...]}}`. For `undrained` and `run_limit`, it lists what is still running, with `hook` while the hook itself, or its records after an early answer, still runs. For `failed`, it lists only work that kept the hook from starting, which is `warming`, and is otherwise empty. For `left_running`, it is empty, because the reason already names the work. The names are code constants, so the line still holds no path, session, or prompt.

### Rejected alternatives

- **Treating warming as busy, so a lane takes the hook.** At a server start no lane runs, so each such hook would start a lane process (133 MB) instead of waiting about 0.8 s for one warm.
- **A longer drain.** It keeps a process busy for work that may never end, and it leaves warming beside the hooks that come after.
- **A smaller V8 footprint (`--optimize-for-size`).** It brought the warmed copy from 336 MB to 175 MB but raised its CPU from 2.9 s to 4.5 s, which slows the hooks this decision protects.
- **Keeping lanes longer than five unused minutes.** Each server exit also replaced both lanes, so most lane replacements end with the server exits. A lane retired after five idle minutes frees about 130 to 250 MB on a host where RAM is the concern, and it starts again in about 0.3 s of CPU. The stats file counts lane starts, retirements, and exits apart, so a retirement is not counted as churn.

## Consequences

- A server that starts during a burst serves at 133 MB and spends no CPU on warming until the burst ends. It then grows to between 264 and 303 MB, measured twice, instead of 338 MB at once. The built runtime of this change held 134 MB for its first ten seconds in the copy, then warmed one checkout in 0.8 s of CPU.
- A hook that arrives while the server warms waits up to the length of one checkout's preparation, about 0.8 s on an idle host, and at most five seconds.
- A prompt for a checkout other than the latest is cold after a server restart.
- Each exit line names the work behind it, so the next measurement can name a cause for each exit.

## Verification

- `apps/cli/test/terminal-context-warmth.test.ts`: a restart warms nothing until requests stop for the quiet time; a request waits for warming in flight, and stops waiting for warming that never ends; only the latest checkout is remembered and warmed. All four failed before this change.
- `apps/cli/test/terminal-context-served-abandoned.test.ts`: work a deadline abandoned and the drain left running is named, and so is the hook while its records still run after an early answer. Both failed before this change.
- `apps/cli/test/terminal-context-server.test.ts`: each overrun reports what was still running, `hook` for a hook that never answered, and `warming` for a hook that failed waiting for it. These failed before this change.
- On the Mac after release, over two hours with normal team load: count `contextServerExit` lines (target: none outside a release upgrade) and read `running` for any that remain. Also check `laneExits` in `context-stats.json` (target: none) and the server's process start time (target: unchanged except at upgrades).
