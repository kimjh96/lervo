# ADR-0816: Name what held each slot at a busy decline

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0677](0677-serve-concurrent-hooks-in-context-server-lanes.md) (the server's stats), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md) (`context-stats.json`)
Related: [ADR-0799](0799-free-a-served-stops-slot-while-its-turn-judgment-calls.md), [ADR-0734](0734-drain-abandoned-work-up-to-the-run-limit.md), [ADR-0722](0722-warm-the-context-server-only-in-a-quiet-time-and-name-the-work-behind-each-exit.md)
Amended by: [ADR-1046](../../../knowledge/store/delivery-evidence/1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md) (a prompt is noted when its wait is over, not when it arrives), [ADR-1203](../resource-limits/1203-let-every-hook-wait-for-a-context-server-slot.md) (so is every other hook)

## Context

The context server serves one hook itself and hands each further hook to one of its two lanes (ADR-0677). A hook that finds all three slots held is declined as `busy` and runs in its own process, cold.

The host's `context-stats.json` at 2026-12-09T09:01Z, for the server started at 06:20:43Z, counts 10,704 served hooks (10,041 tool hooks, 363 Stops, 300 prompts) and 780 `busy` declines. No lane exited or retired in that time, so every decline found three live slots that each held a hook. The stats counted the declines but not what held the slots: a hook still waiting for its commit, a hook running, the records after its answer, or the work after its drain. Without that, a slot fix can only guess which of these to shorten.

## Decision

- **The decline line stays as it is.** The installed launcher recognizes a decline by `why.startsWith('{"declined":"busy"}')` (`terminal-hook-launcher.mjs:415`). A field added to the line would make that launcher read the decline as `unreachable`.
- **The server notes the holders when it declines.** A `busy` decline adds one entry to `busyDeclines` in `context-stats.json`, tool-hook declines included.
- **The server's own slot is read at once.** `serveAcceptedTerminalContext` returns what its request holds: its kind, how long it has held the slot, its phase, and its work. The server reads that synchronously when it declines, with the decline's time from its clock, and counts itself as lane 1 (`TERMINAL_CONTEXT_SERVER_LANE`), as it does for the hooks it serves: `holding` when its request holds the slot, `free` when none does.
- **Each lane is read from the lane manager, then asked.** A lane that holds no hook is noted by its state: `stopped`, `failure_wait`, `loading`, `finishing`, `unreachable`, or `free`. For a lane that holds one, the manager knows its kind and how long it has held the slot, measured to the decline. A connection the lane does not hold yet is phase `handoff` with no work. Otherwise the manager asks the lane over IPC (`{type: "holding", query}`). A lane that answers that it holds nothing is `free`, as its `idle` is on the way. A lane answers `null` only then: a request that overran and makes the lane exit is still reported until the process exits, so a lane on its way out never reads as `free`. A lane that does not answer within 1,000 ms keeps its kind and time, with its phase and work `null`, so the stats count them as `unknown`, never as no work. A malformed answer is ignored, so it also ends as `unknown`.
- **Phases name where the hook is.** `handoff`, `commit_wait` (answered `A`, waiting for `G`), `hook` (running), `records` (answered, the records after it still running), and `after_drain`. Work is the sorted `TerminalWorkName` list of what the hook left running, as the exit lines already name it (ADR-0722); a hook waiting for its commit runs nothing yet, so its work is empty. A request whose drain left work running reports its phase with work `null`, since nothing names what is still running; the stats count it as `unknown`.
- **The stats keep tallies and a bounded sample.** `busyDeclines` holds `count`; `holders`, per lane, counts `<kind>:<phase>` or the state; `work`, per lane, counts each work name or `unknown`; `recent` keeps the latest 100 declines with the time of the decline itself, not of the lanes' answers, their kind, and every slot. The schema version stays 1, as ADR-0677 kept it when it added fields. The entry holds code names and times only, never a path, session, or prompt.

## Rejected alternatives

- **The holders in the decline line.** The installed launcher would misread every decline until each host updates it, and the client has no use for them.
- **Lanes that push their phase on every change.** Every served hook would send several IPC messages to explain the few that are declined. Asking at a decline costs nothing while no hook is declined.
- **A guessed phase for a lane that does not answer.** A lane too busy to answer within a second is itself evidence; naming it `hook` would claim what nothing showed (rule_6fe4256829e1cefe842eff64).

## Consequences

- A `busy` decline costs at most one IPC question per held lane and a stats write, all after the decline line went out, so the declined hook waits for none of it.
- If the server exits while it waits for a lane's answer, that decline is counted in `declined.busy` and not in `busyDeclines.count`, so the second can be lower.
- A lane's phase is the one it reports when asked, up to a second after the decline, not the one at the decline itself. Its `heldMilliseconds` is measured to the decline.

## Verification

- `apps/cli/test/terminal-context-server.test.ts`: a decline while the server holds an accepted hook passes its kind and `commit_wait` with no work, then `hook` with `["hook"]` once committed, then `records` with the sorted work its answer left running, each with the lanes' slots. Leaving out the `records` phase, giving `commit_wait` work, leaving work unsorted, or dropping the server's own holder fails it.
- `apps/cli/test/terminal-context-lanes.test.ts`: `slots()` reports `stopped`, `loading`, `handoff` with the time measured to the decline, a held lane's answer, `free` for a lane that answers `null`, phase and work `null` when no answer comes within a second, `unreachable`, `finishing`, and `failure_wait` until the failure wait ends. A malformed answer or one to another question answers nothing, and no answer reaches the server's message listener. Skipping `handoff`, reading `null` as holding, guessing a phase, adding to the held time, or dropping `failure_wait` fails it.
- `apps/cli/test/terminal-context-lane.test.ts`: a lane answers `null`, then `handoff`, `commit_wait`, `hook`, `records`, `after_drain`, and `null` after its idle, across one request. A lane whose request overran, with records still running or a drain that left work, keeps answering what it holds until it exits. Answering `null` for an unreleased connection, or after an overrun, fails it.
- `apps/cli/test/terminal-context-holding.test.ts`: the server's own slot is lane 1, `holding` with its request or `free` without one, ahead of the lanes; the parser accepts work `null` and rejects malformed answers. Numbering the server as another lane or dropping its slot fails it.
- `apps/cli/test/terminal-context-stats.test.ts`: the tallies count holders and work per lane, an unanswered lane's work as `unknown`, and `recent` keeps the latest 100, each dated by the decline time it is given. Dropping `unknown` work, the sample bound, or the given time fails it.
- `apps/cli/test/terminal-context-server.test.ts`: each decline passes the server's holder and a time read between the request and the busy reply.
- Not covered: reading the server's own holder after the lanes answered instead of at the decline passes these tests.
- **On the host.** After the release, the next sample of `context-stats.json` names a holder for each lane in every `busyDeclines.recent` entry, and `busyDeclines.count` matches `declined.busy` since the server started (pli_9c235aa2).
