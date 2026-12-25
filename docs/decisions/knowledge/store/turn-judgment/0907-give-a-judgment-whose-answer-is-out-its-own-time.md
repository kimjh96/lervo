# ADR-0907: Give a judgment whose answer is out its own time

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0784](0784-give-a-served-stop-the-launchers-answer-wait-for-its-turn-judgment.md) (the judgment's deadline once the answer is out), [ADR-0845](0845-answer-a-served-stop-once-no-earlier-turn-is-left-to-hold.md) and [ADR-0850](0850-answer-a-served-second-stop-before-its-after-hold-judgment.md) (the time of the parked judgment), [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (how old an abandoned `pending` entry is), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Time, The record)
Related: [ADR-0799](../../../execution/providers/hooks/0799-free-a-served-stops-slot-while-its-turn-judgment-calls.md), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [ADR-0796](0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md)

## Context

ADR-0784 ends a turn judgment 22 seconds after its `Stop` started, because the `Stop`'s answer waited for it and the launcher waits 25. ADR-0845 and ADR-0850 then let a served `Stop` answer first and its judgment run on parked. The judgment kept the 22 seconds, although nobody waited for it any more.

The installed judgment-call records from 2026-12-22T14:00Z to 2026-12-23T06:36Z show what that cost:

- 191 of 294 judge calls of a first `Stop` timed out, and 27 of 81 of a second `Stop`. Judgments that did not finish ended 21.94 seconds after their `Stop` at the median.
- The line checks of ADR-0854 also run parked, with 60 seconds of their own. 1 of their 2,848 calls timed out.

A turn cut this way is judged later by the knowledge resident, 4 to 125 minutes after it ended in the records read. ADR-0854 sends a break back at the session's next tool call, so by then the agent has usually gone on.

15 turns that had ended `timeout` (13) or `check_unfinished` (2) were judged again on the owner's Mac, at most three at once, with a 120-second deadline. All 15 finished: 13.9 seconds at the fastest, 29.8 at the median, 76.2 at the slowest. 4 of them finished within 22 seconds and 14 within 60. 7 of the 15 had a confirmed violation that the cut had lost. The replay read the rules and open work of the time it ran, not of the turn's end, and it is not an installed result.

Cause: the judgment's deadline is computed once from the `Stop`'s start as if its answer always waited, so a parked judgment ends at a limit that protects nothing.

## Decision

- **The time follows what waits.** While the `Stop`'s answer waits for the judgment, its limit stays the handler's, as ADR-0784 sets it. Once the answer is out, the limit is 90 seconds from the `Stop`'s start. The calls end 3 seconds before either limit. One module, `apps/cli/src/turn-judgment-time.ts`, computes both.
- **Which `Stop` has which.** A served first `Stop` has the longer limit from the moment no earlier turn is left to hold, and a served second `Stop` has it from its start. An in-process `Stop`, and a served first one that still holds an earlier turn, keep the handler's limit.
- **An abandoned entry is older than any running one.** A `pending` entry reads as `unchecked` (`hook_ended`) after the parked limit and 30 seconds more, 120 seconds, instead of 60. The resident never judges a turn whose own judgment still runs.
- **A second `Stop` does not repeat a judgment that still runs.** When the first `Stop`'s entry is still `pending`, the second judges only what the turn wrote after it. The first's result, written later, keeps the `afterHold` recorded meanwhile.

## Rejected alternatives

- **No limit.** A provider call that never answers would keep the context server's process from being replaced.
- **60 seconds, as the line check has.** A turn is read whole and each suspect is then checked, so it takes longer than a stretch. One of the 15 turns needed 76 seconds.
- **A longer wait before the answer.** Every turn end would wait, which ADR-0845 removed.
- **Leaving the cut turns to the resident.** It judges each of them again with new calls, and its result comes after the turn the break belongs to.

## Consequences

- A parked judgment may hold its provider process for up to 87 seconds instead of 22, and a context server that is being replaced waits as long for it. More judgments of different sessions can run at once. The effect on the owner's Mac is unknown until it is measured.
- A judgment that now finishes makes no resident call for the same turn. Whether the total number of tokens falls is unknown.
- A turn whose process ended is judged by the resident a minute later than before.
- A `Stop` that still holds an earlier turn can be cut at 22 seconds as before.

## Verification

- `apps/cli/test/turn-judgment-served-answer.test.ts`, "the time a turn judgment has (ADR-0907)": the deadline the provider calls are given for each kind of `Stop`, the last write's lock wait after the handler's limit, and a second `Stop` whose first judgment still runs.
- `apps/cli/test/terminal-context-served-judgment.test.ts`: a served second `Stop` says that no answer waits, and an in-process one that it does.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-judgments.test.ts`: a 90-second-old `pending` entry still reads `pending`, and an `afterHold` recorded while the turn's judgment ran is kept.
- **On the host.** For one whole UTC day after the release: the share of first and second `Stop` judge calls that time out, beside 191 of 294 and 27 of 81; the time from a turn's end to its judgment; and the breaks left uncorrected at the turn's end, beside 51 of 965 turns (pli_4df4e079).
