# ADR-0796: Judge only the Stop's own turn and leave earlier turns to the resident

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("Later, as foreground work of the same agent"), [ADR-0784](0784-give-a-served-stop-the-launchers-answer-wait-for-its-turn-judgment.md) (the rejected alternative "Judging only the current turn at a `Stop`"), [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md) (which entries a hold takes), [ADR-0747](../../../coordination/work-records/0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) (the records an earlier turn is judged against at a `Stop`), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (the record, Sent back once, Unfinished)
Amended by: [ADR-0955](0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md)
Amended by: [ADR-0907](0907-give-a-judgment-whose-answer-is-out-its-own-time.md)
Related: [ADR-0773](0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md), [ADR-0745](0745-judge-unchecked-turns-while-turns-run.md)

## Context

ADR-0738 judges a turn at its first `Stop`. When a judgment does not finish, the turn is left `unchecked`, and the session's next first `Stop` judges the two oldest such turns with its own, in parallel, within the same deadline. ADR-0784 raised that deadline to 22 seconds after the hook starts and kept the earlier turns in the `Stop`.

pli_11193086 reports that first-`Stop` judgments still end at their deadline. In the record after the v0.96.0 install, 59 first-`Stop` judgments ran to the deadline, and 57 of them had an earlier `unchecked` turn of the same session open when they started. Of the 14 that had none, 12 finished before the deadline.

The same turns, judged again from their saved transcripts through the real `Stop` path on this Mac at a load average of 7 to 10:

- A `Stop` that judges its own turn alone takes 10.4 to 18.7 seconds: the judge call 8.4 to 13.4 seconds and a check 3.1 to 5.3 seconds. The CLI start takes 0.7 to 1.3 seconds, reading the transcript about 2 milliseconds, and the rules 12 to 200 milliseconds.
- The same `Stop` with two earlier turns takes 17.8 to 22.0 seconds. The earlier turns' judge calls take 11.6 to 19.9 seconds, so they miss again and stay `unchecked`, and their calls slow the `Stop`'s own.

Cause: a first `Stop` also judges up to two of the session's earlier unchecked turns in parallel and waits for all of them (`EARLIER_TURNS = 2` and the `Promise.all` over its jobs in `apps/cli/src/turn-judgment-stop.ts`). Those are the slow turns that already missed, so the `Stop` runs to its deadline, their calls slow its own, and a turn that misses again is taken by the next `Stop`.

## Decision

- **A `Stop` judges its own turn only.** The first `Stop` makes one judgment, of the turn that just ended, within the deadline ADR-0784 set: the handler limit less 3 seconds, and no call with less than 8 seconds left.
- **Earlier turns are the resident's.** An `unchecked` turn is judged by the knowledge resident, which drains every due turn in one cycle (ADR-0773) whether or not a turn runs. Its calls take the `owner_rule_turn_rejudge` purpose, outside the foreground share, as before. The resident judges a promise against the records open when the turn ended, as ADR-0747 states for it, so a first `Stop` no longer reads records closed since an earlier turn ended.
- **What the resident confirms is held at the next `Stop`.** A violation the resident records is held at the session's next first `Stop` that holds, through ADR-0753: the two oldest entries of the last day with a violation no hold reached, without judging them again. An `unchecked` entry whose judgment confirmed a violation before a check did not finish is one of them, since nothing judges it at a `Stop` anymore.
- **The second `Stop` is unchanged.** It still judges what a held turn wrote after its hold, and judges the turn again when the first judgment did not finish, within its own time.

## Rejected alternatives

- **Keep the earlier turns and give the own turn priority.** The calls still share the host's provider slot and the `Stop`'s process, and the earlier turns, slow already, would miss again and be taken again by the next `Stop`.
- **Judge one earlier turn instead of two.** It halves the queue the `Stop` waits on, not the cause: a slow turn that misses is still taken again by every following `Stop`.
- **A longer deadline.** The launcher waits 25 seconds and the providers end the handler at 30 (ADR-0784).
- **A lower reasoning effort.** It saves about one second of six and changes what the judge decides, which nothing has measured.

## Consequences

- A `Stop` makes at most one judge call and its checks, so its time is its own turn's, as in the measurement below.
- A violation in a turn whose `Stop` did not finish is held at the session's first `Stop` after the resident records it, instead of the next `Stop`. When the resident judges it while that `Stop` runs, the hold waits one more `Stop`. A session with no later turn holds nothing, as before.
- A hold names at most two other turns, the ones ADR-0753 takes, instead of four.
- A turn the resident fails to judge in its two attempts, or in three calls, was left to the session's next `Stop`. It now stays `unchecked`, reads as `unjudged` after a day, and `rule_compliance_unchecked` counts it, so no judgment is passed as kept. Each resident call has 120 seconds, not a `Stop`'s 22 for the whole judgment, so a turn that fails there twice would most likely fail at a `Stop` too.
- A first `Stop` reads one set of rules and one set of open records, so the `earlierTurn` option of the rule selection is removed. The read of records closed since a turn ended stays for the resident and for a second `Stop` that judges its turn whole again (ADR-0747).

## Verification

- `apps/cli/test/turn-judgment-stop.test.ts`:
  - "leaves a turn whose check did not finish unchecked, and the next Stop judges only its own turn": the next `Stop`, holding or not, sends one judge request with only its own turn's words and leaves the earlier entry as it was. On the code before this change, the request carries the earlier turn's words too, and the test fails.
  - "keeps a first turn whose check did not finish unchecked with its range, for the resident": the next `Stop` returns no hold and leaves the entry unchanged. Before, it judged the earlier turn and held for it.
  - "holds once for an earlier turn the resident judged after its Stop, written while this Stop judged": the resident's violation, written during a `Stop`, is held by the following `Stop` and named once, and the `Stop` after that holds nothing.
- `apps/cli/test/turn-judgment-unmarked.test.ts`: "is left with its range for the resident when its check did not finish" fails on the code before this change.
- `apps/cli/test/turn-judgment-promise.test.ts`: an earlier turn's promise the resident confirmed is held at the next `Stop`, and that `Stop`'s second `Stop` records it put right.
- **On this Mac.** With the change, through the real `Stop` path and the real provider, three runs each at a load average of 11 to 15, 24 `Stop`s in all:
  - The four turns of the measurement above: 8.7 to 16.6 seconds, 12.5 at the median and 15.9 at p90. All finished before the deadline.
  - Each of the four sessions' latest turns, with two earlier `unchecked` turns in the record: every `Stop` made one judge call and left both earlier entries as they were. Eight finished in 10.4 to 16.9 seconds. Four ran to the 22.0-second deadline because the turn's own judge call alone took more than 21.6 seconds: Juno's latest turn in 3 of 3 runs (a 15,382-character request) and Eren's in 1 of 3 (13,111). Another turn's request of 15,113 characters took 10.4 to 13.8 seconds, so size alone does not explain it.
  - All 24: 14.4 seconds at the median, 22.0 at p90. The resident judges the four that missed. A single judge call that runs past the deadline is a separate cause, not removed here; pli_4e32959d records the follow-up.
- **On the host.** After the release, the first-`Stop` judgments that end at the deadline fall below the 12 of 14 that finished without an earlier turn open, and `rule_compliance_unchecked` does not rise, since the resident drains the turns a `Stop` leaves.
