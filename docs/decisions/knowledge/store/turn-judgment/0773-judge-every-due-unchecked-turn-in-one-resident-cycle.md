# ADR-0773: Judge every due unchecked turn in one resident cycle

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0745](0745-judge-unchecked-turns-while-turns-run.md) (one unchecked turn per cycle), [ADR-0764](0764-judge-an-unchecked-correction-again-in-the-resident.md) (the resident's one judgment per cycle), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Unfinished)
Related: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), [ADR-0675](../../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)

## Context

ADR-0745 lets the knowledge resident judge a turn its `Stop` left `unchecked` while other turns run. Its rule was one turn per resident cycle, the oldest. pli_936081fd asks that unchecked results be judged later and never left behind, and that no `unchecked` entry be older than one cycle.

The project's turn-judgment record, read at 05:36 UTC on 2026-12-08:

- From 00:00 to 03:59 UTC, 24 to 34 turns ended each hour, and every one of them is `judged` now.
- From 04:00 UTC the team of nine ended more turns: 71 in the 04:00 hour and 43 by 05:36. Their `Stop`s left 19 and 21 of them `unchecked` (29 of the 40 for `timeout`).
- All 40 `unchecked` entries carry a transcript range, and none has spent its resident attempts or judgment calls. Nothing was given up on; the resident was behind.

Two things kept it behind. The host log (`knowledge-host.log`, the repository's cycles) shows both:

- **One turn per cycle.** A cycle comes every four to five minutes, because the host runs one repository's full cycle at a time. One turn per cycle is 12 to 15 turns an hour, under what a working team leaves.
- **A held call waits a whole cycle.** While a turn runs, the host admits one background call at a time, and one call per repository at any time. When another knowledge call has the slot, the resident's call is held back (`knowledge_foreground_yield`, or `knowledge_capacity_unavailable`), and the turn waits for the next cycle. The last eleven cycles in the log before 05:26 UTC were all held back: six on a turn from 04:11 UTC, then five on one from 04:12. Each turn waited about 25 minutes, and the 293 logged cycles were held back 21 times. The log does not record the reason or which call held the slot, and this ADR does not establish it. The result now names the reason, so a later log shows it.

Cause: the resident judges at most one turn per cycle, and a turn whose call is held back waits a whole cycle, so a team that ends more turns than that leaves a growing backlog.

## Decision

### One cycle judges until none is due

- **A drain.** The resident's turn-judgment step runs the single-turn judgment again and again in one cycle, oldest first, until the record has no due turn or correction. Each run is the ADR-0745 judgment unchanged: one call at a time, outside the foreground share, the same attempts and judgment-call bounds, and the same rule that an entry a `Stop` changed meanwhile is never overwritten.
- **A held call is asked again in the cycle.** When the host holds a call back because another call has the slot (`knowledge_capacity_unavailable` or `knowledge_foreground_yield`), the drain waits 20 seconds and asks again. A held call costs the turn nothing, as before. A paused provider (`knowledge_provider_paused`), a missing delegation or budget (`knowledge_authority_unavailable`), or a provider not admitted (`provider_not_admitted`) ends the step for this cycle; those do not pass in seconds.
- **Bounds.** The step stops after 5 minutes, about one cycle's interval, so the cycle's other work and the other repositories still get their turn. It stops when the cycle is aborted, checked after each run and after each wait, so an abort during the 20-second wait asks nothing more. One turn key runs at most four times in a cycle without being held back (a turn and its correction, each within its two attempts), so a run that does not change its entry cannot spend calls for the rest of the five minutes.

### What the result says

The step's result is the last run's result with two counts: `judgedTurns`, the turns and corrections it judged, and `heldBack`, the calls the host held back. A `deferred` result names `hold`, the admission reason, when the host held its call back. Without `hold`, the judgment ran and did not settle, or a `Stop` changed the entry meanwhile.

### New fields

- **`judgedTurns`, `heldBack`** (counts) and **`hold`** (closed admission code) in the resident's `turnJudgment` result, which the host log records each cycle. Privacy: counts and closed codes only, no turn text. Failure meaning: a resident from before this change logs no counts and judges one turn per cycle.

## Rejected alternatives

- **A longer `Stop` deadline.** Claude Code ends a `Stop` handler at 30 seconds (ADR-0745), and a long turn's judgment does not fit. Fewer turns would be left `unchecked`, but some still would, and the resident would stay behind.
- **Shorter resident cycles.** The host runs one repository's full cycle at a time, for all of the host's repositories. Shorter cycles here would take time from the other repositories and still judge only one turn each.
- **Parallel calls.** The host admits one call per repository, so a second call would only be held back.
- **Keeping the judgment's answer across a held check.** That saves one judgment call when a check is held back. It does nothing for a turn whose first call is held back, which is what the log shows.

## Consequences

- With a backlog, the turn-judgment step can take up to five minutes of a cycle. A cycle with nothing due spends nothing more than before.
- Another knowledge call asking for the host's slot while a turn runs can find it taken by a resident call more often, and yields for that cycle, as ADR-0745 already allows.
- `unchecked` in the attention report and in `lervo knowledge rules violations` drains while the team works, instead of only in quiet hours.

## Verification

- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-drain.test.ts`:
  - While a turn runs, one cycle judges all three unchecked turns of a backlog.
  - A call held back for `knowledge_foreground_yield` and then for `knowledge_capacity_unavailable` is asked again after the 20-second wait, and all three turns are judged.
  - A paused provider ends the step at once and names the hold, and nothing waits.
  - Once five minutes are spent, the rest wait for the next cycle.
  - A held call whose wait would pass the five minutes is not waited for.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-drain-bounds.test.ts`, against the results of the runs alone:
  - A turn whose run never settles runs four times.
  - Runs the host held back do not count toward those four.
  - An aborted cycle runs no more, and one aborted during the wait asks nothing more.
- `packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-cycle.test.ts`: a correction the host held back names its hold, so the drain waits before asking again instead of counting a run. The rest of it and `owner-turn-capture-work.test.ts` pass unchanged: a single run still judges one turn, and the owner-turn work runs the step in its own cost scope.
- **On the host.** After the release, the turn-judgment record shows no `unchecked` entry older than one cycle except those whose resident attempts are spent. The host log shows `judgedTurns` above one in cycles that had a backlog.
