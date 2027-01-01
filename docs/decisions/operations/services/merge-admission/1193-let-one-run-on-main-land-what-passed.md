# ADR-1193: Let one run on main land what passed

Status: `accepted`
Decision date: 2027-01-01
Amended by: [ADR-1214](1214-land-one-head-without-a-pull-request-of-its-own.md) (decisions 1, 4, 5)
Amends: [ADR-0564](../0564-prepare-the-release-inside-the-feature-pull-request.md) (a landing's check writes its status itself), [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md) (the permissions: the verification job holds `actions: write` too, to start the landing step), [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 2: who takes the steps; decision 4: what verifies a landing), [ADR-1080](1080-run-every-landing-on-mains-own-code-and-let-a-wrongly-split-landing-stand-again.md) (decision 1: what the loaded driver does), [ADR-1083](1083-join-with-git-a-head-that-github-alone-calls-a-conflict.md) (decision 3: when a step that Git gives no answer for ends the command), [ADR-1086](1086-hold-a-landing-only-for-a-change-of-main-that-can-break-it.md) (for a landing: every other commit on `main` builds it anew, also one that holds no pull request), [ADR-1097](1097-let-urgent-and-never-failed-heads-land-before-the-heads-of-a-failed-landing.md) (when failing steps end the command), [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 8: how `main` moves and what starts the step), [ADR-1190](1190-take-a-landing-request-before-the-head-has-passed.md) (the cost of a step)
Related: [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md), [ADR-1192](1192-start-what-follows-a-merge-from-one-place-and-judge-main-by-a-dispatched-check-too.md)

## Context

The queue moves only while an agent's `land` command runs, and that command looks every two to ten minutes. A landing that passed waits for the next look, and the next landing waits for the one after it. ADR-1183 puts one short run on `main` in place of those drivers. Three facts shaped it:

- **The token of a run is enough, and it starts nothing.** GitHub starts no workflow for a merge, a push, or a pull request made with it, except by a dispatch. The runs of a pull request it opens stay at `action_required` until a person approves them. A key that starts everything would have to write to `main` and never end, and nobody has decided to open one.
- **A dispatched run counts for the required check only through a commit status.** GitHub lists its checks on the commit, but not among those of a pull request, and refuses the merge as if they were missing. The job `dispatched-status` has written that status for release candidates since ADR-0564.
- **The end of a run that the token dispatched starts no `workflow_run`** (ADR-0741).

## Decision

1. **`.github/workflows/landing.yml` takes the steps.** It runs only on `main`, with `main`'s workflow text and scripts, one run at a time, and installs nothing. Its token may write contents, pull requests, statuses, and actions, and read checks. A run starts what follows the newest merge and check of `main` (ADR-1192), then takes every step of the queue that is possible, and ends.
2. **Whatever makes a step possible starts it.** These are a request, a `withdraw`, and a `rejoin`; the end of Code quality, by `workflow_run` or, for a check that the token dispatched, by the last step of its verification job; and a timer of 15 minutes for whatever was missed. That last step tries three times, and its failure changes no verdict: otherwise the guard would mark `main` red and revert a sound merge because one call to GitHub failed. A run started by a check waits until that check's run has ended, five minutes at most. A newer start can replace the one that waits, and its `run_id` is lost; so every run also waits, as long, for the check of a landing that already passed. The end of a check of `main` starts it too, so the guard hears of a break that the last merge of a day brought at once, and not at the next merge.
3. **The step dispatches the landing's check.** It is a Code quality run on the landing's branch, whose `base_sha` is the commit of `main` the heads were joined on. Its verification job writes the verdict as the commit status, which costs no further runner. When that fails, GitHub refuses the merge, no head is blamed, and the step runs the check again. It plans as the landing's pull request would (`plannedEvent`) and runs the same jobs. `scripts/quality/lib/ci-landing-check.mjs` holds that rule.
4. **What merges is the tree that was verified.** The landing's text names the commit of `main` it stands on. When `main` is another commit, the step closes the landing (`main_moved`) and builds it anew. It merges through GitHub's pull request endpoint at the exact verified head, so the protection of `main` decides once more, and only after the check's run ended, because a push takes over no pass of a run that goes on (ADR-1187).
5. **A merge that GitHub keeps refusing ends its landing.** Any answer of 400 to 499 to the merge counts, except a spent rate limit. The first refusal is written on the landing's own head. When a refusal still comes ten minutes later, the step closes the landing: several heads go on in smaller groups, and a head alone leaves the queue with `landing_merge_refused` and the HTTP status. Without this one landing would hold every head behind it for ever.
6. **It keeps no state.** Each action is preceded by a fresh read. A step that was cut off after a merge, a new branch, a new pull request, or a dispatch is continued by the next one, and a dispatch ends only when GitHub lists its run, so nothing starts twice.
7. **`land` asks, starts the step, and watches.** It takes no step itself. It looks every two minutes and starts the step again at every fifth look. It ends with `landing_not_merged` when a landing has stood ready for 15 looks, and with `landing_steps_fail` when the last three steps failed. The request stays in the queue both times.
8. **Workflow text that is on no branch is written with the requester's login.** When `main` and a head both changed the same workflow file, GitHub refuses to let the token write the merged text. The step takes that head out of the queue with `landing_workflow_text`, and the others land. The head's `land` command then merges the head into `main` on the branch `landing-text/<number>`, with the login of `gh`, and asks again. The step can now take that text over. Everything else stays the step's: the landing's branch, its check, and the merge. `land` writes the text at most five times, because the same file can change on `main` again. It asks again as the queue's word, so a withdrawal written meanwhile still counts. It deletes the branch when the head has landed or left the queue. `scripts/quality/lib/landing-workflow-text.mjs` holds this.

`scripts/quality/lib/landing-step-run.mjs` is one run, and `scripts/quality/landing-step.mjs` its entry.

## Alternatives

- **Moving `main` to the commit by a ref update,** as ADR-1183 had it. GitHub would refuse it when `main` moved, to the second. But the joined merges would then stand on `main`'s own first-parent line, where the guard and its search read one commit for each merge. The endpoint leaves a gap of about a second between the look at `main` and the merge. A merge that falls into it is caught by its push, which finds no landing of its tree and verifies itself.
- **A key with the `workflows` permission** for the step. It would write every workflow file at any time, and nobody has decided to open one.
- **Asking the author to merge `main` into the head.** It works, but the new head needs its checks and its approval again.
- **Verifying the landing again on the newer `main`** instead of building it anew. That needs a second kind of check that merges `main` first, and it takes as long.
- **Approving the held runs with the token.** It would go round a rule GitHub set for a person.

## Consequences

- A landing merges as soon as a runner takes the step, not at a driver's next look, and the next one opens in the same run.
- **Each merge by another way costs the open landing its check.** Release merges and urgent fixes moved `main` 8, 7, and 5 times a day from 2026-12-29 to 12-31.
- The commit message and event channel workflows do not run for a landing. Its check reads the commit messages itself; the event channel tests run once it is on `main`.
- A landing that the older code opened names no commit of `main`, so the first step closes it once and builds it anew.
- The step spends the Actions token's calls, about 18 a step by the code, and stops at the part kept for releases (ADR-0718). The agents' own login pays only for looking.
- **Who can merge.** Whoever can write a commit status can ask, as before. The token can merge only what the protection of `main` lets through. A workflow file on another branch can still ask for write permission by itself, so for our own branches this is a promise and not a barrier.

## Limits

- **What a trial showed.** On 2027-01-01 the step ran on `haru/trial-main`, protected as `main` is, with a small Code quality. It landed three pull requests with the run's token alone, and split a landing of three when one head failed. The failed head ended alone and was set aside, as ADR-1187 decides, because the small check proves no whole suite of `main`. No step lost a request.
  - **Workflow files.** The token joined a head that changes workflow files, and merged that landing. Only the head had changed them, so the merged text was on its branch already. Decision 8 holds the other case, which the trial missed.
  - **What did not pass.** GitHub refused a failed head and an unfinished one each of three ways: the pull request merge, a forced move of the branch, and a merge into it.
  - **What only GitHub showed.** A passed landing stayed blocked until its verdict was also a commit status (decision 3). For some seconds after a merge GitHub still listed the merged heads as open, and named no pull request for the new commit. The step therefore passes over heads with nothing to join, and starts what follows from the commit it made.
  - **Waits for a runner.** Fourteen steps waited 16 to 336 seconds, half of them 84 or less. Each further job of a check waits as well, up to 5.5 minutes, so the verdict and the next step are steps of the verification job.
- **What GitHub refuses, measured.** On 2027-01-01 the step could not join #3375, whose `code-quality.yml` `main` had changed too. A run's token then made that merge on branches of its own:
  - With the merged text on no branch, HTTP 409: "refusing to allow a GitHub App to create or update workflow". The step showed 403, because it had tried Git's own merge after the 409.
  - After a person's login had made the same merge on another branch, 201. After that branch was deleted, 409 again.
  - Of the 801 pull requests merged since 2026-12-24, 24 changed a workflow file and 5 needed text from both sides.
  - GitHub does not document this rule. If it changes, the head leaves the queue with its reason, and `land` ends with it.
- A `land` that is killed leaves its `landing-text/` branch. The next `land` for that pull request deletes it when it ends.
- **A withdrawal just before the merge.** One written after the step read the queue, seconds before the merge, does not stop it. Only a withdrawal that a later request covers is read again there.
- The trial did not show the whole Code quality run as a landing's check, nor what follows a check of the real `main`.
- When GitHub gives no answer for one waiting head, the whole step fails, and the next one tries again.
- The repository's default token still writes. It becomes read-only after the first day of this flow.

## Verification

- `scripts/quality/test/landing-step-run.test.mjs`: the order of a run, a run cut off after its merge, the wait for a check's end, a refused merge, and the triggers, permissions, and group of the workflow.
- `landing-own-steps.test.mjs` beside it cuts a run off before and after each call to GitHub, overlaps two runs, and lets a request arrive at every moment: none is lost, and no head lands twice.
- `landing-step.test.mjs`: a moved `main`, a check that was never started, a pass whose run goes on, and one head whose merge GitHub refuses while five others land.
- `ci-landing-check.test.mjs` and `ci-plan.test.mjs`: the dispatched check starts once and plans what the pull request's run would.
- `landing-request.test.mjs` and `landing-loop.test.mjs`: `land` starts the step, watches, and hears each end. It writes workflow text, writes it again for a newer `main`, stops after five times, and never asks again for a withdrawn head, whenever the withdrawal comes. It deletes the branch a killed `land` left, and goes on waiting when another `land` of the same head asked first.

## Rollback

Revert the change with GitHub's own merge button or `gh pr merge`, once its checks passed. From then on the `land` commands drive the queue again. A checkout with this version still unpacks what the older driver reads. Requests stay, except those with `awaits-pass` if ADR-1190 is reverted as well.
