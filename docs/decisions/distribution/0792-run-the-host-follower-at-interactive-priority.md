# ADR-0792: Run the host follower at interactive priority

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0577](0577-keep-the-upgrade-exclusion-through-event-loop-stalls.md) (the follower's launchd process type)
Amended by: [ADR-1157](../execution/providers/resource-limits/1157-schedule-the-hook-answering-processes-as-an-application-on-macos.md) (the server and its lanes run above the follower)
Related: [resident context socket](../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md), [ADR-0734](../execution/providers/hooks/0734-drain-abandoned-work-up-to-the-run-limit.md) (the run limit), [context server sample](../../evidence/operations/context-server-sample-2026-12-08.md), pli_c65a9dd1

## Context

ADR-0577 moved the macOS follower from `Background` to `Standard` so that its upgrades would not be throttled. Since then the follower has also come to supervise the host's context server, which answers the prompt, tool, and Stop hooks that a provider waits on. The server and its lanes are children of the follower, so they get the follower's launchd clamp.

After Lervo 0.96.0 was installed on the owner's Mac on 2026-12-08 at 15:32Z, the follower log recorded 20 `contextServerExit` lines with reason `run_limit` before 17:00Z: 16 tool hooks and 4 Stop hooks. Of the 16 tool hooks, 15 named `knowledge_delivery` as work still running, 12 named `work_change`, and 11 named both. The load average stayed above 20 on 10 cores (4 performance, 6 efficiency) while eight agents worked.

The measurements, all on that Mac:

- **The clamp.** `ps -o pri` showed priority 20 for the follower, the server, and every lane, and 31 for the provider client. A test agent with `ProcessType` `Standard` ran its child at 20, and one with `Interactive` ran it at 31. Priority 20 is the utility band. A child cannot raise itself above its agent's clamp, so the plist decides.
- **The cost.** A fixed CPU-bound loop ran 10 seconds at each QoS under the same load. It finished 19,067 rounds and used 9,327 ms of CPU at default priority, 10,208 rounds and 5,991 ms at utility, and 6,651 rounds at background. Utility got about 54% of the work that default priority got.
- **The stall.** While a tool hook waited, its lane was runnable but got 0.05 to 0.15 seconds of CPU per second. Two lanes hit the run limit together at 16:59:11Z. `sample` showed about 45% of the lane's main thread waiting to run JavaScript, not blocked in I/O or a lock.
- **Ruled out.** One `readPlanLedger` read of the project's 37,617 events took about 200 ms. SQLite busy waits alone did not explain the stall, and `nice` was not set on any of these processes.

A lane that hits the run limit exits, and its replacement starts cold. Its first tool hook then spends 2 to 3 seconds of CPU, 1.1 to 1.5 seconds of it folding the work ledger. On a starved lane that cold start is slower still, so one run-limit exit makes the next more likely.

The root cause is the follower's process type. `Standard` sounded neutral in ADR-0577, but launchd runs a `Standard` agent at utility QoS. So the server runs below the provider that waits on it, and a busy host starves hooks the owner is waiting for.

## Decision

The macOS follower's plist sets `ProcessType` to `Interactive`. Apple reserves this type for work that a responsive user experience depends on. A hook that a provider waits on is such work: the owner's session does not continue until it answers. The server and its lanes then run at priority 31, like the provider client.

- The other Lervo services keep `Background`. They do not answer anything the owner waits on.
- The follower's own `lervo upgrade` runs also run at interactive priority. They are rare, and they stop every resident until they end, so finishing sooner is better for the owner.
- Detached work that a served hook hands back to the client, as the resident context socket specification describes, already starts from the client at the client's priority. This decision does not change that.
- systemd units set no priority, so Linux does not change.

The process type still comes from the runtime, as ADR-0577 requires.

Installing a release does not apply the change by itself. The follower does not replace its own service, and `--follow --status` reports `serviceDefinition: definition_outdated` until the owner, or the deploy skill, runs `lervo host upgrade --follow --service install --apply` while no pass is in flight.

## Failure meaning and privacy

No event, state, or failure code is added. If the reinstall is skipped, the server keeps running at utility priority, and `--follow --status` keeps reporting `definition_outdated`.

## Consequences

- Under load, the server and the upgrades compete with the owner's interactive apps on equal terms. Their CPU is bounded already: each hook has a run limit, and each follower run has its 90-minute bound.
- The cold-start cost after a run-limit exit remains, but it no longer feeds a cycle of starved lanes. Making a replacement lane start warm is a separate change.

## Verification

- `runtime-service-render.test.mjs`: the launchd follower renders `Interactive` and neither `Background` nor `Standard`. The Node, knowledge host, and replica services keep `Background`, and no systemd unit sets a priority. On origin/main, the follower renders `Standard`.
- Installed: after the release that carries this change and the follower reinstall, `ps -o pri` shows 31 for the context server and its lanes, and the follower log records no `run_limit` exit from a tool hook named `knowledge_delivery` in the hour after the install.
