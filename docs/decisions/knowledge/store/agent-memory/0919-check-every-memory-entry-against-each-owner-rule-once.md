# ADR-0919: Check every memory entry against each owner rule once

Status: `proposed`
Decision date: 2026-12-24
Amends: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (section 7: how the memory canon check is split and resumed)
Related: [ADR-0693](../0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (decision 3, against canon), [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md), pli_9c1907edd646f27555fd43da

## Context

ADR-0693 decides that an entry an owner rule decides differently is held back. It names no kind. The code checked only `decision` and `feedback` entries, from its first commit on, and no reason is recorded. A `result` that breaks a rule therefore reached its agent with no mark, not even that nobody had checked it.

The check of the other two kinds hardly finished either. Its verdicts were kept by a digest of the whole rule set, so one changed rule threw all of them away, and each entry took one call for every part of the rules. Read from the stores on 2026-12-24, under the rule set in force:

| Project | `decision` and `feedback` entries | Settled | `result` entries | Rules | Calls for one entry |
| ------- | --------------------------------- | ------- | ---------------- | ----- | ------------------- |
| lervo   | 744                               | 0       | 1,970            | 67    | 3                   |
| axli    | 1,089                             | 10      | 1,561            | 56    | 4                   |

From 2026-12-16 to 12-23 the check made 1 to 51 calls a day in a project. Adding the third kind alone would only have added marks.

## Decision

1. **Every kind is checked.** Delivery, `show`, and `recall` mark any entry that is not settled. No caller decides by kind.
2. **A verdict is kept by rule.** The record keeps the rules each entry was judged against. A changed or new rule is asked about alone. A rule that is gone asks nothing, and releases what only it held.
3. **One call judges several entries,** at most 20, each with its own verdict. A cycle makes at most four calls.
4. **An entry without a clear verdict is not judged.** One left out, answered twice, or answered with a rule it was not given fails alone. A failed entry returns after a growing wait in a call half the size, down to one entry.
5. **Entries that reach an agent go first:** the newest first, dormant ones last.

## Consequences

- Every entry is checked again once after the upgrade, since the earlier record names no rules. Until then more lines carry the mark, now on `result` and `commitment` entries too.
- A rule change costs one call for each 20 entries, not one for each entry and part.
- The entries of one call could influence each other's verdicts. Whether a batch judges as well as one entry alone is measured before this merges.

## Verification

Tests cover each kind, a changed rule, a rule that is gone, a response that leaves an entry out, a failed batch, the order, a rule past the cap, an unreadable rule, a deferral, and an earlier or damaged record. How many entries are settled, and how many are held by kind, is counted on the installed build; until then it is unknown.
