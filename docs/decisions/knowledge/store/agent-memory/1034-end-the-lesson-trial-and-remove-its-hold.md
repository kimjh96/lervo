# ADR-1034: End the lesson trial and remove its hold

Status: `accepted`
Decision date: 2026-12-27
Supersedes: [ADR-0928](0928-try-holding-a-step-once-to-read-it-against-the-agents-lessons.md)
Amends: [ADR-0974](0974-try-having-an-agent-record-a-texts-duties-before-its-next-step.md) (no lesson trial runs beside it from the stop below on)
Related: [ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md), [agent memory](../../../../specifications/knowledge/knowledge-store/agent-memory.md), pli_2a4f4630086557aedc09fde1, pli_97a60463, pli_49a5a99abf97d67e19c995d8

## Context

ADR-0928 tried refusing an agent's step once, so that the agent read it against its lessons before it ran. Its rules, written before the trial, allowed one early look after 72 hours. The look reads the held drafts that broke a lesson. If there are at least 20, and fewer than 1 in 10 were sent without the break, the trial ends.

The look was made on 2026-12-27 in both repositories. Of 4,036 held drafts with text, 800 were read, and none was left without a judgment.

| Drafts that broke a lesson              | Count |
| --------------------------------------- | ----- |
| Sent with the break                     | 20    |
| Sent without the break                  | 1     |
| Not known whether the break was sent    | 2     |
| Sent, but the order of calls is unclear | 2     |
| Never sent                              | 3     |
| All                                     | 28    |

1 of 28 is 3.6%, so the rule ends the trial. A separate count from the stored votes also gave 28.

## Decision

1. **The trial is over.** It was stopped at 2026-12-27T09:23:43Z in one repository and less than a second later in the other.
2. **The hold and its command are removed.** `lervo knowledge lesson-comparison`, its part of the pre-tool hook, its state code, and its entry in the ADE are gone. So are the two readings only it used: whether a call changes a work record, and which message a call was drafted in. No form of a command chooses a call to hold any more, so ADR-0808 stands again without that exception.
3. **The rest of the trial is not graded.** The result by arm could not turn the hold on, because the early look had already ended it. Nothing was read by arm.
4. **What the two trials share stays.** `turn-trial.ts`, `turn-trial-store.ts`, and `turn-trial-command.ts` now serve the duty check trial of ADR-0974 alone.
5. **The kept state is removed by hand, once.** Only a later start of the same trial would have removed it, and nothing can start one now. Once this decision is on main, Juno removes `.lervo/state/knowledge/lesson-comparison/` from the two repositories (11 MB) and the copies made for the look (79 MB). The record is pli_2a4f4630086557aedc09fde1. No other repository ran the trial.

## What this changes in ADR-0974

The duty check trial goes on unchanged until 2027-01-02. Its places are still split by the lesson trial's arm, in three strata:

- **While the lesson trial ran:** `compare` or `control`, from the hash of the lesson trial's ID and the turn's name. The IDs are `lct_041663ab793349879fceb1cb` for lervo and `lct_bb3c0fc7d7434b11a5934217` for axli. `inFirstTrialHalf` gives the arm, and its first half is `compare`. The removed state is not needed for this.
- **After the stop:** a turn that opened at or after the stop is in neither arm. These turns are a stratum of their own.

The traces of a hold are still taken out of a transcript before it is graded. The rule for strata that point in opposite directions stays, now over three strata.

## Limits

- **A sample.** ADR-0928 planned to read all held drafts, and 800 of 4,036 were read. The first 300 gave 11 broken drafts, too few for the rule. The other 500 were drawn before any of them was judged, and the rule was applied once, to all 800.
- **The 7 others.** Had all 7 drafts that were unknown, unclear, or never sent counted as sent without the break, the share would be 8 of 28 (29%), and the trial would have gone on. The rule counts only drafts known to be sent without the break.
- **What it does not show.** The look says that this hold rarely changed a step that broke a lesson. It does not say that reading lessons never helps, and it compared no arms.

Agents still break lessons they hold. The duty check trial is the next attempt, and its result decides what follows.
