# ADR-1065: Compare decision records beside the cycles

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0930](0930-compare-each-new-decision-record-with-the-older-ones.md) (where the comparison runs, its limit of calls in a cycle, its admission, the order of requests, and which records a commit asks about), [ADR-0973](../../store/agent-memory/0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (the gap between background calls serves two kinds of work, not one), [ADR-0991](../../store/agent-memory/0991-let-the-check-against-canon-follow-its-answers.md) (its rest between calls holds for both), [ADR-1036](../../maintenance/cycle-observation/1036-record-where-convergence-stood-when-its-turn-ends.md) (a cycle's outcome no longer carries `comparedBacklog`), [ADR-1053](../../maintenance/admission/1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md) (requested comparisons are no longer a step of a turn), [ADR-0787](../../maintenance/admission/0787-assess-owner-turns-outside-the-foreground-share.md) (a comparison in flight does not defer an assessment), [ADR-0810](../../maintenance/admission/0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md) (one comparison call may run beside its one background call), [ADR-0675](../../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (a comparison call is not counted as a background call in flight)
Amended by: [ADR-1121](1121-let-requested-comparisons-use-the-whole-day.md) (the two lanes share the day's calls, and requests go first)
Amended by: [ADR-1147](../../maintenance/cycle-observation/1147-judge-beside-the-cycles-in-a-process-of-its-own.md) (a pass runs in a process of its own beside the resident)
Related: [ADR-0962](../../maintenance/admission/0962-read-the-days-ci-runs-outside-the-full-cycle.md) (work that only waits leaves the cycle), [decision record comparison](../../../../specifications/knowledge/document-freshness/decision-comparison.md), pli_49dd3e6ca09982140b644564

## Context

ADR-0930 compares each new decision with the older ones, so that a difference nobody declared reaches its author. It did not lower the share of decisions that merge with such a difference. Three counts by one method:

| Decisions merged              | With an undeclared difference | 95% interval |
| ----------------------------- | ----------------------------- | ------------ |
| 60, before ADR-0930           | 32 (53%)                      | 41% to 65%   |
| 28, on 2026-12-26             | 9 (32%)                       | 18% to 51%   |
| 39, from 2026-12-27T03:45:20Z | 20 (51%)                      | 36% to 66%   |

The last count does not differ from the first (Fisher, two-sided, p = 1.0). The 20 decisions differ from older ones in 33 pairs. The installed store says what became of each:

| What the installed comparison had for the pair | Pairs |
| ---------------------------------------------- | ----- |
| Never compared                                 | 15    |
| Picked, and the judgment never finished        | 8     |
| Found to differ                                | 5     |
| Judged the same                                | 3     |
| Not picked                                     | 2     |

So 23 of the 33 were lost because no question was asked in time. The model missed 5. Three of the five that were found reached the author 1.6, 6.3, and about 12.7 hours after the commit that asked; the author wrote the header within minutes of each answer.

**The cause is where the comparison runs.** It was a step of the full cycle. One full cycle runs on the Mac at a time, and every repository waits for that slot. In about 27 hours this repository had 40 cycles, and 21 of them reached the comparison. Its open requests grew from 22 to 45. ADR-0973 removed the same cause for the check of agents' memory: work that only waits for an answer follows the pace of cycles, not the pace at which it arises.

**Most of the queue was not waited for.** Of 56 requests, 26 asked about a file its checkout no longer had, 19 about an edit that had changed since, and 3 about bytes the default branch had already held. Eight still stood. A commit that merges the default branch asked about every record it brought in, so other agents' decisions filled the queue, and their differences were shown again in checkouts that had not written them, one of them at least 14 times.

Gaps between background calls are plentiful. From 07:00Z on 2026-12-27 to the end of that day the memory check made 2,060 calls in this repository, all in gaps.

## Decision

1. **The comparison runs in passes beside the full cycles.** A cycle has no comparison step any more. A pass reads the default branch, the requests, and the relation web once, asks one question after another, and starts no call after 5 minutes. A call may take up to its own time limit beyond that. An upgrade does not wait for it: a pass that is told to stop abandons its call, and every earlier answer is saved.
2. **Its calls only fill gaps, on the terms of ADR-0973.** A call is admitted while no other background call runs on the host, and no cycle's or turn's call waits for it or counts it. The memory check and the comparison have one admission row each, and only one of the two runs at a time. After an answer the comparison rests as long as the answer took, at least 4 seconds, so the other one finds the gap (ADR-0991).
3. **A request brings the next pass forward.** The resident watches the store's file. Opening the store to read it leaves the file untouched, status time included, or the watch would wake itself without end. A request it has not read starts a pass at once, and a pass that is running ends before its next call and starts over with the request in its order. Otherwise a pass follows when a retry or the next day's calls come due, and after each cycle.
4. **What an author still waits for goes first:** a record the default branch does not have, then an edit of one it has, then a request whose checkout no longer holds what it asked about, each oldest first. Merged records nobody asked about come after all of them. A request a checkout left is still kept, because the checkout may come back to it.
5. **A commit asks only about its own decisions.** A record whose bytes the default branch already holds is not noted. When Git cannot tell within the commit's time, every record is noted, and the resident settles a merged one without a call.
6. **The limit is the day, not the cycle.** Each lane keeps its 240 calls in a UTC day. The 12 calls and 1 call a cycle are gone.
7. **It reports for itself.** The host log gets a `decisionComparison` line for each pass that called, found no gap, or could not work: calls, calls for merged records, calls with no answer, refused calls, decisions still open in both lanes, why it ended, what put it off, and when it resumes. A pass that had nothing to do writes nothing.

What the questions are, what an answer must quote, how a difference is shown and settled, and the inserted `Amended by:` line stay as ADR-0930 says. Nothing refuses a commit, a push, or a merge.

`packages/repository-knowledge-runtime/src/decision-comparison-pass.ts` holds a pass, `packages/repository-knowledge-runtime/src/decision-comparison-requests.ts` the order of requests, `packages/repository-knowledge-runtime/src/resident-decision-comparison.ts` when a pass runs, `packages/repository-knowledge-runtime/src/resident-passes.ts` the schedule both kinds of work share, `packages/repository-knowledge-runtime/src/beside-cycles-pace.ts` the pace, and `apps/cli/src/resident-decision-comparison-line.ts` the log line.

## States, privacy, and failure meaning

- A pass ends as `no_records`, `none_due`, `budget_spent`, `time_spent`, `request_arrived`, `deferred` with the reason in `deferral`, `stopped`, or `relation_web_stale`. After `deferred` and `relation_web_stale` it is tried again in 5 minutes; after `relation_web_stale`, only a request that pass did not read comes sooner. A null count of open decisions means the pass read none, not that there are none.
- A pass that throws is reported as a failure of the resident and tried again after a growing wait.
- A question without a usable answer is retried on the terms of ADR-0930, so one record cannot take every call.
- The log line holds counts, codes, and times. It holds no path and no text of a record.

## Consequences

- The pace follows the answers. How long a request then takes to its complete answer, and the share of undeclared differences, are not known until they are counted on the installed build.
- It uses more tokens. The limits of ADR-0930 stay, but cycles left most of them unused: about 40 calls a day for merged records, at about 22,000 tokens a call. Now up to 240 a day can run in each lane, which is about 5.3 million tokens each. About 988 merged records were not compared on 2026-12-28; at about 5 calls each they take about 20 days.
- Two provider processes run side by side more often: a call beside the cycles, and a cycle's or turn's call that starts while it runs. There are never two calls beside the cycles at once.
- The memory check finds fewer gaps while decisions are due. Its own count of refused calls, `noGap`, shows it.
- A decision that merges within minutes of its commit can still merge before its answer.
- The 5 pairs the model judged the same or did not pick are not helped by this.

## Rejected

- **More calls in a cycle.** ADR-0930 went from 3 to 12, and the queue still grew. The number of cycles is the limit, and a longer step makes the other repositories wait.
- **Hold a merge until the answer is there.** It would stop landings on a model's pace, and the three authors above wrote the header without being held.
- **Drop requests whose checkout moved on.** A branch switch would lose a question the agent comes back to. Last place costs nothing while others wait.

## Verification

- `packages/repository-knowledge-runtime/test/decision-comparison-pass.test.ts`: the order of questions and lanes, the day's limits, gaps, retries, the end of a pass, a request that arrives, and a stop.
- `packages/repository-knowledge-runtime/test/decision-comparison-requests.test.ts`: the order of requests and when one ends.
- `packages/repository-knowledge-runtime/test/resident-decision-comparison.test.ts` and `packages/repository-knowledge-runtime/test/resident-passes.test.ts`: when the next pass runs, what brings it forward, failures, and which passes are told.
- `packages/repository-knowledge-runtime/test/provider-admission-beside.test.ts`: one row for each purpose, and one call beside the cycles on the host.
- `apps/cli/test/decision-comparison-checkout.test.ts`: a commit that merges the default branch asks only about its own decisions.
- On the installed build, decisions merged over one day are counted by the same method, with the sample, the 95% interval, the time from a request to its complete answer, wrong findings, calls, and tokens, on `pli_49dd3e6ca09982140b644564`. Until then the effect is unknown.
