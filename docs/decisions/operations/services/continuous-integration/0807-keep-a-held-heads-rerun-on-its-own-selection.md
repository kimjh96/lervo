# ADR-0807: Keep a held head's rerun on its own selection

Status: `accepted`
Decision date: 2026-12-09
Amended by: [ADR-1035](../merge-admission/1035-rerun-what-mains-change-reaches-after-a-recorded-pass.md), [ADR-1211](../merge-admission/1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (until ADR-1231), [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
Related: [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0774](0774-run-the-code-quality-tests-in-six-shards.md), [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), [ADR-0802](0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), `pli_e92ae40e2650820f3412de76`, `pli_c8b1f09d03ca3115a90357f0`, `pli_3a7f8eab5434e416b459fec5`

## Context

ADR-0786 reruns the Code quality run of each open head that a push to `main` can turn red. The rerun tests the head's whole ADR-0725 selection on the new `main`. ADR-0802 left one step open: a rerun could test only the units the new `main` changed, and that needed its own decision.

That narrowing works like this. When an earlier attempt passed, the units that `main`'s diff since that attempt does not select have the same inputs, so their pass still holds. The units the pull request does not select give the same result as `main` alone, and `main`'s own full run judges them. So a rerun only needs the units that both selections contain.

Before building it, we replayed the selection on recent history. Each replay ran `selectCiTests` on a merge's own diff, using the workspace graph at `90cfb8d01` and the test times in `scripts/quality/ci-test-durations.json`.

- **Three units hold most of the test time.** `packages/repository-knowledge-runtime` takes 50.3% of recorded test time, `apps/cli` 26.3%, and `apps/node-runtime` 12.8%. Together they take 89.4%.
- **Almost every change selects them.** `apps/cli` depends on nearly every package, and its build scripts and those of `apps/node-runtime` import `scripts/quality/lib/generated-text.mjs`. Test files in `apps/cli` and `packages/repository-knowledge-runtime` also import `scripts/quality/lib/format-ownership.mjs`. Of the 40 first-parent merges up to `90cfb8d01`, 5 selected the full suite and 31 selected `packages/repository-knowledge-runtime`.
- **Pushes that hold every head select the most.** From 2026-12-08T00:00Z to `90cfb8d01`, `main` received 139 merges. Thirty of them changed a shared input, so they held every open head. Of those 30, 14 selected the full suite on their own diff: 13 changed a path outside every unit, such as a workflow, and 1 changed the test toolchain. The other 16 selected more than half of the recorded test time. None selected less.
- **Narrowing saves little even in the best case.** We paired each of the 40 merges with the next one, treating the first as the pull request and the next as `main`'s change. The pull request selections came to 34.2 full suites of test time, and the narrowed selections to 30.2, which is 11.7% less. A rerun usually comes after more than one merge, so its `main` diff is larger and the saving is smaller.
- **Runner count would not change.** The Tests job always runs six shards, whatever the selection holds (ADR-0774). A narrowed rerun still starts the same jobs.
- **Reruns are a small part of the load.** Of the 577 Code quality runs created from 2026-12-08T00:00Z to 2026-12-09T03:00Z, 68 were `pull_request` runs on a second or later attempt. That count includes hold reruns and manual reruns.

Narrowing would also add new parts. No attempt records the base it tested, so the plan would have to read the earlier attempt from GitHub. Its base would have to be estimated from that attempt's start time and `main`'s commit dates. A failed read would fall back to the full selection. Each of these steps adds a way for a stale pass to get through.

## Decision

1. **A held head's rerun keeps the head's own selection.** The plan of a rerun attempt selects tests the same way as the first attempt, from the head's merge with the new `main` (ADR-0725, decision 1). It does not intersect that selection with `main`'s diff since an earlier attempt. ADR-0802's open step is closed by this decision.
2. **The cost of a rerun is accepted as the cost of the dependency graph.** A push that holds every head almost always changes something that most of the test time depends on. A smaller rerun would need a finer graph first, not a narrower rerun.
3. **Two changes would reopen this decision, each with a fresh replay.** One is selection that follows imports file by file inside a `scripts/` unit, so that a change to a CI-only file in `scripts/quality/` no longer selects `apps/cli`. The other is a Tests matrix sized to the selected test time. Either one changes the numbers above, and neither is decided here.
4. **The release start target is judged by observation.** `pli_e92ae40e2650820f3412de76` asks that release pull request runs start within 5 minutes across 3 pushes to `main` with 10 or more open pull requests. The observation `pli_985632c7` measures that target as it is. If the target is missed, the cause is taken from that data.

## Consequences

- **Nothing changes in CI.** No code, workflow, or test changes. Each rerun runs the head's full selection on the new `main`, as it does today.
- **No new GitHub read and no estimated base.** A rerun's plan reads no other attempt, so a failed read cannot change what a rerun tests.
- **The numbers become stale as the graph changes.** The replay used `90cfb8d01`'s workspace graph and the recorded test times. A large change to either one is a reason to run the replay again before reopening this decision.

## Verification

- The replay ran `scripts/quality/lib/ci-test-selection.mjs` and `scripts/quality/lib/ci-main-moved.mjs` at `90cfb8d01` without changes. It read each merge's first-parent diff with `git diff --no-renames --name-only`.
- The run counts came from `GET /repos/kimjh96/lervo/actions/workflows/code-quality.yml/runs` with `created>=2026-12-08T00:00:00Z`.
