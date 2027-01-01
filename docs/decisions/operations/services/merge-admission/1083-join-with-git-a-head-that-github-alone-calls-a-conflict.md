# ADR-1083: Join with Git a head that GitHub alone calls a conflict

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md), decision 3 (how a landing joins its heads, and when a head conflicts)
Amended by: [ADR-1193](1193-let-one-run-on-main-land-what-passed.md) (decision 3: the command ends once the last three steps failed)
Related: [ADR-1080](1080-run-every-landing-on-mains-own-code-and-let-a-wrongly-split-landing-stand-again.md), `pli_bfe6479eead835e6c83a01e2`

## Context

On 2026-12-28 GitHub called three approved pull requests conflicting (#2833, #2858, #2863) that Git merged into `main` without a conflict. Each conflict costs a merge of `main` into the branch, a new approval, and a whole new run.

- **The cause is two merge bases.** A branch merged an approved head that had not landed yet, and merged `main` as well. Then that head landed. The head and the older `main` are now both merge bases of the branch and `main`. Git merges with all of them. GitHub's answer is the one that a merge with only the first base gives.
- **The three cases.** #2858 had 2 merge bases (`5eb545a8e7` and `28c42e032a`, the head of #2840). An earlier head of #2863 had 2, and one of #2833 had 5. In each, Git found no conflict with all bases, and found one with the first base alone.
- **The other open pull requests agree.** GitHub had an answer for 21 on 2026-12-28. A merge with the first base predicted all 21. 19 merged and had one base each. #2835 had one base and a real conflict, and #2858 was the case above. No pull request had two bases and a clean answer from GitHub, so that case was not seen.
- **The merges API answers the same way.** It refused #2858 with HTTP 409 on a branch at the tip of `main`.

Agents build on each other's approved work, so this history comes back.

## Decision

1. **Git decides whether a head conflicts.** When GitHub's merges API answers 409 for a head, the driver merges it with `git merge-tree`, which uses every merge base. A conflict there is a conflict. The queue then goes on as ADR-1047 says.
2. **GitHub holds exactly the tree Git made.** The driver sends the changed entries to GitHub's tree API and compares the ID of the tree with Git's. Only an equal tree becomes a merge commit, with the branch and the head as its parents. The commit's message says how it was made. When the tree differs, the branch stays as it was, and only that head leaves the queue, with `landing_merge_changed`.
3. **A Git that cannot answer blames no head.** The other heads land without it, the driver says why with `landing_head_waits`, and the next landing tries it again. When no other head joined, the step passes the group over and joins the next one ([ADR-1097](1097-let-urgent-and-never-failed-heads-land-before-the-heads-of-a-failed-landing.md)). When none is left, the step fails, and the driver tries again up to 15 times in a row, as it does when GitHub does not answer. The request stays in the queue.
4. **Nothing in the checkout changes.** The driver fetches the two commits without writing a ref, and writes no file. It pushes nothing: the commit is made through GitHub's API, as the other merges of a landing are.

The heads and the approval stay as they are. Code quality verifies the landing with this merge in it, as it does for every other one.

Telling agents not to merge a head before it lands was not taken, because work that builds on an approved head needs it. Making every merge with Git was not taken either: GitHub's own merge takes one call, and only a refused head needs more.

## Consequences

- **A head that never passed is not helped.** GitHub starts no pull request run while it calls the pull request conflicting, and `land` needs a pass. Merge `main` into such a branch. A run that exists already can be run again, because its plan merges with Git.
- **The pull request page still says that the branch has conflicts** until the landing merges. The merge button stays closed; `land` is the way in.
- **A landing can meet it too.** When `main` moves so that an open landing has two merge bases with it, GitHub calls the landing conflicting. The queue closes it and joins the same heads on the new `main`.
- **Text that is not UTF-8 cannot be joined this way** when both sides changed it, because the tree API takes text as UTF-8. The head leaves with `landing_merge_changed`, and merging `main` into it helps.
- **Cost.** A refused head takes four more GitHub calls, and one more when Git finds a conflict too.
- **Rollback.** Revert the change. Such a head then leaves the queue with `landing_conflicts_with_main`.

## Verification

- `scripts/quality/test/landing-git-merge.test.mjs` runs real Git against a repository that answers 409 as GitHub does. It builds the history of #2858 and shows that the first base alone gives a conflict and that the joined tree equals Git's own merge. It also covers a real conflict, a head without a change of its own, a Git that fails, and a tree that differs. `landing-step.test.mjs` covers a driver that goes on after Git failed once, and heads that land while Git has no answer for another.
- **On GitHub, on 2026-12-29.** The same code joined three heads on a branch at the tip of `main` (`699a2d470f`), which was deleted afterwards. #2857 joined with GitHub's merge in 1 call. #2858 joined with Git's in 5 calls and 4.9 seconds. #2835 stayed a conflict after 2 calls.
- **Not seen yet:** a landing on `main` that holds such a head.
