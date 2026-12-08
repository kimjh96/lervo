# ADR-0750: Refresh a kept release candidate once from the release wait

Status: `superseded`
Decision date: 2026-12-07
Superseded by: [ADR-0767](0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (a passed CLI candidate is tagged before it merges, so the wait no longer refreshes it)
Amends: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 3: who refreshes a kept candidate), [ADR-0746](0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md) (the strict release candidate wait gains a way forward and exit 3)
Related: [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), [fleet release deployment](../../../../distribution/fleet-release-deployment.md), `pli_8460d222`

## Context

ADR-0712 keeps an open `lervo/release-cli` candidate while `main` moves (decision 3). A main check run keeps it. Only a `workflow_dispatch` of `release-preparation.yml`, a source that `main` no longer contains, or a conflict refreshes it. Admission takes a dispatch only when `main`'s exact head has a passed push Code quality run. Otherwise the run ends with `release_exact_ci_not_found` and changes nothing.

`wait-release.sh release-pr` requires the candidate to contain current `main` (ADR-0746), because merging an older candidate merges a tree that no one verified (2026-11-28: #674 passed without #676). A candidate that lacked `main` made the wait report `lacks current main; waiting for refresh`. Nothing was going to refresh it, so the wait ran until its time limit. Each release train therefore depended on a step that the operator had to remember: wait for `main`'s head check, dispatch preparation, and then wait again. The skill did not name that step.

## Decision

When the candidate lacks current `main`, `wait-release.sh release-pr` refreshes it once and then waits on the head that preparation makes.

- **When it dispatches.** The wait reads `main`'s head from origin (`git ls-remote origin refs/heads/main`) and the newest push Code quality run for that exact commit. It dispatches only once that run is `completed/success`, which is the condition admission checks. Until then it keeps waiting and names the head and its run. A failed head is for the main guard to fix (ADR-0725, decision 2), and the guard's fix is a newer head that the next round reads. A superseded run of an older head (ADR-0741) is never read, because the wait always reads the current head.
- **How it dispatches.** Before dispatching, the wait reads the id of the newest dispatched preparation run. It then runs `gh workflow run release-preparation.yml --ref main` and follows the first dispatched run whose id is above that one. Run ids only grow, so this needs no clock. The wait dispatches at most once per invocation. A run that someone else dispatched after that point counts as well, since it refreshes the same branch.
- **What follows.**
  - The run is unfinished: the wait keeps waiting.
  - The run fails: exit 1.
  - The run is cancelled: exit 3. The `cli-release-preparation` concurrency group keeps one pending run, so GitHub cancels the dispatched run when another preparation, such as the `workflow_run` one for a newer `main` head, queues behind it. `main` outran the refresh, and running the wait again refreshes the candidate once more.
  - The run succeeds and the candidate head moves: the new head is judged as before, on its freshness and then on its dispatched runs.
  - The run succeeds but the head stays unchanged: exit 3 (`stale`), telling the operator to read that run's admission step. The wait reads the head once more before it decides, because the run may have pushed after the round's first read.
  - The new head still lacks `main`: exit 3. In this case `main` moved during preparation. Running the wait again refreshes the candidate once more.
- **Failure meaning.** If `main`'s head, its run, the preparation runs, or the dispatch cannot be read, the round decides nothing. Such a round neither dispatches nor counts as a dispatch, and the wait ends with exit 2 at its time limit.
- **No new event or state.** The wait writes no record. Its output line and exit status are the whole contract, as for the other stages.

## Consequences

- A release train no longer needs an operator to notice a kept candidate and dispatch preparation by hand. One wait refreshes the candidate and judges the result.
- A busy `main` can still outrun one refresh. The wait then ends with exit 3 instead of a silent timeout, and the next train step is to run it again. The train's merge hold (skill step 2) keeps `main` still, so one refresh is normally enough.
- A dispatch runs preparation again. It uses the reusable native build on Linux when one exists (ADR-0590), and it uses `macos-15` otherwise. Each invocation dispatches at most once.
- ADR-0712 decision 3 itself is unchanged: a main check run still keeps the candidate. What changes is who sends the dispatch that refreshes it.

## Limits

- The dispatched run cannot be bound to the commit the wait read. `workflow_dispatch` takes a branch, so preparation uses `main`'s head at the moment it starts. If `main` moved after the read and the new head has no passed run, admission refuses that head. The wait reports this case as a run that finished without refreshing the candidate.
- The wait reads the 20 newest dispatched preparation runs. More than 20 dispatches between two rounds would hide the run it follows, and the wait would keep waiting until its time limit.

## Verification

`scripts/release/test/deploy-release-wait.test.mjs` checks the following:

- With no main head run, a pending one, or a failed one, the wait does not dispatch.
- After a passed run, it dispatches exactly once and passes on the refreshed candidate.
- It keeps waiting on an unstarted or running dispatch without dispatching again.
- A dispatched run that succeeds without refreshing the candidate ends with exit 3.
- A failed run ends with exit 1.
- A cancelled run ends with exit 3 and asks for the wait again.
- A refreshed head that still lacks `main` ends with exit 3.
- A run that pushed between the round's head read and its run read is judged on the new head.
- Among dispatched runs newest first, 7 failed, 6 running, 5 passed, and 4 failed, with 5 the newest before the dispatch, the wait follows run 6 and keeps waiting. The fake `gh` evaluates the script's own `jq` filter on that list.

Removing the passed-check condition, the one-dispatch limit, the second head read, or the cancelled case, or making the run filter pick any run, the newest run, or the run before the dispatch, each makes at least one test fail.

## Rollout

1. The script, its tests, the skill, and the fleet deployment document change in one pull request (Sena). Bora reviews it. The `release-pr` stage moves into `wait-release-candidate.sh`, which `wait-release.sh` sources. The script path that the skill and documents name stays the same.
2. No CLI release is needed, because the release skill runs from the repository.
