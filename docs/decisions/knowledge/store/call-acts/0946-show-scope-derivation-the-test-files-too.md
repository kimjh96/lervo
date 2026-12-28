# ADR-0946: Show scope derivation the test files too

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0739](../0739-show-scope-derivation-where-each-areas-work-lives.md) (tests are listed, on a budget of their own), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (inputs)
Amended by: [ADR-1010](1010-search-the-repository-for-what-a-rule-scope-leaves-out.md) (a stored path scope decided without the search is derived once more)

## Context

A derived scope can miss a file its rule governs, and an agent then changes that file without the rule. ADR-0739 left tests out of the map, because an area's glob covers them with the source. The instructions said so too: each area listed its files "leaving out tests".

On 2026-12-24 seven owner rules were derived 12 times each with the map as it was, and 12 times with tests listed as well. The bar was written before the runs: the share missed falls by at least a third, with a Holm-corrected p below 0.05. Ungoverned places reached were to be reported, not tested. Two readers marked independently which places each rule governs. The governed test files a scope left out fell from 12.3% to 7.7%, by 37% (p = 0.0044), which met the bar.

Not adding ungoverned places was a condition set after the results, when the product owner chose what to change. Over the seven rules they went from 108.5 to 107.0 on average. On the two lervo rules, where the whole gain is, they rose from 4.0 to 7.2 of 136.

In lervo, where the narrow rules missed tests, no scope named a test directly, before or after. Most of the gain is under `scripts/`. Counting each governed test once per run, scopes left out 83 of 84 there before and 36 of 60 after. Under `packages/` and `apps/` they left out 49 of 276 before and 26 of 188 after, 18% against 14%. More scopes took in `scripts/quality/**` or all of `scripts/`, and such a glob brings its tests with it.

## Decision

- **Tests are listed.** Each area lists its test files and fixtures after its other files. The instructions to both sessions no longer say that tests are left out.
- **Tests have their own budget.** Tests share 120,000 characters, and all other files another 120,000. One shared budget would make source names coarser in a repository with many tests, and those names are what places a mechanism.
- **Grouping works as before.** Tests that do not fit are grouped by the same steps, and every file still matches an entry.
- **Stored scopes stay.** A derived scope is not derived again. The changed inputs discard a proposal held for its check, and an `unsure` rule becomes due 7 days after its last attempt.

No rule, repository, or directory is named in code beyond the test patterns the map already used.

## Rejected alternatives

- **Show the start of each file.** It met the same bar on the seven rules: 11.4% missed against 17.5%, 35% less (p = 0.0004). It was left out after the results, because in argo, laid out another way, it missed more: 24.9% against 9.7%.
- **List every document folder, or check each scope twice.** Neither met the bar.
- **Derive every stored scope again.** Nothing measured says which stored scopes miss tests for this cause, and three stored scopes were narrower than all 12 fresh derivations for a reason not known yet.

## Consequences

The same rules and commits, before and after. "Missed" is the share of governed files the scopes left out, averaged over rules. "Added" is the average number of places reached that neither reader called governed, out of those places. Only runs that gave a scope of paths count toward both.

| Repository and rules | Runs each | Tests missed | All files missed | Added                | Scopes of paths |
| -------------------- | --------- | ------------ | ---------------- | -------------------- | --------------- |
| lervo, 2 narrow      | 24        | 42.9 → 26.9% | 52.2 → 48.8%     | 4.0 → 7.2 of 136     | 24 → 20         |
| lervo, 2 control     | 12        | 0 → 0%       | 27.3 → 26.8%     | 46.7 → 49.8 of 188   | 12 → 11         |
| axli, 5 narrow       | 60        | 0 → 0%       | 3.6 → 3.5%       | 150.2 → 146.9 of 204 | 60 → 60         |
| axli, 3 control      | 18        | 11.1 → 5.6%  | 9.4 → 7.7%       | 161.7 → 136.1 of 278 | 18 → 17         |
| argo, 4 rules        | 24        | 13.0 → 0%    | 9.7 → 3.0%       | 26.7 → 24.6 of 76    | 19 → 18         |

- **More `unsure` answers.** None of 138 runs before, and 6 of 138 after, all for low confidence: 4 for `rule_c0f3ce29`, 1 each for `rule_d1d8f89e` and `rule_c4eab43e`. Such a rule reaches every action, so it is not missed but is delivered more often. Whether tests in the map cause this is unknown.
- **The gain on narrow rules is in lervo only.** The five axli rules missed no test before. In lervo the two narrow rules also reach more ungoverned places.
- **The argo columns do not compare the same rules.** One rule there gave a scope of paths in 1 of 6 runs before and in none after, so its tests count only before. The other argo runs gave a scope of actions, 5 before and 6 after.
- **Larger calls.** The map grew from about 195,400 to 300,600 characters in lervo, 88,000 to 128,000 in axli, and 35,200 to 48,400 in argo. Each rule takes two calls. The runs did not record tokens, so their growth is unknown. The median call took 9.7 seconds in lervo against 10.1 before, 7.6 against 7.8 in axli, and 6.6 against 6.9 in argo. The growth is accepted because it is paid once for each derivation, not on each delivery. Revert it if installed derivations miss as many tests as before.
- **What stays missed.** `rule_60478b8d` still leaves out about 3.8 of 4 known places on average, for a reason not known yet.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-rule-scope-map.test.ts`: the map of `packages/repository-knowledge-runtime/src/knowledge-rule-scope-map.ts` names tests, many tests leave the names beside them whole, tests keep their names beside grouped files in an area still marked grouped, and a group both lists hold is named once.
- `packages/repository-knowledge/test/knowledge-rule-scope-derivation.test.ts`: both instructions in `packages/repository-knowledge/src/knowledge-rule-scope-contract.ts` leave out documents only.
- The counts come from derivations replayed with the experiment's map, writing no scope. The map this code builds equals that map byte for byte at the 7 commits used: 2 of lervo, 4 of axli, 1 of argo.
- Not yet done: scopes derived by an installed CLI, and the tokens they take.
