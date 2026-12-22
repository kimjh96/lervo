# ADR-0799: Free a served Stop's slot while its turn judgment calls

Status: `accepted`
Decision date: 2026-12-09
Amended by: [ADR-0827](0827-print-nothing-when-a-hook-has-no-answer.md) (the launcher prints nothing when it stops waiting)
Amends: [ADR-0734](0734-drain-abandoned-work-up-to-the-run-limit.md) (what the drain waits for), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md) (answers that wait for a judgment)
Amended by: [ADR-0845](../../../knowledge/store/turn-judgment/0845-answer-a-served-stop-once-no-earlier-turn-is-left-to-hold.md)
Related: [ADR-0784](../../../knowledge/store/turn-judgment/0784-give-a-served-stop-the-launchers-answer-wait-for-its-turn-judgment.md), [ADR-0772](0772-time-each-stop-operation-under-its-own-stage.md), [ADR-0773](../../../knowledge/store/turn-judgment/0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md)

## Context

The context server and its two lanes serve one hook each at a time. A process takes no other hook until its hook answered and the work it abandoned drained (ADR-0734). A hook that finds no free process runs in process, cold.

A first `Stop` judges its turn against the owner rules (ADR-0738). Its judge call and check take 11.5 to 26 seconds (ADR-0784). The `Stop` registered the whole judgment as abandoned work (`terminal-first-stop.ts:80` on main), and its answer waited for it (`terminal-first-stop.ts:113`, `terminal-stop-hook.ts:240`). The drain waits for abandoned work up to the run limit (`terminal-context-served-hook.ts:160`, `terminal-context-server.ts:187`). So a process stayed busy for the whole judgment, though it ran nothing but two model calls.

On 2026-12-08 the host's log holds 17 `contextServerExit` lines with `run_limit` whose running work includes `turn_judgment`, 15 of them that day. pli_f2abf300 records the effect: with every slot held by a judgment, `Stop` falls back to in-process runs, where `stop_reconciliation` took 3.6 seconds at the median and up to 11.1 seconds, against 1.5 seconds served on average.

Cause: a served first `Stop` keeps its context-server or lane slot until its turn judgment's model calls finish, because the judgment is tracked as abandoned work that the drain and the hook's answer wait for.

## Decision

- **Only the judgment's reads hold the slot.** A judgment reads the turn, the rules, and the record before its first model call, and those reads share the process's working directory and environment with the next hook. They stay abandoned work, so the drain waits for them as before. From its first model call, `parkedTurnJudgment` takes the judgment off the abandoned work and parks it in a process-wide registry (`terminal-parked-work.ts`), which no slot waits for.
- **The model calls keep their own environment.** `openTurnJudgmentAsk` copies the process environment when it opens, so the next hook's values cannot reach a call that is still running.
- **The served `Stop` hands its answer on.** The hook gives `io.answer` a promise of its answer and ends. The served hook reports that pending answer as `later`. The server writes it to the waiting client when it resolves, so the provider still receives the judgment's block (ADR-0738). The wait is itself parked work, bounded by the `Stop`'s run limit from the commit, 25 seconds (ADR-0784). At the limit the server closes the connection without an answer, and the launcher answers `{}`, as it does when it stops waiting. A promise that fails answers as a failed run does. A reentered `Stop` hands its answer on in the same way, so its judgment of what the turn wrote after its first `Stop` holds no slot either.
- **A process still ends with its work.** The server's and each lane's `finish` wait for parked work after their drain, so a signal or an upgrade never cuts off an answer that waits for a judgment. A relayed hook, which answers before its records with `pending`, is unchanged.
- **A judgment that does not finish stays `unchecked`.** A process that exits for other work (code 75) ends its parked judgments with it. The record then holds the turn as `unchecked`, and the knowledge resident judges it later (ADR-0773), as it does a judgment that reaches its deadline. Lervo never passes the check silently (rule_71ba2fb3).

A parked judgment may write its record after the process restored its own file mask, 0o077, in place of the client's. Its files are then readable only by their owner, which every reader of the record is.

## Rejected alternatives

- **More lanes.** Each lane holds a warm runtime of its own, and a third lane would fill with judgments as the first two did. The slot would still wait for model calls.
- **A shorter judgment deadline.** It would leave more turns `unchecked` and move the violation off the turn that made it (ADR-0784).
- **A process that answers for a judgment and retires.** The server would start and warm a fresh lane for each judged `Stop`, and replacing a process to free a slot is the workaround this decision removes.

## Consequences

- A served process takes the next hook as soon as a `Stop`'s reads finish, while the judgment's calls run.
- An answer that waits for a judgment no longer marks its process busy, so `contextServerExit` lines no longer list `turn_judgment` for the calls.
- A process holds at most one parked judgment per `Stop` it served in the last 25 seconds.

## Verification

- `apps/cli/test/terminal-context-served-judgment.test.ts`: a first and a reentered `Stop`, run through the served hook with the judgment's provider call held open, end before the call, report `later`, and drain at once. Only the reads are drained work; the judgment is parked. The answer then carries the judgment's block. Abandoning the whole judgment, draining no reads, or awaiting the judgment in either `Stop` fails it.
- `apps/cli/test/terminal-context-server-later.test.ts`: the server serves the next hook while a `Stop`'s answer waits, writes the answer when it resolves, finishes only after it went out, closes the connection at the run limit, and answers `{}` for a failed answer. A lane finishes only after its parked work. Omitting `later`, not parking the wait, or finishing either process without parked work fails it.
- **On the host.** After the release, one two-hour window of catalog 3 shows in-process `Stop`s at or below 3 percent, served `stop_reconciliation` at or below 0.5 seconds at the median, and none over 10 seconds (pli_f2abf300).
