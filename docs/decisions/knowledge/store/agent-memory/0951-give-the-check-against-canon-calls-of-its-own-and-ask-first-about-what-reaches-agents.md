# ADR-0951: Give the check against canon calls of its own, and ask first about what reaches agents

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (the order of the check, its limit in effect, and a bound on its time), [ADR-0881](../../maintenance/admission/0881-give-owner-turn-work-its-own-provider-call.md) (the check does not spend the one call of owner-turn work)
Amended by: [ADR-0973](0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (the check runs beside the cycles, one call every 30 seconds; decisions 1, 2, 4 and the upgrade part of 6)
Amended by: [ADR-1062](1062-ask-about-a-contradiction-alone-before-it-holds-an-entry.md) (a suspected rule is asked about before what last reached an agent, dormant entries included)
Amended by: [ADR-1079](1079-ask-about-an-entry-once-an-agent-reads-it.md) (a dormant entry is not asked about until it wakes)
Related: [ADR-0773](../turn-judgment/0773-judge-every-due-unchecked-turn-in-one-resident-cycle.md), [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (decision 4, unused text), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_523f7997bf42d2b4dba840b0

## Context

ADR-0925 checks each memory entry against each owner rule once, at most eight calls a cycle, and says the check does not catch up. By 2026-12-24 it had settled 0 of 3,299 entries in lervo and 1 of 2,691 in axli.

**The cause.** The limit of eight never applied: all owner-turn work of a resident cycle shares one provider call (ADR-0881), so the check made at most one call a cycle, while one entry needs three calls in lervo and four in axli, and a newer entry always went first.

Counted from the stores and the host log for 2026-12-24 UTC, on the installed CLI:

|                                                        | lervo   | axli    |
| ------------------------------------------------------ | ------- | ------- |
| Entries written or changed                             | 482     | 41      |
| Resident cycles that reached agent memory              | 111     | 113     |
| Check calls made                                       | 44      | 82      |
| Checks put off because the shared call was spent       | 68      | 82      |
| Checks put off for another reason                      | 17      | 5       |
| Tokens of the check                                    | 496,715 | 850,811 |
| Texts of entries delivered to agents                   | 10,737  | 8,082   |
| Distinct entries among them                            | 1,095   | 621     |
| Distinct entries that make up half of these deliveries | 103     | 66      |

The last two rows show where a call counts: a few entries make up most of what agents read. The newest are not always among them.

A second defect kept the evidence for that from being read. `unused.json`, the count of sessions each entry reached, is about 420 KB in both projects, and it was read with the 64 KB bound of a private record. Each scan therefore began the count again from the store's first event, lost the notices it still had to write, and gave the growth report no use at all.

## Decision

1. **The check has its own calls.** It no longer spends the one call that owner-turn work shares, so the limit of eight a cycle of ADR-0925 is in effect. The limit is not raised. Host admission, the foreground share, provider pauses, and the call ceiling hold as before.
2. **It is bounded in time.** No call starts later than five minutes into the check, the bound ADR-0773 gives the judgment of unchecked turns, which shares the cycle. The host runs one repository's cycle at a time, so a long check delays every repository. The bound limits when a call starts: with a last call that runs to its own limit of 120 seconds, the check can take about seven minutes.
3. **What reached an agent goes first.** The order is the later of when the entry was written and when its text last reached a session. Dormant entries stay last. The times come from the store's delivery events, read on from where the last check stopped, and are kept in `reached.json`. The first read starts at the newest event, so no history is read, and a check that found nothing new writes nothing.
4. **The cycle says what the check did.** Its result carries the calls made, the entries settled, held, released, and failed, how many are still due, and why the check ended.
5. **The count of unused text is read with the bound its size needs**, one named value for both state files.
6. **It can stop between two calls.** With one call a cycle there was nothing to stop. Before each call, the check ends when:
   - the cycle was aborted, because the resident stops or lost ownership. A call the abort cut short says nothing about its entry, so no failure is recorded and nothing delays it; an answer that did arrive is kept.
   - an upgrade waits for the host. The upgrade gives up after 15 minutes. The judgment of unchecked turns runs before the check in the same cycle, five minutes and a call, and no boundary lies between the two. A call in progress finishes, so the upgrade waits for at most one call of the check.
7. **Each answer is kept before the next call starts.** The record of checks was written once, after the last call, so an error or a killed process lost up to seven answers, about 77,000 tokens, and the next cycle asked for them again. It now loses at most the one in progress. The record is written up to nine times a cycle instead of once; it was 12 KB in lervo on 2026-12-25 and grows with the entries checked.

In `packages/repository-knowledge-runtime/src/agent-memory-canon.ts` the check holds its bounds, `packages/repository-knowledge-runtime/src/agent-memory-canon-due.ts` the order, `packages/repository-knowledge-runtime/src/agent-memory-reached.ts` the time of the last delivery, and `packages/repository-knowledge-runtime/src/agent-memory-cycle.ts` the result.

## What it is expected to do

The three days to 2026-12-24 were replayed from the records, with every call admitted and no cycle made longer. The figure is the share of texts delivered on 12-24 whose entry was not checked against every rule. The first number leaves the rule set unchanged; the second includes the rule changes of those days.

| Order and calls a cycle     | lervo       | axli      |
| --------------------------- | ----------- | --------- |
| Newest first, 1 (as it was) | 100% / 100% | 95% / 97% |
| Newest first, 8             | 70% / 88%   | 70% / 79% |
| Last delivered first, 1     | 95% / 99%   | 93% / 93% |
| **Last delivered first, 8** | 40% / 67%   | 32% / 49% |
| Last delivered first, 16    | 14% / 40%   | 10% / 29% |

It is a replay, not a result. **It does not check every entry.** Most text agents read would be checked, and the rest keeps its mark.

## Consequences

- **More provider use.** At most about 900 calls a day in each project, against 44 and 82. At about 11,000 tokens a call that is about 10 million tokens a day in each.
- **Longer cycles.** A call took about 8 to 17 seconds, estimated from the host log. Eight add about one to two and a half minutes to a cycle whose median was 392 seconds in lervo and 381 in axli. The other repositories wait for it, and so does normalization. The regression is accepted because the check could not do its work without it. It is judged on the first installed day by the cycles a day and the convergence calls against 2026-12-24 (131 cycles in lervo, 120 in axli). If normalization slows, the bound of decision 2 is lowered.
- Other owner-turn work, such as the scope of a rule, no longer loses its call to the check.
- After the upgrade the order is by written time alone until texts have been delivered again.

## Alternatives

- **Raise the limit.** It changes nothing while the shared call is what binds.
- **Give all owner-turn work more calls.** The check runs beside other stages, so it would still take what they need, and each has its own bounds.
- **Run the check while the host waits for admission, or beside convergence.** Both hold a provider slot that a turn or a stage may need, and add a second place where the check runs.
- **Send all rules in one call.** It would cut the calls per entry from three or four to one. ADR-0925 found fewer contradictions with more entries in a call; what more rules in a call do is not measured. It needs its own experiment.

## Verification

- `agent-memory-canon-pace.test.ts`: eight calls with the shared call untouched, also when that call is already spent; the bound on time; the order by last delivery; the first read; a damaged record; an entry no longer current. For the stops: an abort during a call and after an answer, an error at the eighth call with seven answers on disk, and an upgrade waiting before the first call and between two.
- `packages/repository-knowledge-runtime/test/upgrade-priority-yield.test.ts`: a resident cycle tells the check of a waiting upgrade, and runs practice learning without that sign, because its verification step would stop on it. `agent-memory-cycle.test.ts`: the counts of the result and the reason it ended. `agent-memory-retire.test.ts`: a count larger than 64 KB goes on from where it stopped.
- On the installed build, one day in lervo and axli apart: entries written or changed, entries settled, the share of delivered texts not checked yet, tokens, cycles, and convergence calls, against 2026-12-24. Until then the effect is unknown.
