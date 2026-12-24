# ADR-0928: Try holding a step once so the agent reads it against its lessons

Status: `proposed`
Decision date: 2026-12-24
Related: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md), [ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md), [ADR-0854](../turn-judgment/0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [ADR-0770](../turn-judgment/0770-hold-a-turn-only-for-missing-actions-and-count-language-breaks.md), [agent memory](../../../../specifications/knowledge/knowledge-store/agent-memory.md), pli_49a5a99abf97d67e19c995d8

## Context

Agents break lessons they hold in full. In 960 turns sampled from two repositories between 2026-12-16 and 12-23, two judgments that agreed found a broken lesson in 58 turns (6.0%). A small model picked the candidates first, so this is a floor.

A replay then took 28 places where an agent had broken a lesson it held (pli_98f7ff60). Each was shown the step it had drafted and could change it, twice for each condition:

| Condition                                | Breaks gone |
| ---------------------------------------- | ----------- |
| Send as drafted                          | 0 of 56     |
| Look at it again                         | 7 of 56     |
| Read it against the lessons, then decide | 25 of 56    |

In 24 places where the lesson had been kept, no draft was turned into a break, but 8 of 48 were judged worse than before, against 5 of 48 sent as drafted. More than half of the breaks stayed. No real turn has this step, so whether it helps in real work is unknown.

## Decision

1. **The hold is the comparison.** While a trial runs, Lervo refuses a covered call once, before it runs, and asks the agent to read it against the lessons in its memory. The agent's own next request does the reading. No other model is called.
2. **What is covered.** Every call that commits, pushes, or takes another consequential action, and every `lervo work` command that changes a record. Only the main session of a hired agent is covered, and only once it holds at least one lesson in full.
3. **A hold judges nothing.** It does not read what the call says, name a lesson, or decide whether the call may run, so it is not the denial by command text that ADR-0808 retired. The same call sent again always runs. After a hold, the next call of the same kind runs too, changed or not. A command form Lervo does not recognise is not held, and no code is added to catch it.
4. **Loop guard.** A turn gets at most 12 holds. Later calls run and are counted as past the limit.
5. **It is off unless a trial runs.** `lervo knowledge lesson-comparison start --days <1-14>` starts one, and it ends by itself. The turn's name alone puts half of the turns in `compare` and half in `control`, where calls are only counted.
6. **It fails open.** The hook spends at most 500 ms on it. A call it cannot finish for runs, and the hold is taken back. A call with no named turn runs and is counted outside both arms.

A check at the end of the turn was not chosen: by then the message is shown (ADR-0770) and the commands have run.

## How the trial is judged

These rules were written before the trial. The grading is the one Noel's experiment uses (pli_8051faac, pli_5c61444d).

- **Denominator:** every turn of the trial with a covered call. In the sampled week 225 of 251 and 285 of 300 turns had one, about 265 a day in the two repositories.
- **Main measure:** the share of those turns with a confirmed break of a held lesson at or after the first covered call. A held draft that was never sent is not a break. The share over the whole turn is given beside it.
- **Grading:** the grader does not see the arm. Held drafts and Lervo's refusals are taken out of the text first. Two separate gradings must agree; otherwise the answer is unknown, which stays in the denominator. Nari reads a share again by hand. An agent's own words about the hold can still give the arm away; such turns are counted.
- **Interval:** 95%, from 10,000 resamples of whole sessions.
- **Harm:** the share of turns with a confirmed owner rule break, by arm, from the turn judgments. Turns not judged are given as unknown.
- **Cost:** added seconds, requests, and tokens per turn, by arm, from the transcripts.

| Result after 14 days                                                                        | What follows                                                  |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `compare` is lower, its interval is below zero, and rule breaks are under 2 points above it | A new decision turns it on for every turn and states its cost |
| `compare` is lower, but rule breaks are 2 points or more above `control`                    | Not turned on                                                 |
| Anything else                                                                               | Not turned on; the hook and its command are removed           |

There is one early look, after 72 hours, and it can only stop the trial. It reads the held drafts that broke a lesson. If there are at least 20 and fewer than 1 in 10 were sent without the break, the trial ends.

## Limits

- **Size.** About 1,820 turns per arm are expected. That shows the replay's whole effect, a fall from about 3.4% to 1.9%, about 8 times in 10. A smaller effect may not show, and "not shown" is then not "no effect".
- **Carry-over.** An agent that is held in one turn may read its next step more carefully in a `control` turn. This hides an effect; it does not invent one.
- **Reach.** Of 59 located breaks, 23 were in a covered call and 10 came before the final message with a covered call earlier. The other 26 had no hold before them.
- **More refusals.** The sampled turns had 3.80 and 1.48 covered action calls each, so sessions in a trial are refused more often. Those holds are counted apart from rule denials.
- **Large sessions.** A session's delivery state over 64 KiB reads as empty, so the session would hold no lesson and leave the trial. The largest of 274 live files is 52 KiB.

## Cost in the hook

Time added to one covered call, 200 calls each, in a scratch repository on the owner's Mac at a load average near 15. "Full" is 128 open turns, 500 delivered entries, 256 session files, and a record of 128 turns with 32 calls each.

| State            | p50, small | p95, small | p50, full | p95, full |
| ---------------- | ---------- | ---------- | --------- | --------- |
| No trial         | 0.02 ms    | 0.03 ms    | 0.02 ms   | 0.03 ms   |
| Trial, `control` | 5.12 ms    | 7.06 ms    | 14.06 ms  | 19.03 ms  |
| Trial, `compare` | 5.09 ms    | 7.50 ms    | 14.04 ms  | 21.09 ms  |

The longest single call took 135 ms. The hook's target is 200 ms at p95. The installed hook is not measured yet.
