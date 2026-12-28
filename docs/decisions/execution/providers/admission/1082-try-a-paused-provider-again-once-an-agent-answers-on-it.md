# ADR-1082: Try a paused provider again once an agent answers on it

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0536](0536-admit-provider-clis-by-contract.md) (when a pause with no known end is tried again)
Related: [ADR-0849](0849-close-the-admission-probe-budget-by-time.md) (what the tries may spend), [ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md) (a normal answer ends the agents' own limited holds), [provider pauses and probes](../../../../specs/background-knowledge-convergence/runtime/events-and-status/provider-pauses-and-probes.md), pli_19103217f1ac95362837110d

## Context

When a background call meets the usage limit, the host pauses that provider for all knowledge work. Claude names no reset time in a form the host reads, so the pause has no known end. ADR-0536 tries it again an hour later, then after 2, 4, 8, 16, and 24 hours. Nothing else brings a try forward.

Meanwhile agents use the same provider on the same host, and their answers show that the limit is over. For the agents' own work ADR-0700 already acts on this. The background pause did not look.

Three limits on the owner's Mac, read from the host's log and the sessions' transcripts (UTC):

| Limit met   | Agents answered again          | Background work without a provider | Waited after agents answered |
| ----------- | ------------------------------ | ---------------------------------- | ---------------------------- |
| 12-26 10:23 | by 10:25                       | 10:24 to 11:27                     | about 62 minutes             |
| 12-27 01:41 | in the five minutes from 02:00 | 01:41 to between 02:25 and 02:48   | 20 to 48 minutes             |
| 12-28 05:29 | by 05:30                       | 05:30 to 06:02                     | about 32 minutes             |

The background ends are the first line of any project that shows a provider again, except the last, which is the recorded recovery. Why the third ended before its hour is not known.

## Decision

1. **A turn that ends as it should is evidence that its provider answers.** At `Stop`, the hook tells the host's pause that an agent on this provider answered, and when. A turn that met the limit ends without a `Stop`.
2. **The evidence brings the next try forward; it does not clear the pause.** The agent may use another account than background work does. The native probe of ADR-0536, with observed usage, still decides.
3. **An answer brings a try a minute after the last refusal, then two and four minutes after the next ones; three in one pause.** After that, answers bring nothing until the provider has come back once.
4. **The hourly schedule runs beside them, unchanged.** It counts its own tries, so a try an answer brought neither replaces nor delays one. A host whose agents answer on another account makes three tries more in a pause than before.
5. **Only an answer after the last refusal counts,** and only the first one is written. A host with no such pause is read, never written, and a busy store is not waited for: the turn records the failure, and the next turn that ends says the same.
6. **A pause with a known end keeps it.** Claude's failure gives none, and what an answer should mean beside a named end is not decided here.

## State and privacy

The private `provider_pauses` row gains three fields: nullable `answered_at`, the time of that answer; `answered_tries`, how many tries answers brought in this pause; and nullable `last_answered_try_at`, the time of the last of them. They hold no session, agent, or account. A newer failure with no known end keeps them, and a recovery drops them with the pause. An earlier build ignores them and keeps the hourly schedule.

## Consequences

- Background work follows the agents back. A paused project looks for a provider about every five minutes, so the wait after an agent's first finished turn should be about five minutes. This is an expectation until it is measured on the installed build.
- When only background work's account is limited, background work comes back when the hourly schedule alone would bring it back. The table below replays that with the real admission and probe budget. The first 24 hours of such a pause hold seven tries; every delegation on the owner's Mac allows eight probes (ADR-0849).
- A second such pause in the same 24 hours can still spend that budget: its three tries come on top. Work then waits for the budget's window to close, as it does after eight failed probes today.
- A host where no agent works keeps the hourly schedule.

Agents answer on another account every few minutes, and one project looks for a provider every five minutes:

| Limit of background work's account | Back before this decision | Back now | Tries now |
| ---------------------------------- | ------------------------- | -------- | --------- |
| 3 minutes                          | 1.00 h                    | 0.08 h   | 1         |
| 1 hour                             | 1.00 h                    | 1.00 h   | 4         |
| 5 hours                            | 7.00 h                    | 7.00 h   | 6         |
| 6 hours                            | 7.00 h                    | 7.00 h   | 6         |
| 12 hours                           | 15.00 h                   | 15.00 h  | 7         |
| 20 hours                           | 31.00 h                   | 31.00 h  | 8         |

With 2, 4, and 8 projects, a limit of 5 hours also ends at 7.00 hours.

## Alternatives

- **Clear the pause on an agent's answer.** With two accounts, every background call would then meet the limit again.
- **Count the doubling delays from a minute for as long as answers go on.** The first form of this decision. With one project it spent the budget of eight in 4 hours 15 minutes, and a limit of 5 hours then held background work for 24.1 hours instead of 7.0.
- **Try every few minutes whatever happens.** It spends probes through a limit that lasts days.
- **Read the reset time from the provider's words.** The words name a time of day in the reader's language, and a limit can end before it: all three limits above did.

## Verification

- `packages/repository-knowledge-runtime/test/provider-pause-reprobe.test.ts`: three tries at 1, 3, and 7 minutes beside the hours to the millisecond, a newer failure and a recovery, a try the spent budget refused, an answer at or before the refusal, a second answer, a known end, a store another process holds, and an absent one.
- `packages/repository-knowledge-runtime/test/provider-cli-probe-budget-window.test.ts`: rows of the table above, with the real admission and probe budget.
- `apps/cli/test/terminal-stop-hook-failures.test.ts`: `Stop` says who answered and when, and a store that fails is recorded and changes nothing else for the turn.
- Eleven planted defects each failed one of them.
- On the installed build, not measured yet: the time from the first agent's finished turn after a limit to the first admitted background call, against the table above.
