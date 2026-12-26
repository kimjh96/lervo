# ADR-0976: Await the checks that guard no write

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0566](../../../operations/services/0566-fence-every-durable-convergence-write-exactly.md) (verification evidence is no longer an exact fence, and an exact fence may be followed by the awaits of an apply that checks its targets itself), [ADR-0894](0894-wait-for-git-without-holding-the-other-repositories.md) (its remaining gap)

## Context

One resident process serves every registered repository. ADR-0894 made the change fence and discovery's capture await, and left every other capture synchronous. Each of those stops the event loop, so every other repository waits for one repository's Git.

The installed host's cost lines on 2026-12-24 UTC (CLI 0.105.13 to 0.105.17, 469 cycles, all repositories) show where that time goes:

| Captures of a convergence stage   | Calls | Wall time | CPU time | Kind                     |
| --------------------------------- | ----- | --------- | -------- | ------------------------ |
| The poll while a provider answers | 6,803 | 65.1 min  | 22.1 min | current                  |
| Other captures while a stage runs | 3,221 | 41.9 min  | 12.9 min | exact, current, evidence |
| Before and after a stage          | 1,818 | 26.4 min  | 9.3 min  | current                  |
| Settlement                        | 609   | 8.3 min   | 3.2 min  | exact                    |
| Preparing a stage                 | 594   | 10.4 min  | 3.5 min  | current                  |

Over the 2,946 scope lines of that day with a capture, the mean time per call was 694 ms at the median, 2,666 ms at the 95th percentile and 36,301 ms at most. The poll runs every second while a model call lasts, so a decision that guards no write was the largest stop of all.

## Decision

- **A current check awaits its capture.** It decides whether work is worth doing. A wrong answer wastes work; the next exact fence still refuses the write.
- **Verification evidence awaits its capture.** It becomes a kind of its own, `evidence`. It is a complete capture and never answers from an earlier one. No write follows it until the stage receipt and settlement have checked the sources again.
- **A current check reads the cancellation signal again after its capture.** Work can now be cancelled while it captures.
- **Two exact fences become current checks.** The end of a failed normalization turn and the settlement of a refused answer write nothing but a stage receipt, which settlement fences.
- **The other exact fences stay synchronous.** They guard a write, settlement's right before its transaction ([ADR-0566](../../../operations/services/0566-fence-every-durable-convergence-write-exactly.md)), and blocking keeps other work of this process out of the capture itself. It does not always keep that work out of the interval before the write: six applies to the working tree still plan after their fence. There each target's hash, checked again right before the write, refuses an edit. The [source fence specification](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/source-fences.md) names each site and what guards that interval.

A capture is still written once, as steps with a blocking and an awaiting runner (ADR-0894), so no kind can check less than another.

## Rejected

- **Await the exact fences before a write too.** Work for other repositories would then also run during the capture, so the time in which an edit goes unseen would grow with that work. At the six applies that time is already open: a review measured 45 to 1,444 ms and 227 to 5,619 turns of the event loop at four of them (source build, one run, a test repository, host load near 50). There the block saves only the capture's own share, 193 to 404 ms in that run. They stay as they are because the cost lines do not yet show how much of the remaining stop is theirs.
- **Poll less often.** It would shorten the stops without removing them, and would find a changed source later.

## Consequences

- A slow Git during a provider call, a stage check or a verification delays that repository only.
- Captures do not get faster, and their number does not change. A capture that gives turns away can take longer on the clock.
- **Remaining gap:** settlement and the exact fences inside a stage still stop the loop. `discovery.settle/capture` took up to 4,490 ms per call on 2026-12-24 and 23,240 ms on 2026-12-25 (day not complete). The cost lines do not separate exact from current captures inside a running stage.

No event, state or failure code is new. `source_bytes_changed` and `knowledge_cancelled` keep their meaning.

## Verification

- `packages/repository-knowledge-runtime/test/resident-git-event-loop.test.ts` holds Git until a timer of the same process releases it. A current check and an evidence capture finish and equal the exact capture; a caller that blocks the loop fails. A check whose work is cancelled during its capture refuses with `knowledge_cancelled`.
- `test/provider-call-abort.test.ts` answers a provider call while a poll is still capturing. The poll ends before the exact fence and its write.
- The fence sweeps of ADR-0566 run unchanged: an edit at any decision check still lets no durable write through.

The effect on the installed host is not measured yet. After release, one UTC day of the same cost lines is compared with the table above. Those lines time a capture, not the stop, so they show the remaining synchronous scopes but cannot prove that the loop stayed free.
