# ADR-0925: Check every memory entry against each owner rule once

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (section 7: how the memory canon check is split and resumed)
Amended by: [ADR-0951](0951-give-the-check-against-canon-calls-of-its-own-and-ask-first-about-what-reaches-agents.md) (the check has calls and a time bound of its own, and what last reached an agent goes first), [ADR-0973](0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (the check runs beside the full cycles), [ADR-0996](0996-ask-a-changed-rule-about-many-entries-at-once.md) (a rule that changed is asked about up to 20 settled entries in one call)
Amended by: [ADR-1062](1062-ask-about-a-contradiction-alone-before-it-holds-an-entry.md) (a suspected rule is asked about before the entries that reach an agent)
Amended by: [ADR-1079](1079-ask-about-an-entry-once-an-agent-reads-it.md) (a dormant entry, and one no agent has read for three days, waits for a reader)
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
2. **A verdict is kept by rule.** The record keeps the rules each entry was judged against. A changed or new rule is asked about alone. A rule that is gone asks nothing, and releases what only it held; the record forgets it, so one that comes back is asked about again. A contradiction settles an entry only while the entry is held.
3. **One call judges one entry.** Several to a call was measured and refused; see below. A cycle makes at most eight calls, what two entries against four parts of the rules took before.
4. **A call without a clear verdict judges nothing.** The entry stays marked and returns after a growing wait.
5. **Entries that reach an agent go first:** the newest first, dormant ones last.

## Why not several entries to a call

The same 83 entries (60 drawn at random, 23 the check had held) were judged with the installed model and effort. Each contradiction found was then judged again, alone, by a second call that did not know the condition. The bar, set before the runs, was 90% of what one entry to a call found, 13.5.

| Entries to a call | Runs | Contradictions found | Found wrongly | Undecided | Characters sent |
| ----------------- | ---- | -------------------- | ------------- | --------- | --------------- |
| 1                 | 1    | 15                   | 0             | 2         | 7,422,694       |
| 5                 | 2    | 9 and 13             | 1 and 2       | 2 and 1   | 1,628,404       |
| 20                | 2    | 10 and 9             | 0 and 0       | 0 and 1   | 576,876         |

The check and the second judgment use one model, so both can be wrong the same way, and no person read them. One entry to a call ran once, and the 23 held entries favour it, since that is how they were found.

## Why `result` entries are held, not only marked

On 200 `result` entries drawn at random in each project, the check ran as it does here, 1,400 calls with none failed. A second call judged each contradiction again. The rule set before the run: mark without holding if more entries were held wrongly than rightly, over both projects.

| Project | Held rightly | Held wrongly | Undecided | Share held rightly (95% interval) | Carried over to all `result` entries |
| ------- | ------------ | ------------ | --------- | --------------------------------- | ------------------------------------ |
| lervo   | 2            | 0            | 1         | 1.0% (0.3 to 3.6)                 | 20 (5 to 71) of 1,974                |
| axli    | 10           | 1            | 1         | 5.0% (2.7 to 9.0)                 | 78 (43 to 140) of 1,561              |

Twelve against one, so they are held. Contradictions the check missed were not counted, so these are lower bounds. The limits above apply here too: one model, one run, no person.

## Consequences

- Every entry is checked again once after the upgrade, since the earlier record names no rules. Until then more lines carry the mark, now on `result` and `commitment` entries too.
- An earlier build never looks at `result` or `commitment` entries, so after a rollback it does not release one this build held.
- A rule change costs one call for each entry, not one for each entry and part, and keeps every other verdict.
- **The check does not catch up.** It runs after the judgment of turns and yields to the owner's work, so it made at most 51 calls a day, enough for 17 entries at three calls each. In lervo, 446 entries were last written on 2026-12-23. Most entries therefore stay marked as not checked. The mark is true; the pace is not solved here.

## Verification

Tests cover each kind, a changed rule, a rule that is gone, one that comes back, a cycle that read no rule, a text written back, no rule at all, a failed call, the order, the bound on a cycle, a rule past the cap, an unreadable rule, a deferral, and an earlier or damaged record. How many entries are settled, and how many are held by kind, is counted on the installed build; until then it is unknown.
