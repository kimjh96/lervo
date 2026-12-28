# ADR-0991: Let the check against canon follow its answers

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0973](0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (decision 2, one call every 30 seconds, and the 10 seconds after a refused call in decision 3)
Amended by: [ADR-0996](0996-ask-a-changed-rule-about-many-entries-at-once.md) (a changed rule is asked about up to 20 settled entries in one call)
Amended by: [ADR-1065](../../documents/links/1065-compare-decision-records-beside-the-cycles.md) (the comparison of decision records rests the same way)
Related: [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (one entry in a call), [ADR-0810](../../maintenance/admission/0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md) (background calls while turns run), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_bb8ec9ad8a39b65e79fe5f09, pli_523f7997bf42d2b4dba840b0

## Context

ADR-0973 took the check out of the full cycles and started one call every 30 seconds in each repository. On the installed 0.106.1 and 0.106.2 it still falls behind. From 2026-12-25T22:00Z to 2026-12-26T04:42Z, from the host log:

|                                       | lervo        | axli         |
| ------------------------------------- | ------------ | ------------ |
| Passes, of which ended by their time  | 75, 73       | 76, 75       |
| Calls                                 | 535          | 543          |
| Calls refused for want of a gap       | 413          | 422          |
| Entries settled                       | 193          | 152          |
| Entries due after the first hour, end | 3,755, 3,811 | 2,793, 2,791 |

**The cause.** The check starts at most one call every 30 seconds in each repository, although an answer takes about four. That allows 120 calls an hour, and refused calls left about 80. An entry needs three calls in lervo and four in axli. Agents write 12 to 30 new entries an hour in lervo, and a changed owner rule asks about every settled entry again, so the entries that were never asked about do not drain.

ADR-0973 chose 30 seconds from a replay that took a call to last 12 seconds. The host's admission table, sampled for 420 seconds on 2026-12-26, showed 21 calls of the check with a median of 4.2 seconds, a shortest of 3.4, and a longest of 11.4. No background call of any kind ran for 47% of that time.

## Decision

1. **The pace follows the answers.** After an answer the check rests as long as the answer took, and at least four seconds. The time of an answer starts when the provider is asked: finding its CLI and waiting for the host lock come before and are not counted. No time between calls is fixed. When the Mac or the provider is slow, answers take longer and the check asks less often by itself. The rest is never longer than a call may run, 120 seconds: a longer time on the clock means that the Mac slept during the call, and the check goes on after waking.
2. **A refused call is tried again after three seconds.** The least rest is longer than that, so while the check of one repository rests, the check of another that waits for the host's one gap asks at least once. Two repositories with entries due take turns.
3. **A call that gave no answer to read is followed by at least 30 seconds**, the pace of before, so a provider that fails at once does not mark entry after entry as failed.

What stays as it is: one such call at a time on the host, only while no other background call runs, never counted by a cycle's or a turn's call; one entry in a call; the split of the rules; the order; the length of a pass. No entry and no rule is checked less.

`packages/repository-knowledge-runtime/src/beside-cycles-pace.ts` holds the three times and the rest, and `packages/repository-knowledge-runtime/src/agent-memory-canon.ts` applies it.

## What it is expected to do

This is arithmetic from the sample, not a result. Other background calls held the lane for 28% of the time. Two repositories that take turns on the rest can make at most about 600 calls an hour at 4.2 seconds each, about 300 in each, against about 80 now. About 11,000 calls are open in lervo and 9,500 in axli, so they would take about two days.

## Consequences

- **More provider use while it catches up.** At about 11,000 tokens a call, up to about 80 million tokens a day in each repository, against the 32 million ADR-0973 accepted. The sum of the open calls does not change; they come sooner. Once nothing is due, no call is made. The owner puts this work before usage limits, and an unchecked entry reaches agents until it is checked.
- **More work on the owner's Mac.** The provider process of a call used under one second of processor time and at most 276 MB in three trial calls. Still one runs at a time. It ran for a quarter of the sampled time and may now run for up to about 70%.
- **More refused calls.** A refused call reads the delegation, the model selection, and the admission table, and starts no provider. In the worst case, a pass that never finds a gap, there are 100 in a pass instead of 30.
- **More usage events**, one for each call.
- **Two background provider processes run at once more often.** No cycle's or turn's call waits for a check call, because the check has its own row in the admission table and other callers leave it out. A cycle's call that starts while a check call runs therefore runs beside it. In a simulated hour with the real admission rule, a review found this for 4% of the cycles' calls, against 1 to 2% before.
- **A changed rule still asks about every settled entry, one call each.** Once all of about 3,900 entries in lervo are settled, one changed rule costs about 3,900 calls, about half a day at this pace.

## Alternatives

- **A shorter fixed time.** It would again be a guess at how long an answer takes. Too short, it leaves the other repository no gap; too long, it idles.
- **No rest.** The check of one repository would hold the gap until its pass ends, and the other would only be refused.
- **Two calls at a time.** It would double the processes beside the owner's work, and the one lane is not full.
- **Several entries in a call.** ADR-0925 refused it: with every rule, calls of five and twenty entries found fewer of the true contradictions.
- **Check fewer entries or rules.** It would lower the count and leave entries unchecked.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-canon-pace.test.ts`: the rest after a slow, a quick, and an unreadable answer, after a call during which the Mac slept, a refused call, the end of a pass, and two repositories that share one gap with answers of 1, 4.2, and 20 seconds.
- On the installed build, one day in lervo and axli apart, against the table above: calls, refused calls, entries settled and due, tokens, and the share of delivered texts whose entry was checked against every rule. Before, that share was 17% in lervo and 15% in axli for deliveries of 2026-12-26 from 00:00Z to 03:00Z. Until then the effect is unknown.
