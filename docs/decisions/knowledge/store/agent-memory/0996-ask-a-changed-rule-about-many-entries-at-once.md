# ADR-0996: Ask a changed rule about many entries at once

Status: `proposed`
Decision date: 2026-12-26
Amends: [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (decision 3, one entry in a call, for a rule that changed after an entry was settled)
Related: [ADR-0991](0991-let-the-check-against-canon-follow-its-answers.md) (the pace, which stays), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_7ca4f28ac6b799a98748dfb7, pli_523f7997bf42d2b4dba840b0

## Context

A verdict on a memory entry is kept by rule, so a changed owner rule is asked about alone, and once for each entry that was settled before it changed. One rule change on 2026-12-26 at 01h UTC made 122 settled entries due again in lervo and 86 in axli. Once all of about 3,900 entries in lervo are settled, one changed rule would cost about 3,900 calls.

**The cause.** Every call carries one entry, also when all that is left to ask is the same one rule about many entries.

ADR-0925 chose one entry in a call from a measurement with every rule in the call: calls of five and twenty entries found fewer of the true contradictions. It did not measure the case turned round, one rule and many entries.

## What was measured

The bar was written down before the run. 83 entries, 34 of lervo and 49 of axli, were judged against every rule in force, once by the way in use and twice by calls that carry one rule and up to 20 entries. 902 calls ran; none failed, and no entry was left without a verdict. Each contradiction found was then judged again on its own.

|                                   | True  | Wrong |
| --------------------------------- | ----- | ----- |
| One entry a call, earlier run     | 15    | 0     |
| One entry a call, new run         | 14    | 1     |
| One rule and 20 entries, run one  | 17    | 1     |
| One rule and 20 entries, run two  | 18    | 2     |
| Bar: true at least, wrong at most | 13.05 | 3     |

A call for one entry took 3.8 seconds at the median in lervo and 3.2 in axli; one with a rule and up to 20 entries took 5.6 to 5.9.

Limits: 83 entries, one model, and a replay beside the product. The same model gave the second judgment. How long a call takes that asks one entry about one rule was not measured.

## Decision

1. **A rule that changed is asked about up to 20 settled entries in one call.** The words, the response contract, and the number of entries are those of the measurement.
2. **The way with fewer calls is taken.** For the entry whose turn it is, a check alone costs one call for each part of the rules it misses. By the rule, each missed rule costs one call, shared by the entries that miss it. The rule is asked about several entries only when that sum is smaller. No threshold is fixed.
3. **A new entry keeps calls of its own.** So does one whose last check gave no answer, so it cannot cost other entries their verdicts.
4. **Each entry gets its own verdict, or none.** An entry that the answer leaves out, names twice, or judges against another rule is counted as failed, stays unchecked, and is asked alone after its wait. An answer that is no list of verdicts on the entries sent says nothing about any of them: the first entry is put off, and the next call asks about the others.
5. **The host log counts it.** `memoryCheck` gains `oneRuleCalls` and `oneRuleEntries`.

What stays: every entry is judged against every rule in force once; the order of the entries; the pace; one call at a time on the host; how a contradiction holds an entry back.

`packages/repository-knowledge-runtime/src/agent-memory-canon-question.ts` chooses the question, `packages/repository-knowledge/src/agent-memory-canon-one-rule.ts` holds its words and reads its answer, and `packages/repository-knowledge-runtime/src/agent-memory-canon.ts` applies the verdicts.

## Consequences

- A changed rule costs at least one call for every 20 settled entries: by arithmetic about 195 calls for 3,900 entries instead of 3,900. The installed number is unknown until it is counted.
- The first check of an entry costs what it did. The backlog of entries never asked about does not drain faster by itself; it only loses the calls that rule changes took.
- One call that fails puts off one entry, but it also spends the calls of the others: they are asked again in the next.
- In the measurement the new way found more of the true contradictions, and one more wrong one at most. A wrong hold keeps a sound lesson from its agent until the entry is written again or the rule changes.

## Alternatives

- **Several entries against every rule.** Refused by ADR-0925 with numbers, and not measured again.
- **One rule and many entries for new entries too.** It passed the same measurement, but at 5.6 to 5.9 seconds against 3.2 to 3.8 a call it took more provider seconds, 1,785 and 1,782 against 1,111. It would save characters, 3,159,540 against 7,422,694 in one run, not time.
- **Skip settled entries when a rule changes a little.** Whether a change matters to an entry is what the check decides.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-canon-one-rule.test.ts`: the most entries in a call, a new entry beside a changed rule, the way with fewer calls, a contradiction on one of several entries, an entry without a verdict, a failed and an unreadable call, a deferred question asked again, a stop during a call, and which answers are read.
- On the installed build: calls for each changed rule, from `oneRuleCalls` and `oneRuleEntries` over one day in lervo and axli apart, under pli_7ca4f28ac6b799a98748dfb7. Until then the effect is unknown.
