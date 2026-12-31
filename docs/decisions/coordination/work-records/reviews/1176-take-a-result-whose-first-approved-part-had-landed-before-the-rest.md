# ADR-1176: Take a result whose first approved part had landed before the rest

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (which verdict closes a result), [ADR-1026](1026-count-a-reviewers-approval-of-a-commit-wherever-it-was-said.md) (what an approval of another commit does)
Related: [approvals](../../../../specifications/knowledge/work-records/approvals.md), pli_66fd2b3dd368b00534352731

## Context

One work, `pli_df357e76`, brought two commits. Orin approved `7fecd63d91`, which landed on 2026-12-28 by `ce109e5433` (#2812). Bora approved `f5988c5036`, made on a `main` that held the first, which landed on 2026-12-30 by `431a2637ab` (#3045). Both commits are approved and both are on `main`, yet `lervo work done --commit f5988c5036` was refused with `work_not_approved`, naming Orin's review.

Cause: `unapprovedWords` needs each reviewer's last word to cover the result's own commit. That is right for a fix: when two reviewers judged one commit, both judge the fix. Here the first commit was finished and on `main` before the second was made.

## Decision

An approval of an earlier commit holds a result no longer when Git says a merge had landed that commit before the result was built on it, and another reviewer's approval covers the result.

- **What Git is asked.** The result was built on the newest commit of the default branch's own line, its first parents, that is in the result's history and is not the result itself. The approved commit must be in the history of that commit, and must not be on the line itself.
- **What still holds.** The rest needs an approval that covers the result, as for a reviewer that is gone; an earlier part approves nothing by itself. A last word that is a problem, a review still open, and an approval of a commit that landed by the same merge as the result hold as before.
- **No answer is no.** When Git gives no answer, the approval holds as before, and the next look asks again.
- **The same rule everywhere.** The closing gate, the turn end, and the look that starts reviews of landed work read the same `WorkLanded`, which now tells `covering` commits from `before` ones. A look starts no review for the earlier part's reviewer.
- **It is shown.** The requester's call says "Orin approved <commit>, which had landed before it".

No event or stored field is new. The answer is kept per tip of the default branch, as the branch's other answers are.

## Consequences

The records of two projects were read from source on 2026-12-31, against each repository as it stood. `pli_df357e76` has no holding word left on `f5988c5036`. Of 270 lervo results with two or more approved commits, 143 do not close from the records alone; Git was asked about each, and this rule frees none of them. So it is narrow, and one case is known. axli has no result with two approved commits.

One look at lervo's 5 open results took 570 ms with nothing kept and 18 ms at the same tip, at load 20 to 30. The time before this change was not measured beside it. After the default branch moves, each approved commit in a result's history costs up to four Git calls once. The installed CLI has not been looked at.

## Limits

- A branch that landed once and went on without taking `main` is not recognized by its head, because it was not built on that landing. Its landing merge is.
- A commit pushed straight to the default branch is not recognized: no merge says what landed together with it. So is every commit of a branch that lands by fast-forward or squash.
- A default branch moved forward onto a branch that merged its own side branches reads those merges as landings.
