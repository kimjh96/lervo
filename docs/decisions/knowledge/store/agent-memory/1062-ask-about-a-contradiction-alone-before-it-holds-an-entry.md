# ADR-1062: Ask about a contradiction alone before it holds an entry

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0996](0996-ask-a-changed-rule-about-many-entries-at-once.md) (a contradiction from a call about several entries holds its entry at once; a rule that one entry misses uses the words for several), [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (a suspected rule is asked about before the entries that reach an agent), [ADR-0951](0951-give-the-check-against-canon-calls-of-its-own-and-ask-first-about-what-reaches-agents.md) (a suspected rule is asked about before what last reached an agent, dormant entries included), [ADR-0973](0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (an entry just written or delivered waits behind open suspicions)
Amended by: [ADR-1079](1079-ask-about-an-entry-once-an-agent-reads-it.md) (a suspicion of a dormant entry waits until the entry wakes)
Related: [ADR-0925](0925-check-every-memory-entry-against-each-owner-rule-once.md) (one entry in a call), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_9b771cea3e323842b98abdf2, pli_ce9886627e1b581ba8bfcc57

## Context

The check against canon must find wrong entries no less accurately than ADR-0925's way, one entry in a call. The 59 holds that installed builds wrote in one day (2026-12-27T03:50Z to 2026-12-28T03:50Z, lervo 4, axli 55) were judged again: 26 right, 23 wrong, 10 unsure. ADR-0925's own sample had 12 right and 1 wrong.

**The cause.** A contradiction found by a call about one rule and up to 20 entries holds its entry at once, and such calls name sound entries more often than a call about one entry.

ADR-0996 measured 17 and 18 right against 1 and 2 wrong for such calls. Its sample was 83 entries against every rule. One changed rule that many entries come near was not in it.

## What was measured

The bar was written down before the run: the shared call finds at least as many of the true contradictions, and its share of wrong ones is no higher. One rule of axli that changed, and all 584 entries it was asked about, were judged once by each way. Each contradiction was then judged again by itself with more room to reason.

|                          | Calls | Time    | Contradictions | Right | Wrong | Unsure |
| ------------------------ | ----- | ------- | -------------- | ----- | ----- | ------ |
| One rule and 20 entries  | 30    | 317 s   | 52             | 14    | 18    | 20     |
| One rule and one entry   | 584   | 1,958 s | 36             | 15    | 7     | 14     |
| Named by both            |       |         | 33             | 14    | 5     | 14     |
| Named by the shared only |       |         | 19             | 0     | 13    | 6      |

The shared call did not meet the bar. Among the contradictions the second judgment decided, 14 of 32 were right for the shared call and 15 of 22 for the call about one entry. A shared call followed by a question about each contradiction alone would have kept 14 right and 5 wrong, in 82 calls instead of 584.

Limits: one rule of one project, one run of each way, one model that also gave the second judgment, and a replay beside the product. The last row of numbers is put together from the two runs; the two steps were not run one after the other.

## Decision

1. **A contradiction from a call about several entries is a suspicion.** It holds nothing. The entry stays due, and is delivered marked unchecked, as before the call.
2. **A suspected rule is asked about with its entry alone, before any other question.** The call carries one entry and that one rule. If it says the same, the entry is held; if not, the entry agrees with that rule and goes on to the rules it still misses. An answer that does not come puts off that entry only.
3. **The suspicion is kept.** `canon-checks.json` keeps the suspected rules in `against`, and `confirmed` beside them once a question about the entry alone gave the contradiction. A pass that ends does not ask the shared question again. A suspicion of words that a rule no longer has is dropped.
4. **A hold written before this is asked about once.** Its record does not say which kind of call gave it, so it counts as a suspicion. The entry stays held until the answer, which keeps the hold as it is or lets the entry go. On 2026-12-28 that was 3 entries in lervo and 98 in axli.
5. **A rule that only one entry misses is asked in the words for one entry.** Its contradiction needs no second call.
6. **The host log counts it.** `memoryCheck` gains `suspected`, `confirmed`, and `cleared`. `held` counts holds that began.

What stays: which entries share a call, how a call without a verdict halves the next, the order of the other entries, the pace, and the first check of a new entry, which already carries that entry alone.

## Consequences

- One more call for each suspicion: 52 beside 30 in the measured case.
- A suspicion goes ahead of entries that were just delivered, and one of a dormant entry too. The holds written before this take about 100 calls once in axli.
- 1 of the 15 true contradictions that the call about one entry found was missed by the shared call, and stays missed.
- About a quarter of the decided contradictions would still be wrong (5 of 19), as a call about one entry is wrong too (7 of 22). ADR-0925's 1 of 13 came from other entries and other rules, so the two are not a before and after.
- A build before this one reads the record. It asks again about a suspicion that holds nothing, and keeps a hold as settled.

## Alternatives

- **Ask every entry alone again.** 584 calls instead of 82 for the measured rule, for one more true contradiction and two more wrong ones.
- **Fewer entries in a shared call.** Not measured. It would cost calls for every entry, and the question alone costs them only for the few that were named.
- **Ask the shared question twice.** The same words with the same neighbours; whether two answers fail apart is not known.
- **Mark old holds as confirmed.** That would keep the wrong ones, 23 of the 49 the second judgment decided.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-canon-one-rule.test.ts`: a suspicion confirmed, cleared, kept across passes, without an answer, of a rule that changed, and followed by the rules left; two suspected rules; an earlier build's hold released, kept, and without an answer; one entry and one rule in the words for one entry. `agent-memory-canon.test.ts` in the same folder: a malformed `confirmed` is read as unreadable.
- On the installed build, 0.109.0 and later, from 2026-12-28T18:30Z to 2026-12-29T20:00Z (pli_ce9886627e1b581ba8bfcc57):

  | Project    | Confirmed | Cleared | Suspected, not asked again yet |
  | ---------- | --------- | ------- | ------------------------------ |
  | `lervo`    | 33        | 3       | 1                              |
  | `axli`     | 109       | 38      | 8                              |
  | Two others | 5         | 2       | not counted                    |

  The second question let 43 of 190 entries go (23%). No hold was left without a confirmation: 0 of 36 in `lervo` and 0 of 124 in `axli`.

- The 30 holds that began by 2026-12-29T20:10Z, 7 in `lervo` and 23 in `axli`, were read again beside the text of their rule: 13 right, 4 wrong, 13 unsure. On the day before this decision it was 26, 23, and 10 of 59. Of the decided ones, the wrong share went from 23 of 49 to 4 of 17 (24%, 95% interval 10% to 47%). At this size the fall is not shown (Fisher p = 0.15). One reader judged each hold once, without a second reader.
