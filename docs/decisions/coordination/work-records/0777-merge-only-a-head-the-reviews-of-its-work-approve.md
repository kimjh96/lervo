# ADR-0777: Merge only a head the reviews of its work approve

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0712](../../operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (the provider hook also refuses a merge for its reviews), [ADR-0725](../../operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (the same record and attention item carry the new reasons)
Related: [ADR-0700](0700-call-agents-only-when-work-changes.md), [approvals](../../../specifications/knowledge/work-records/approvals.md), [delivery](../../../specifications/knowledge/knowledge-store/delivery.md#a-merge-whose-head-the-reviews-do-not-approve), `pli_a3a8beb530b1f437d9db8f9e`

## Context

The team merges a pull request only at the head its reviewer approved, with `gh pr merge --match-head-commit <sha>`. Nothing enforced that. The provider pre-tool hook refused a merge only for a CLI release in flight (ADR-0712) or a release pull request behind the base (ADR-0725).

On 2026-12-08 #1465 merged at 04:46:05Z as `b952d3ae4`. Its head was `2427e04ac`, a merge of `origin/main` into the branch. Its work, `pli_72933503`, had two reviews at that time:

- `pli_057c46d6`: Orin approved `b1b94d5a2` at 01:15Z.
- `pli_ddcbc49b`: Bora found a problem at `946066e46` and `8b6edcccb`, then approved `655957752` at 03:50Z.

Neither approved `2427e04ac`. Bora approved it at 04:49Z (`pli_f8b23a5d`) and Orin at 04:54Z (`pli_bb756637`), after the merge. The work record had no result at merge time, so only the reviewers' verdict commits tie the work to the pull request.

## Decision

### 1. The hook refuses a merge whose head a carried work's review does not approve

`apps/cli/src/checkout-merge-review.ts` runs for every merge the release hold already reads (`gh pr merge`, a `gh api` merge, a GraphQL merge), before the release hold. Its order matters because a release refusal can open a merge window, while the review check changes nothing.

- **Commits.** The hook fetches the remote's default branch and the merged head into `refs/lervo/merge-check/<check>/review-<n>`, and deletes them when it ends. The pull request's commits are `git rev-list <head> --not <fetched base>`. The base is always fetched: a stale local base still lists commits `main` has merged since, so other work's reviews would hold the merge. Replaying #1465's commits against the merge's own first parent instead of the base at merge time held 13 unrelated works.
- **Carried work.** A record is carried when its `result` or `sentBack` commit is one of those commits, or when a review of it has a verdict commit among them. Only a record that has a review is judged, whatever its state.
- **Judgment.** `unapprovedHead` in `packages/repository-knowledge/src/work-record-merge-approval.ts` asks `unapprovedWords` of `work-record-approval.ts` whether each carried record's reviews approve the head, with nothing `landed`. It is the same judgment `lervo work done` makes for a result. An approval naming no commit counts only when the record's result is the head itself.
- **Refusal.** The merge is refused with `review_unapproved`. Its text names the head and, for each held work, every holding word in the clauses `lervo work done` uses for a result (`work-holding-text.ts`), where "this commit" is the head: "work <work>: <reviewer> last approved <commit>, not this commit (review <review>)". It then says: "Ask each named review's reviewer to approve this exact head with `lervo work done --commit <head>`, then merge with `--match-head-commit <head>`."

So a commit added after the approval, a merge of the base included, needs a new approval of the new head. The work-record rule for closing a result (approvals, "What a merge lands") still accepts Git's own merges of the base after the fact; the hook does not, because it judges before the merge and must finish within its budget without `git show --remerge-diff`.

### 2. A check it could not finish refuses

The ledger read, the fetch, every Git read, and a merge whose head the command does not name share 5 seconds. A failure or timeout refuses the merge with `review_unreadable` (`rule_71ba2fb394f82b0827829cd2`). A checkout that no `.lervo/project.yaml` contains, a project without an event store, or a ledger with no review record holds nothing and fetches nothing, so repositories Lervo does not manage keep the earlier behavior. A store that exists and does not read refuses.

### 3. One record and one attention item

Both reasons go to `.lervo/state/knowledge/gh-pr-merge-release-held.json` with the existing fields. The `gh_pr_merge_release_held` attention item counts `review_unreadable` in `unreadable` with `release_unreadable`, and its instruction names the reviewed refusals. No event, state, or field is added.

## Consequences

- A merge at an unapproved head is refused before it runs, naming who must approve what.
- A branch that takes `main` after approval needs one more review verdict before it merges.
- Every merge in a Lervo repository with reviews costs one more fetch of the base and the head.

## Limits

- **Unconnected work.** An open review with no verdict, on work with no result or sent-back commit in the pull request, does not tie that work to the pull request. Neither does a pull request whose work has no review record. Such a merge is not held.
- **Stacked pull requests.** The commits are judged against the default branch, so a pull request into another branch also counts its parent's commits. That refuses more, never less.
- **Paths the hook cannot see** are those of ADR-0712: GitHub's web interface, an auto-merge armed earlier, a session without Lervo's hooks, and a merge inside a script.

## Verification

- `packages/repository-knowledge/test/work-record-merge-approval.test.ts`: a commit after the approval, a re-approved head, an open review, two reviewers, an approval without a commit, a sent-back commit, and work the pull request does not carry.
- `apps/cli/test/gh-pr-merge-review-held.test.ts`: through the hook, a merge of the base after the approval is refused naming the review and records `review_unapproved` without leaving refs; the approved commit and a re-approved head merge; a stale local base holds nothing extra; an unreachable `origin` records `review_unreadable`; a checkout without Lervo holds nothing.
- Replaying #1465 on the project ledger without the two later approvals holds `pli_72933503` with `pli_057c46d6` and `pli_ddcbc49b`; the ledger as it stands holds nothing.
