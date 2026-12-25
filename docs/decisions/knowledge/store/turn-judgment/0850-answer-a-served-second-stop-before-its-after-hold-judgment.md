# ADR-0850: Answer a served second Stop before its after-hold judgment

Status: `accepted`
Decision date: 2026-12-19
Amended by: [ADR-0907](0907-give-a-judgment-whose-answer-is-out-its-own-time.md) (the parked judgment's time)
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("The second `Stop`": what its answer waits for), [ADR-0845](0845-answer-a-served-stop-once-no-earlier-turn-is-left-to-hold.md) ("The second `Stop` is unchanged"), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Time), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)
Related: [ADR-0799](../../../execution/providers/hooks/0799-free-a-served-stops-slot-while-its-turn-judgment-calls.md), [ADR-0784](0784-give-a-served-stop-the-launchers-answer-wait-for-its-turn-judgment.md)

## Context

ADR-0845 shipped in CLI 0.102.10 (installed 2026-12-19 03:22:44Z) and 0.102.11 (04:16Z). The `Stop` histograms of the context servers started after 03:24:50Z count 165 stops: p50 at most 1,250 ms, down from the 15 to 30 second bucket of 0.102.7, but p95 still in that bucket.

The hook-times histograms name no single hook, so the slow ones were found in the provider's own record. Claude Code writes a `stop_hook_summary` line with each `Stop` hook's `durationMs` into the session transcript. Over every Claude transcript on the host from 03:24:52Z to 06:02Z, 132 `Stop` runs of Lervo's hook: p50 1,052 ms, p90 16.2 s, p95 22.2 s. 14 took 15 seconds or more:

- 11 were a second `Stop`: the `Stop` that follows one which blocked in the same turn (`stop_hook_active`). Of the 39 second `Stop` runs, p50 was 794 ms and p95 22.4 s. Of the 93 other `Stop` runs, p50 was 1,073 ms and p95 4.4 s.
- 1 held an earlier turn (ADR-0753) and waited for its judgment, as ADR-0845 keeps.
- 2 were answered in process after the context server declined them as busy (`in_process`, `declined_busy` in their `execution.stages.observed` events); an in-process `Stop` waits for its judgment by design.

None of the 11 second `Stop` runs has a stage observation or a new judgment entry: the second `Stop` records neither, and it writes only `afterHold` onto the first `Stop`'s entry. The 22.2 to 22.4 seconds they took is the judgment's deadline, the 25-second served run limit less the 3-second margin.

Cause: `answerReenteredStop` in `apps/cli/src/terminal-stop-decision.ts` hands its answer as `judged.then(() => null)`, so a served second `Stop` answers only after its after-hold judgment's model calls end, although that judgment never holds the turn again (ADR-0738) and its answer is always that the turn ends.

## Decision

- **A served second `Stop` answers at once.** Its answer, that the turn ends, is handed before the after-hold judgment starts. The judgment runs on parked, as a first `Stop`'s does after its answer (ADR-0799, ADR-0845), and records its `afterHold` as before.
- **An in-process second `Stop` is unchanged.** Its process ends with its answer, so its answer still waits for the judgment.

## Rejected alternatives

- **Skipping the after-hold judgment.** It records whether a held turn put its violation right, which the knowledge resident and ADR-0753 read; only the wait for it goes.
- **A shorter deadline for the second `Stop`.** The judgment would then end `unchecked` more often while the answer still waited for nothing it could change.

## Consequences

- A served second `Stop` takes the time of its reconciliation, rule-check end, and freshness settlement, as its 28 runs under 5 seconds did.
- The after-hold judgment's calls run while the provider may start the next turn. A process that exits for other work ends them; the entry's `afterHold` stays missing or `unchecked`, and the resident judges the correction later (ADR-0764).
- The session's next first `Stop` may read the record before the after-hold judgment writes its `afterHold`. A violation that judgment confirms is then held at a later first `Stop` under ADR-0753, as for a violation the resident records.

## Verification

- `apps/cli/test/terminal-context-served-judgment.test.ts`, "answers a Stop after a block in the same turn before its judgment reads or calls": the served answer is empty before the judgment reads, the drain waits for its reads, and the parked work ends once its calls do. Without the change the answer is still pending after one second.
- **On the host.** After the release is installed, the `Stop` p95 of the provider transcripts' `stop_hook_summary` durations, and of the hook-times histograms of servers started after the install, compared with the 22.2 seconds above.
