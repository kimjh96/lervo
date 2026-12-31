# ADR-1176: Take a result whose first approved part had landed before the rest

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (which verdict closes a result), [ADR-1026](1026-count-a-reviewers-approval-of-a-commit-wherever-it-was-said.md) (what an approval of another commit does)
Related: [approvals](../../../../specifications/knowledge/work-records/approvals.md), pli_66fd2b3dd368b00534352731

## Context

One work, `pli_df357e76`, brought two commits. Orin approved `7fecd63d91`, which landed on 2026-12-28 by `ce109e5433` (#2812). Bora approved `f5988c5036`, made on a `main` that held the first, which landed on 2026-12-30 by `431a2637ab` (#3045). Both commits are approved and both are on `main`, yet `lervo work done --commit f5988c5036` was refused with `work_not_approved`, naming Orin's review.

Cause: `unapprovedWords` needs each reviewer's last word to cover the result's own commit. That is right for a fix: when two reviewers judged one commit, both judge the fix. Here the first commit was finished and on `main` before the second was made.

## Decision

An approval of an earlier commit holds a result no longer when Git says that commit had landed, as it was approved, before the result was built on it, and another reviewer's approval covers the result.

- **What Git is asked.** The result was built on the newest commit of the default branch's own line, its first parents, that is in the result's history and is not the result itself. The approved commit must be in the history of that commit.
- **What "as it was approved" means.** Every commit after the approved one, up to the merge that brought it to that line, must be Git's own merge of two parents. A merge that the approved commit's own branch made may only take in what the default branch held. So a fix that nobody approved, or a conflict resolved by hand, that landed in the same merge keeps the approval holding, whichever later commit the result names. At most 32 merges are looked at.
- **What still holds.** The rest needs an approval that covers the result, as for a reviewer that is gone; an earlier part approves nothing by itself. A last word that is a problem, a review still open, and an approval of a commit that landed by the same merge as the result hold as before.
- **No answer is no.** When Git gives no answer, the approval holds as before, and the next look asks again.
- **The same rule everywhere.** The closing gate, the turn end, and the look that starts reviews of landed work read the same `WorkLanded`, which now tells `covering` commits from `before` ones. A look starts no review for the earlier part's reviewer.
- **It is shown.** The requester's call says "Orin approved <commit>, which had landed before it".

`apps/cli/src/work-landed-before.ts` asks Git what landed before, and `apps/cli/src/work-own-merge.ts` whether Git makes a merge by itself, also for `apps/cli/src/work-landed.ts`. `apps/cli/test/work-landed-before.test.ts` holds the scenes.

No event or stored field is new. The answer is kept per tip of the default branch, as the branch's other answers are.

## Consequences

The records of two projects were read from source on 2026-12-31, against each repository as it stood. `pli_df357e76` has no holding word left on `f5988c5036`. Of 270 lervo results with two or more approved commits, 143 do not close from the records alone; Git was asked about each, and this rule frees none of them. So it is narrow, and one case is known. axli has no result with two approved commits.

One look at lervo's 5 open results took 1,859 ms with nothing kept, beside another test run, and 23 ms at the same tip. The time before this change was not measured beside it. After the default branch moves, each approved commit in a result's history costs three Git calls and one for each merge of its landing, once. The installed CLI has not been looked at.

## Limits

- A branch that landed once and went on without taking `main` is not recognized by its head, because it was not built on that landing. Its landing merge is.
- A commit pushed straight to the default branch is not recognized: no merge says what landed together with it. So is every commit of a branch that lands by fast-forward or squash.
- A fix that landed by a merge of its own between the approved part and the result is not seen: Git cannot tell it from anyone else's work on the default branch. The same holds for a branch that one landing brought beside the approved commit. Only their own records say whether they were approved.
- A commit that landed and was reverted later still counts as landed before. The approval was of the commit, and the revert is work of its own on the default branch.
- A default branch moved forward onto a branch that merged its own side branches reads those merges as landings.
