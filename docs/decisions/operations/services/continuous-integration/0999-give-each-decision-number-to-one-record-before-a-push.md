# ADR-0999: Give each decision number to one record before a push

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md), decision 1 (the checks a push runs)
Related: [Commit convention](../../../../foundation/commit-convention.md), [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), `pli_962893631fe77dc33ab7a516`

## Context

Several agents write decision records at the same time, each on its own branch. Each one picked its number by looking at the highest one it could see. No code picked, reserved, or checked a number: the pre-push plan (`planPrePushChecks` in `scripts/quality/lib/pre-push-plan.mjs`) had no such check, and neither did CI. Two agents that looked before either pushed picked the same number, and a reviewer or a merge found out later.

Counted on 2026-12-26 over every commit reachable from a ref or a reflog of the owner's clone, for records first committed since 2026-12-22T00:00Z:

- **Clashes.** 42 of 136 numbers were held by two or more different records at some time. One more number had two names because its record changed its title.
- **Renumbering.** 39 of 139 records changed their number at least once, some of them up to four times. Each change renames the file and edits every place that cites it.
- **On `main`.** No number is held by two records. People caught every clash that reached a pull request.
- **Unknown.** Clashes noticed before a commit, and those in commits no ref or reflog holds any more.

## Decision

1. **A record takes its number before it is written.** `node scripts/quality/take-decision-number.mjs "<title>"` prints the file name, such as `0999-give-each-decision-number-to-one-record-before-a-push.md`. The number is one more than the highest that `main`, a local branch, a pushed branch, or a claim holds. A number that only a merge commit added counts, and one that a merge brought from another branch stays that branch's. The same title gets the same number again.
2. **A claim is a Git ref.** `refs/lervo/decision-numbers/<number>` points at a blob that holds the record's name without its number. Git creates a ref only if it does not exist, so of two agents that ask at once one gets the number and the other gets the next. Every worktree of a clone sees the refs, and nothing is added to the working tree. The name in the blob is the only content, and Git neither fetches nor pushes these refs by default.
3. **The push checks it.** The pre-push check runs `decision-number` when the branch changed a decision record that still exists. It refuses a new record with `decision_number_taken` when another record holds its number on the branch, on `main`, in a claim, or on a pushed branch, and it names the holder. A number nobody holds is claimed at that moment, so a record written without decision 1 is covered from its first push.
4. **A record keeps its number when it moves or changes its title** on its own branch, and on a branch stacked on it.
5. **A claim ends when `main` holds the number.** The next take removes it.

## Alternatives

- **Number a record when it merges.** No clash is possible, but reviews, code comments, and other records cite the number while the branch is open, and each would change at the merge.
- **Drop numbers.** Every record, document, and comment cites them.
- **Check in CI only.** The clash would show after the push, when the number is already cited, and two open pull requests could still pass side by side.

## Limits

- **One clone.** All agents work in worktrees of one clone on the owner's Mac. A second clone sees another's number only once it is pushed and fetched. The push check fetches `main` alone, so a branch pushed from another clone counts from the last full fetch.
- **A changed title after an amended commit.** If the earlier name is in neither the branch's commits nor the base, its own claim looks like another record's. The push is refused, and the record takes a new number.
- **Abandoned records.** Their claims stay, and their numbers stay unused. Gaps are harmless.
- **An unpushed record that never took a number** is seen once it is committed on a local branch. Before that, the first push decides.
- **No connection.** When `main` cannot be fetched, the take says `decision_number_base_stale` and goes by the last fetch.

## Verification

- `scripts/quality/test/decision-number-claims.test.mjs` runs both commands in two worktrees of a scratch clone: four records that ask at once, the same title again, a number committed, renamed to, or pushed without a claim, one that only a merge commit added, a merge that only brings another branch's record, one `main` took meanwhile, a claim whose record landed, a stacked branch, and a changed title.
- `scripts/quality/test/decision-number-order.test.mjs` covers a claim lost after the reading and a failed claim, and `decision-numbers.test.mjs` covers each judgement.
- `scripts/quality/test/pre-push-plan.test.mjs` covers when the check runs.
- In the owner's clone on 2026-12-26, two takes with their fetch took 0.99 and 0.85 seconds.
- Counted again with the same method, over the five days from the merge (2026-12-26T18:28Z) to 2026-12-31T18:35Z: 11 of 175 numbers clashed (before, 42 of 136), and 10 of 176 records changed their number (before, 39 of 139). In each clash at least one side had picked its number by hand. No number is held twice on `main`. The same clashes stay unknown as before.
- No earlier check follows from this: a push met each clash before `main` did, at about two renumberings a day.
