# ADR-1214: Land one head without a pull request of its own

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 2: where an open landing is read; decision 4: what merges; decision 6: what sets a head aside), [ADR-1080](1080-run-every-landing-on-mains-own-code-and-let-a-wrongly-split-landing-stand-again.md) (decision 4: which heads `rejoin` frees), [ADR-1193](1193-let-one-run-on-main-land-what-passed.md) (decision 1: the token's permissions; decision 4: how a landing of one head merges; decision 5: what follows a refused merge of one head)
Amended by: [ADR-1215](1215-stop-every-proof-after-a-missed-one-until-its-repair-is-on-main.md) (decision 2: the merge also asks whether proofs are stopped, until ADR-1231), [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
Related: [ADR-0786](../continuous-integration/0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), [ADR-1159](1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md), [ADR-1162](1162-verify-the-distribution-before-a-release-candidate-exists.md), [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (step 4), [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md), `pli_667071173722b184d1c48077`

## Context

A landing opens a pull request even when it joins one head. That second pull request holds the same change as the first, and the owner asked twice why it exists.

Landings into `main` from 2026-12-29 to 2027-01-01 10:20Z, read from GitHub:

| What                                       | Count |
| ------------------------------------------ | ----: |
| Landing pull requests                      |   139 |
| Of one head                                |    39 |
| — the head was alone in the queue          |    17 |
| — it was split from a landing that failed  |    17 |
| — others waited, but did not join          |     5 |
| `main` had moved since the head's own pass |    35 |
| `main` had not moved                       |     4 |
| — of those, documentation only             |     2 |

The five that others waited beside were not read one by one. Three facts follow:

- **No landing of one head needed its second pull request.** GitHub's merge of the head's own pull request gives the same tree, as long as `main` stands where the check joined them.
- **35 of the 39 needed their check.** `main` had moved, so nobody had verified the result.
- **Of the other four, two needed none.** A pull request's own run leaves the tests of dependents and the distribution checks to the landing (ADR-1159, ADR-1162). A change to documentation has neither.

## Decision

1. **A landing of one head is a branch, not a pull request.** The step joins the head on `main` on a branch `landing/lone/<number>-<digest>` and dispatches the same check there. The branch's commit holds all state: its first parent is the commit of `main`, its second the head, and its commit status the verdict. No other state is kept. A step that is cut off before the join leaves the branch at a commit of `main`; the next step deletes it and leaves the check of `main` alone. When only one head of a larger batch joins, it lands this way too.
2. **After a pass, the head's own pull request merges.** The step merges it at the exact head, and only while `main` is the commit the check joined. Otherwise it drops the branch and builds the landing anew, as before. The merge gives `main` the verified tree, so the push takes the landing's pass (ADR-1187).
3. **The pass ends the head's holds.** A hold asks for a pass on the newest `main`, which this is. The step reads the open holds first and `main` after them, so the hold of a newer `main` stays. This needs `checks: write` for the landing workflow.
4. **A head whose own run verified everything lands without a check.** That holds when its newest run passed on the commit that `main` still is, and its change is documentation only. The plan's own rule decides that (`classifyCiChanges`), a rename counts with both names, and a list GitHub may have cut counts as code.
5. **When GitHub does not merge the head's own pull request, the landing opens one after all.** That is so when GitHub refuses the merge, calls it a conflict that Git did not find (ADR-1083), or does not admit it within three minutes after the check and the head's holds ended. The new pull request stands on the branch that already passed, so no check runs again.
6. **A head set aside names the run that failed, not a landing.** The request says `awaits-main-run=<run id>` instead of `awaits-main=<number>`.
7. **`rejoin` frees the heads of a halved landing only.** A landing of one head has no number to name. Its requester withdraws the head and asks again.

Code: `landing-lone.mjs` moves such a landing, `landing-lone-branches.mjs` reads them, `landing-own-pass.mjs` holds decision 4, and `landing-holds.mjs` decision 3, all in `scripts/quality/lib`.

## Alternatives

- **Merging a code change on its own pass while `main` has not moved.** It would skip the dependents' tests and the distribution checks, which its own run left out. Two of the 39 landings would have gained from it. Step 4 of ADR-1183 reuses the proofs of tests that ran, and covers this without a gap.
- **Moving `main` to the landing's commit by a ref update.** ADR-1193 refused it for the first-parent line of `main`.
- **Running the head's own pull request check again.** GitHub joins it with whatever `main` is when the run starts, and a rerun keeps the old plan. The dispatched check names its commit of `main`.
- **Keeping the pull request and hiding it.** GitHub has no such state, and each one still costs its runs, messages, and a number.

## Consequences

- **The checks stay the same.** A landing of one head that changes code runs what it ran before. Only decision 4 leaves a check out.
- **A failed landing of one head leaves no pull request to read.** The head's status links the failed run.
- **The old form `awaits-main=<number>` is no longer read.** A head set aside that way has to be asked for again. Each such head is looked for when this merges.
- **A landing that failed for a reason outside its heads is still split.** That is not part of this decision. Of the 18 landings with a failed job in this time, nine held only heads that later landed unchanged. Five of those failed on a security advisory published that day.
- **While step 4 of ADR-1183 was built (until ADR-1231), it found the pass of such a landing by the merge.** The commit that was checked never reaches `main`, so a later run did not find it below its own place there. It asked for the commit of `main` with the same two parents and the same tree. Nothing looks for such a pass now.
- **No merged landing leaves its branch.** The step deletes the branch of a landing of several heads after the merge as well. One that is cut off between the two leaves it, and it can be deleted by hand.
- **Rollback.** Revert the change. Branches under `landing/lone/` are then unknown to the queue: delete them, and ask again for a head whose status says `awaits-main-run`.

## Verification

- `scripts/quality/test/landing-lone.test.mjs`: the merge, a moved `main`, a withdrawal, open holds, each way into decision 5, and the documentation-only merge with its refusals.
- Until ADR-1231, a test of step 4: the pass of a merged landing of one head was found, and not that of one that did not merge, whose merge had another tree, or that was gone.
- The other `landing-*.test.mjs` run the queue with both kinds of landing. `landing-own-steps.test.mjs` cuts runs off around each call to GitHub.
- Read from GitHub on 2027-01-01: the query for the branches answers, and decision 4 says yes for #3244 and #3250 and no for #3200, #3316, and #3341.
- **Not seen yet:** a landing of one head on GitHub that merges this way. The first one is read after this merges.
