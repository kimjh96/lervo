# ADR-0784: Give a served Stop the launcher's answer wait for its turn judgment

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-0796](0796-judge-only-the-stops-own-turn-and-leave-earlier-turns-to-the-resident.md) (a `Stop` judges only its own turn), [ADR-0827](../../../execution/providers/hooks/0827-print-nothing-when-a-hook-has-no-answer.md) (the launcher prints nothing when it stops waiting)
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (Budget from the time left), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md) (run limit)
Amended by: [ADR-0845](0845-answer-a-served-stop-once-no-earlier-turn-is-left-to-hold.md), [ADR-0907](0907-give-a-judgment-whose-answer-is-out-its-own-time.md) (the limit once the answer is out)
Related: [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md), [ADR-0734](../../../execution/providers/hooks/0734-drain-abandoned-work-up-to-the-run-limit.md)

## Context

ADR-0738 judges a turn at its first `Stop` and keeps the turn open once when the judgment confirms a violation. Only that `Stop` can send a violation back while the agent can still act on it. A turn the `Stop` leaves `unchecked` is judged later by the knowledge resident (ADR-0773), which can record a correction but cannot reopen the turn.

The judgment's time is what the handler has left, less a 3-second margin. A served `Stop` ends at the context server's run limit, 20 seconds, so the judgment ends 17 seconds after the hook started. ADR-0738 sized that on calls of 4.3 to 6.0 seconds.

The turn-judgment record of 2026-12-08 after 05:22 UTC holds 52 first-`Stop` judgments of the current turn. Five finished before their deadline, in 9 to 15 seconds. The other 47 ended 16.7 to 16.9 seconds after the hook started, at the deadline, and 18 of them are `unchecked` (`check_unfinished`). pli_11193086 names nine of Mira's eleven turns since 05:40 UTC.

The same calls, replayed from the saved requests on an idle host:

- One judge call takes 7.5 to 19 seconds, 10.6 seconds at the median, and one check call 4 to 7 seconds. A turn with a suspected violation needs both, one after the other.
- The fast tier `haiku` now resolves to `claude-haiku-5-5`, which reasons before every answer: 760 to 3,100 thinking tokens per call. `MAX_THINKING_TOKENS=0` does not stop it (760 to 1,076 thinking tokens), and `--effort low` saves about one second of six on a small request.

The launcher waits 25 seconds for a committed answer (`terminal-hook-launcher.mjs`), and Claude Code and Codex both end a `Stop` handler at 30 seconds. The 20-second run limit is the hook budget plus five seconds, set for hooks that make no model call.

Cause: the `Stop` judgment's time is bounded by the 20-second run limit of hooks that make no model call, while a judge call and its check now take 11.5 to 26 seconds together, so most first-`Stop` judgments end at their deadline.

## Decision

- **A served `Stop` has its own run limit.** The context server and each lane bound a served hook by a run limit of its kind: 25 seconds for a `Stop`, the launcher's answer wait, and 20 seconds for every other hook, as before. The watchdog, and the drain after the answer, read the same limit (`terminalContextRunLimitMs`).
- **The judgment takes the `Stop`'s time.** The handler limit is the provider's 30 seconds or, sooner, the served `Stop`'s 25. With the 3-second margin, a judgment ends at most 22 seconds after the hook started, instead of 17. The 8-second minimum, the parallel checks, and the second `Stop`'s judgment are unchanged.
- **The record and the resident are unchanged.** A judgment that still does not finish is `unchecked`, as before, and the resident judges it later (ADR-0773).

## Rejected alternatives

- **A lower reasoning effort or no thinking.** Thinking cannot be turned off for the tier, and the effort saves about 15 percent. It would also change what the judge decides, which this ADR has not measured.
- **Leaving every slow turn to the resident.** ADR-0773 drains `unchecked` turns, but a later judgment can only record a correction; the turn has ended. Sending a violation back in the turn is what ADR-0738 is for.
- **A longer run limit for every hook.** A prompt or a write claim makes no model call. A longer limit would only keep a stuck process longer before it is replaced.
- **The provider's whole 30 seconds.** The launcher stops waiting at 25 seconds and prints `{}`, so an answer after that is lost.
- **Judging only the current turn at a `Stop`.** Earlier `unchecked` turns are judged in parallel with it, each by its own call, and do not take its time. This ADR keeps them.

## Consequences

- A `Stop` whose turn needs a judge call and a check can keep the provider waiting up to about 23 seconds, instead of 18. A `Stop` that judges nothing answers as fast as before.
- A served `Stop`'s left-running work may run five seconds longer before its process exits for it.
- ADR-0773's "A longer `Stop` deadline" still holds for the resident: some turns stay `unchecked` and the resident judges them.

## Verification

- `apps/cli/test/turn-judgment-stop.test.ts`: 13 seconds into a `Stop`, the judgment still asks and holds the turn for its violation. Under the 20-second limit it made no call (`budget`).
- `apps/cli/test/terminal-context-server.test.ts`: the server times each request on its kind's run limit, so a `Stop` that runs past a prompt's limit is not ended; the run limit is 25 seconds for a `Stop` and 20 for every other kind. Reading the prompt's limit for every request fails it.
- `apps/cli/test/terminal-context-served-abandoned.test.ts`: a `Stop` that answered at once drains its abandoned work until its own 25-second limit. The watchdog counts from the commit and the drain from the answer, so draining to the prompt's limit would end that `Stop` before its watchdog. Reading the prompt's limit in the drain fails it.
- `apps/cli/test/terminal-context-serve-run-limit.test.ts`: the serve process and each lane hand their runner 25 seconds for a `Stop` and 20 for every other kind. A fixed 20-second limit in either one fails its test.
- The rest of both files and the served-hook, lane, and serve tests pass unchanged.
- **On the host.** After the release, the share of first-`Stop` judgments of the current turn that end `judged` before their deadline rises from 5 of 52, and the context server's `run_limit` exits for `stop` do not rise.
