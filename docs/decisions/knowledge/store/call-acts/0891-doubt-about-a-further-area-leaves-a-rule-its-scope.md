# ADR-0891: Doubt about a further area leaves a rule its scope

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0739](../0739-show-scope-derivation-where-each-areas-work-lives.md) (what `high` confidence means, what the check is told), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (deriving scope: confidence and the check)

## Context

A rule whose scope derivation stays `unsure` reaches every action. On 2026-12-22 a reviewer judged a change with no interface file against every owner rule that reached it: 36 rules, 34 without a path scope, among them the rules about interface text, design tokens, and shared controls. The reviewer passed those over by title (pli_11313544).

Twelve rules about how Lervo shows things were derived again with one added field that asked for the reason, without writing any result. One was derived. The reasons named three causes, all in the instructions:

- **Doubt about a second area.** The proposal knew the rule's main work but lowered its confidence because another area, such as the CLI, might be governed too.
- **Specifying documents refused.** The proposal is told to list the documents that specify the governed work as paths. The check was not, and refused them because the rule does not name them.
- **A missing action.** A scope holds paths or actions, never both. The check did not know that and asked for `commit` next to paths.

## Decision

- **Confidence is about the rule's main work.** When the words settle that work and leave open only whether a further area is governed, the proposal includes that area whole and keeps confidence `high`: one delivery too many costs less than a change made without the rule. It leaves an area out only when the rule plainly does not govern work done there. `medium` and `low` are for a rule whose main work is open, whose areas in doubt are too many to list, or whose entry the map does not support.
- **A general word is not narrowed.** A rule that names an application governs that one. A rule that names a kind of work in general words governs it in every area that does it, not only where it is most usual. Both sessions are told this.
- **The check is told what the proposal was told.** A scope of paths is not missing an act. Its paths rightly include the tests of the governed work and the documents that specify it. Only the `documents` entries must be documents the rule names. An area in doubt belongs in the scope: its absence misses governed work.

The code still accepts only `high` confidence with an agreeing check, and the check still refuses a scope that misses governed work or includes other work. No rule is listed in code, and no scope is written by hand.

## Rejected alternatives

- **Settle doubt by leaving the area out.** The first version said to leave out a further area when the rule's words do not describe its work. It derived 6 and 5 of the 12 rules, but two rules about the whole interface got scopes without `apps/cli`, and nothing in the result showed the doubt. A derived scope is not derived again, so the miss would have stayed.
- **Accept `medium`.** It would accept guesses, as ADR-0739 says.
- **Write the scopes by hand, or list interface rules in code.** Each new rule would need another entry.
- **Derive the unsure rules at once.** The 7-day wait keeps a judgment from being drawn again until it comes out differently. The changed instructions are new inputs, so each rule becomes due once 7 days have passed since its last attempt.

## Consequences

The instructions were replayed against the same rules on 2026-12-22, writing nothing:

| Rules derived                                   | Old instructions, two runs | New instructions, two runs |
| ----------------------------------------------- | -------------------------- | -------------------------- |
| 12 rules about how Lervo shows things           | 1, 2                       | 4, 4                       |
| 2 rules that already hold a scope, as a control | 0, 0                       | 0, 0                       |

What the derived scopes leave out, and how many of the 19 files of the change the reviewer had judged (#2051) they reach:

| Rule                                    | Runs derived | `apps/cli` | `packages/ui` | Files of #2051 |
| --------------------------------------- | ------------ | ---------- | ------------- | -------------- |
| `rule_32ee0807` host identity           | 1, 2         | covered    | left out      | 4              |
| `rule_482902df` design tokens           | 1, 2         | left out   | covered       | 0              |
| `rule_8dbb7749` ADE keeps the essential | 1            | left out   | covered       | 0              |
| `rule_91a2d91c` ADE acts first          | 1            | left out   | left out      | 0              |
| `rule_60478b8d` interface text          | 2            | left out   | covered       | 0              |
| `rule_8d673d34` shared controls         | 2            | left out   | covered       | 0              |

- `rule_20ae4d45`, about the whole interface, stayed `unsure` in both runs. In the first the check refused the scope because it left out the CLI.
- `rule_60478b8d` shows the limit. In run 1 the proposal doubted the CLI and the rule stayed `unsure`. In run 2 it left the CLI out, naming the rule's words about JSX, buttons, and the ICU catalog, and the check agreed.
- `rule_91a2d91c` was derived without `packages/ui` in run 1. In run 2 the check refused the same omission.
- Six of the 12 stayed `unsure` in both runs because the proposal's confidence was not `high` or the check refused the scope. They still reach every action.
- A model's answers vary between runs, so which rules get a scope is not certain.
- A derived scope is not derived again when the instructions change, so no rule loses the scope it has.

## Verification

- `packages/repository-knowledge/test/knowledge-rule-scope-derivation.test.ts`: the check is told what the proposal was told to give, and both sessions are told to keep an area in doubt.
- Not yet done: the rules derived again by an installed resident.
