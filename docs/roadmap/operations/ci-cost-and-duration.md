# GitHub Actions cost and duration redesign

Status: `active`
As of: 2026-11-15
Implementation authority: the owner confirmed this design on 2026-10-08.
Task base: `7a5cce30966063861b2927be85d20be31f7e4627`.

[ADR-1183](../../decisions/operations/services/merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) designs the next flow from nothing. Its order of work is [Test and merge flow](test-and-merge-flow.md); until a step there replaces a part, this page holds.

## Outcome and scope

Give each revision one verification pipeline, share its build among consumers, and separate release generation from verification and consequential Git effects. Reduce repeated work while preserving full tests for code changes, exact release evidence, supported-platform consumer checks, and local verification without GitHub.

The owner reviewed and approved the proposed scope before implementation. [ADR-0496](../../decisions/operations/services/0496-share-exact-ci-builds-and-separate-release-generation-from-verification.md) records the accepted contracts. [Implementation evidence](../../evidence/quality/ci-cost-and-duration-implementation.md) separates local source verification from hosted acceptance.

## Observed baseline

GitHub API observations cover 662 workflow runs created from October 5 through the observed October 8, 03:10 UTC revision. These counts include skipped and unstarted runs; they are not billable-job counts.

| Observation                 | Evidence                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current ordinary CI         | Five successful six-job samples: median 21.4 minutes wall time and 81.4 runner-minutes.                                                                                                                 |
| Repeated builds             | Artifact verification and four test shards each build the same revision. Aggregate build time was 21.3–25.2 minutes per sampled run.                                                                    |
| Release preparation         | 49 completed runs with successful dependency installation used 3,225.9 runner-minutes. Failures used 872.1 minutes; cancellations used 105.8 minutes.                                                   |
| Full successful preparation | 28 runs had median duration 84.08 minutes.                                                                                                                                                              |
| Full test suite             | [Run 37706186392](https://github.com/kimjh96/lervo/actions/runs/37706186392): 1,027 files and 5,103 tests passed; test duration 3,102.02 seconds.                                                       |
| Real-time test waits        | The native-completion test file took 528.082 seconds in that run. Two lease-expiry scenarios took 187.895 and 187.555 seconds. The fixture requests a 180-second lease and waits for wall-clock expiry. |
| Dependency installation     | Approximately 12 seconds median; no active Actions caches.                                                                                                                                              |
| Platform matrix             | 148 runs, including 133 skipped runs. Ordinary pull requests already skip the packed three-platform jobs.                                                                                               |

Account-level invoices were unavailable to the current token. Payment/spending-limit rejection annotations establish some launch failures, not charges or an optimization opportunity. Earlier one-job quality runs are excluded from the current six-job baseline.

## Approved execution flow

```text
PR, main push, explicit dispatch, or scheduled audit
  -> resolve exact revision, comparison base and reuse without installing dependencies
  -> always run quality, docs, commit and release-contract checks
  -> classify verification scope conservatively
  -> for code or uncertain changes: build once
       -> manifest and SBOM: exact check for an unreleased version or an edit,
          otherwise generated from the build and reported (ADR-0572)
       -> six test shards consuming that exact build (ADR-0774)
  -> one aggregate success/failure result

successful current main
  -> cheap release eligibility and existing-candidate check
  -> generate version, notes, manifest and SBOM through their owners
  -> publish/update the reviewed candidate PR with verification pending
  -> explicitly dispatch full verification for that exact candidate

successful current main after candidate merge
  -> recheck current main, release metadata and tag plan
  -> create/replay the exact annotated tag
  -> existing three-platform packed-consumer matrix and release handoff
```

### One shared build

Keep one Linux build producer. Test shards download an artifact from their own workflow run and restore it only after checking the source revision, Node version, OS/architecture, and archive digest. Preserve required workspace output directories and executable modes. Missing, mismatched, expired, or corrupt artifacts fail the consumer; they never count as verification success.

Retain artifacts for three days. Do not upload `.git` configuration, dependency stores, credentials, user state, or runtime databases. Do not transfer Linux outputs into macOS or Windows checks. Dependency installation remains frozen in every consumer. A build cache may later improve the producer, but cannot serve as evidence that tests passed.

### Conservative scope admission

Initially admit only a narrowly defined documentation-only diff to the light path. It must contain no packaged README, runtime asset, manifest, lockfile, workflow, test fixture, script, generated release metadata, or executable configuration change. Validate complete changed-path discovery, including deletions and renames. Missing ancestry, excessive input, or an unknown path selects the full path.

The light path retains formatting, document lifecycle, branding, natural-language evaluation, commit conventions, and base-bound release completion. Keep an aggregate check running so skipped expensive jobs do not leave required checks permanently pending. Run the full suite on an explicit dispatch and a daily audit to detect classification mistakes.

Package-level affected-test selection is outside the first delivery. Dynamic subprocess and built-module dependencies must be modeled and verified before adopting it; `vitest related` alone does not prove sufficient coverage here.

### Release generation and verification

Replace expensive preparation on every main push with admission after successful verification of the current main revision. Validate the event repository, workflow identity, branch, conclusion, and exact current remote main SHA before any write. A stale or failed source performs no release mutation.

Keep the generator's current plan/apply, frozen lockfile, rollback, generated-file ownership, and changed-path checks. Remove the additional whole-repository `pnpm check` from generation. Perform generated-artifact and release-completion checks before publishing the candidate. Full tests and the remaining distribution checks belong to the candidate verification pipeline.

The candidate PR reports generation evidence and explicitly leaves full verification pending. It preserves every PR-template section and checks only items supported by observed evidence. The existing before-publication full-check contract must be amended in the same implementation; preparation success must never be presented as complete release verification.

Explicit dispatch binds the expected candidate SHA. The verifier rejects a moved branch. Automated PR events may await GitHub approval, so they cannot be the sole verification trigger. Admission and concurrency must avoid simultaneously validating the same automated candidate through PR and dispatch routes.

Do not infer candidate success from the source main's success: changing the version changes packaged bytes. Do not infer merged-main success from candidate success. Reuse is permitted only for a successful run at the exact requested SHA under the same verification contract; other revisions receive their required verification. [ADR-0522](../../decisions/operations/services/0522-reuse-ci-verification-for-identical-content.md) amends this: reuse binds to identical content instead of identical SHAs. A candidate still verifies its packaged bytes and reuses only source tests; merged main reuses only the exact tree. [ADR-0564](../../decisions/operations/services/0564-prepare-the-release-inside-the-feature-pull-request.md) moves preparation into the feature pull request, keeps the candidate as the fallback, and stops reuse in the daily audit. [ADR-0569](../../decisions/release/packaging/0569-verify-the-release-matrix-before-merge-and-publish-its-exact-subjects.md) runs the CLI release matrix on the prepared commit before merge, and the tag run publishes that run's exact subjects for the identical tree instead of rebuilding.

Read-only verification may cancel superseded runs. Candidate ref updates and tag operations remain serialized and non-cancellable. Separate validation from effects so cancellation cannot interrupt a partially applied Git transaction. Avoid regenerating an existing candidate for the same source and intent plan.

### Tests and shard duration

Replace the two three-minute expiry waits with a test-only time mechanism that advances both the supervisor and its CLI subprocesses consistently. Preserve lease generation, renewal-window, expiry, late-result, and recovery assertions. If consistent time cannot be established, isolate a bounded real-clock integration case rather than weakening authority checks or extending timeouts.

Use recorded per-file durations to rebalance the four shards after the wait removal. Keep two workers per standard Linux runner initially. Increasing worker count, disabling isolation, or changing pools requires paired measurements and independent compatibility proof.

### Shard rebalance and build start (2026-11-14)

[Run 43579262574](https://github.com/kimjh96/lervo/actions/runs/43579262574), the dispatched verification of prepared pull request #227, took about 23 minutes. Lint took 2.5 minutes, native artifacts 0.3, the build 4.9, the four test shards 6.7, 9.6, 12.6 and 14.8, and the aggregate 0.3. Two causes made it slow:

- The duration profile still held run 37706186392's October weights. Repository-knowledge runtime tests have grown since then, so shard test time ranged from 276 to 984 seconds.
- The build waited for lint, although it uses nothing lint produces.

The changes:

- `scripts/quality/refresh-test-durations.mjs` rewrites the profile from a full run's `gh run view --log` output. It keeps the 128 slowest files. Every other file, including a new one, takes the planner's 1.5-second default weight. The profile from run 43579262574 keeps files of 2.4 seconds and longer.
- The CI sequencer also starts each shard's slowest known files first, so both workers finish close together.
- A `Plan verification` job resolves revision, scope, distribution and reuse without installing dependencies. Lint and the native artifact job both start from it. Test shards and distribution checks still wait for lint, which finishes before the build, so a lint failure spends no shard time. The aggregate requires the plan and lint.

Applied to that run's own per-file times, the new placement gives each shard 640 to 659 seconds of test time. This is a placement estimate, not a measurement. Adding the run's average collection time, each shard job should take about 10 to 11.5 minutes instead of up to 14.8. The critical path becomes plan, native artifacts, build, slowest shard and aggregate: about 16.5 minutes instead of 23. The extra job costs about one billed runner-minute per run.

The profile stays in the test digest. A refresh therefore changes the digest once, so the refreshing run executes every shard with the new placement and verifies the refresh itself. Release preparation never touches the profile, so prepared pull requests and merged main still reuse tests. Refresh the profile in its own change when shard times drift apart. The next full hosted run's shard times remain to be observed.

### Per-file test input ledgers (2026-11-14)

Shard balance from one run's test time alone does not hold: each shard also spends 390 to 606 seconds collecting files, and per-file test time varies between runs. In the latest run, shards took 7.9 to 14.4 minutes. [ADR-0565](../../decisions/operations/services/0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) proposes per-file result reuse keyed by what each file was observed to read, plus a toolchain digest. It is delivered in stages:

1. Stage 1, delivered: a preloaded recorder and one ledger per shard. Each ledger lists every file's result, test and collection time, recorded inputs and closed uncacheable reasons. Ledgers upload with `if: always()` for seven days. The `LERVO_CI_TEST_LEDGER` repository variable set to `off` disables recording without a commit. The refresh script can build the timing profile from the median test plus collection time over recent ledgers. Nothing reads the ledgers to select, skip or judge tests.
2. Stage 2, delivered locally: the `Test reuse shadow` job runs after the shards and never fails the run. It reconstructs the shards' tree, publishes the run's input index for seven days, and predicts reuse from trusted runs of the last 24 hours. Trusted runs are pushes and daily audits of `main`, and pull requests whose shards all passed. A result is reusable only under the same G, with a passed result, a complete closure, equal digests for every recorded input and copied tree, equal listings, still-absent probes, and no failure of the file under that G within 24 hours. The job compares every prediction with this run's results and publishes a ranked report for 30 days; a false reuse is listed first and annotated. It must record zero false reuses for at least 14 days.
3. Stage 3: per-file reuse, only through a separate decision after Stage 2.

Test isolation now also sets `LERVO_USER_CAPABILITY_ROOT`. In the first hosted ledgers, 77 of 1,267 files had `host_state` only from probing `~/.lervo/capabilities/packages`. With the fix, complete closures rise from 1,021 to an expected 1,098.

A dry run against hosted ledgers predicted 80.6% reuse for an unchanged rerun and 80.3% for the next real push, with no false reuse. One edit in a leaf package, a CLI command or `packages/core` left 80.4%, 77.4% and 52.0%. Two findings limit the effect:

- Shards of one run landed on two runner image builds of the same release, so a strict G cut the next-push rate to 40.0%.
- The rerun files hold most of the time. In the unchanged rerun, the estimated shard jobs only drop from 477–734 seconds to 312–523 seconds, because unobserved children alone hold 1,820 of the remaining 2,620 seconds of file time.

An adversarial review then demonstrated nine false reuses. The shadow now fails closed on each: typed digests with metadata, both views of copied trees, typed listings, recorded writes and unreadable paths, an incomplete history, and the environment in G. On the same hosted ledgers, an unchanged rerun fell to 77.6% and the next push to 77.3%, with no false reuse. With writes recorded, two branch shards on WSL predicted about 30%: three test files start unrecorded children inside the repository, and every file finishing after them reruns.

The ADR records the rules, the [shadow contract](../../foundation/ci-test-reuse-shadow.md) the job, digests, reasons and report, and the [shadow evidence](../../evidence/quality/ci-test-reuse-shadow.md) the dry run.

- [x] Stage 1 recorder, ledgers, toolchain digest and ledger-based weights pass local tests.
- [x] Hosted ledgers observed for every shard, and the profile refreshed from at least three runs.
- [x] Stage 2 shadow job, input index, predictor and report pass local tests and a dry run against hosted ledgers.
- [ ] Hosted shadow reports observed, including the reuse rate after the capability-root fix.
- [ ] Stage 2 shadow comparison: at least 14 days without a false reuse. Until 2026-12-26 every report read was `ci_test_history_api_budget`, because each shadow read the whole window again. [ADR-0998](../../decisions/operations/services/continuous-integration/0998-read-each-ci-run-into-the-shadow-history-once.md) reads each run once; the count starts with the first complete `main` report after it merges (`pli_055859f4e64ba9c4bf9967d6`). Reuse also needs a G that two runs can share and complete closures, both in the [shadow gaps](../../foundation/ci-test-reuse-shadow-gaps.md).
- [ ] Decide whether G may ignore the runner image build number, from evidence that both builds install the same tools.
- [ ] Observe the children that drop `NODE_OPTIONS`, the dominant remaining rerun time. Deferred until Stage 3 is close: counted on 2026-12-29, it would raise what a pull request can reuse from a mean of 13% to 21% of its test time and leave the median at 10% ([evidence](../../evidence/quality/ci-test-reuse-shadow.md)).
- [x] Make the unrecorded children of the reporter and runtime-inspection tests start outside the repository. A corrected WSL run showed 15 to 18 more such files per shard, so shard reuse stays at 0%.
- [ ] Remove the unseen writers listed in the [shadow gaps](../../foundation/ci-test-reuse-shadow-gaps.md), starting with the supervision provider fixtures, and confirm the drop in `shard_written_input` with a shard ledger.
- [ ] Compare the environment value digests and kernel releases of hosted shards, then decide which differences may leave G.

### Test module loading (2026-11-15)

In [run 43652187030](https://github.com/kimjh96/lervo/actions/runs/43652187030), collection took 455 to 613 seconds per shard: 2,037 of 5,158 seconds of worker time. Every one of the 1,271 test files loads its module graph again in its own process. A WSL run of shard 1 with per-module execution timing found three causes:

| Cause                                               | Evidence on shard 1 (312 of 318 files measured)                                                                                                                                                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The 6 MB generated validators, inlined by vite-node | Loaded by 227 files. Their own execution took 171 of 381 seconds of collection, about 750 ms per file. The importing `validate.ts` added 20 seconds, mostly fetching it. Node loads the same file in about 200 ms.                                                |
| Cross-package barrels                               | Static graphs load 741,924 modules across all files. Importing each name from its declaring module cuts that by 44%. Barrels that tests mock or use as module objects must stay, which limits the cut to 36%. The rest of collection costs about 1 ms per module. |
| Repeated native compilation                         | Parser dependencies and the validators compile again in every process.                                                                                                                                                                                            |

The [CI reference](../../foundation/code-quality-and-commit-ci.md#source-test-module-loading) describes the two fixes that ship and why each preserves behavior: native loading of the generated validators and one Node compile cache for all processes of a CI run. On a developer's host the runs of a checkout now share that cache. A third fix, a Vitest plugin that imports barrel names from their declaring modules, is held back: an independent review found that its rewrites hide barrel files from the ADR-0565 ledger closure and that some import and mock forms bypass its pins.

Each shard below ran on WSL with two workers and the CI timeout, first under the original `vitest.config.ts` and then under the configuration with all three fixes, back to back on the same files. Times are Vitest's Duration and collect totals, in seconds:

| Shard | Duration before | Duration after | Collect before | Collect after |
| ----- | --------------- | -------------- | -------------- | ------------- |
| 1     | 523.5           | 465.8          | 323.5          | 194.6         |
| 2     | 497.3           | 372.4          | 364.8          | 174.6         |
| 3     | 454.7           | 354.8          | 359.9          | 174.7         |
| 4     | 561.0           | 461.1          | 354.8          | 179.6         |
| Total | 2,036.5         | 1,654.1        | 1,402.9        | 723.4         |

With all three fixes, collection fell by 48% and shard duration by 19%. Both configurations ran the same 1,272 files and 7,163 tests: the 1,271 earlier files plus the plugin's unit tests. The release tests that fail on this WSL host failed under both. Four `apps/cli/test/upgrade-*` tests failed only in the new configuration's shard runs, and other upgrade tests failed only in original-configuration runs. Their upgrade plans observe host runtime directories and processes, so a file running at the same time can change the plan between two calls. Run alone, alternating configurations, the failed upgrade files passed under the new configuration every time; the original configuration failed once.

In a separate back-to-back pair on shard 1, the plugin alone cut module executions from 194,352 to 136,545 and collection from 221 to 184 seconds. Without it, the two shipped fixes account for the rest: native loading removed about 191 of 381 seconds of shard-1 collection, and the compile cache cut collection on 297 shared files from 251 to 226-229 seconds on top of native loading. The next hosted run measures the shipped pair.

- [x] Measure collection by module and fix its two largest causes without changing test selection, assertions, pool, or isolation.
- [ ] Ship the direct barrel import plugin only after its rewrites record the barrels they read in the ledger closure and its pins cover `import d, * as ns`, assigned dynamic imports, and mocks in setup files.
- [x] Observe collection time in the next hosted run and refresh the duration profile.
- [ ] Decide whether the generated validators should build each schema's validator lazily. Evaluating all 219 still takes about 135 ms of the remaining 200 ms per file. The CLI pays the same cost on each start that validates.

### Median ledger profile (2026-11-16)

The version 1 profile from [run 43782506613](https://github.com/kimjh96/lervo/actions/runs/43782506613) held one run's test time for 128 files and gave every other file 1.5 seconds. The next two full runs placed by it were uneven. In run 43805251574, shard test plus collection time was 770, 1,101, 1,061 and 673 seconds, and the shard jobs took 6.8 to 10.6 minutes. Collection, 249 to 413 seconds per shard, was not weighted, and per-file times move between hosted runs.

`refresh-test-durations.mjs --from-ci` now builds the version 2 profile that ADR-0565 specifies. It selects the newest five full runs: successful runs of commits that main contains, whose four shards all ran `Run tests` and still have their ledgers. Reuse-only runs and unmerged pull requests are skipped; with fewer qualifying runs, it warns and records the window it used. Each file weighs its median test plus collection time over those runs. Files that the newest complete run no longer has are dropped; the seven readiness files deleted in pull request #251 were otherwise still listed from older runs.

An offline replay checked the change on 12 full runs from 43680880865 to 43805251574. It places each run's files with a profile it was not built from, then sums that run's own ledger times per shard. The replay reproduces the hosted shard sums of runs 43801546591 and 43805251574 exactly. Each figure below is how far the slowest shard exceeds a perfect four-way split, in seconds of test plus collection time:

| Profile                                    | Placements | Mean | Median | 90th percentile | Worst |
| ------------------------------------------ | ---------- | ---- | ------ | --------------- | ----- |
| Committed version 1 (run 43782506613)      | 11         | 83.8 | 70.7   | 98.9            | 200.2 |
| Version 1 built from any single run        | 132        | 89.3 | 80.4   | 157.7           | 235.2 |
| Version 2, median of five consecutive runs | 56         | 60.9 | 59.2   | 96.2            | 151.9 |

A three-run or seven-run window, more than 128 entries, and normalizing each run's total did not do clearly better. The committed profile comes from runs 43743056907 to 43805251574. On run 43805251574, which it includes, it gives 930, 871, 873 and 930 seconds. On the seven older runs it excludes, its slowest shard exceeds a perfect split by 57 seconds on average, against 71 for the committed version 1. The next hosted full run measures the change.

### Six-shard refresh (2026-12-08)

The first main run with six shards, [48006642369](https://github.com/kimjh96/lervo/actions/runs/48006642369), took 12.5 minutes for its test span against a target of 9. Shard 5's `Run tests` took 721 seconds, and the other shards took 304 to 480 seconds. The profile was still the 2026-11-16 one, and files written after it weighed its 674 ms default. `apps/cli/test/memory-six-month-simulation.test.ts` alone took 294 seconds, and four more unprofiled files of 23 to 99 seconds fell in the same shard. Shard 5 summed 1,360 seconds of test plus collection time, against 552 to 895 for the others.

`refresh-test-durations.mjs --from-ci` rebuilt the profile from runs 48003596218 to 48006642369: 128 files of at least 6.5 seconds, and a 792 ms default. Replaying run 48006642369's own ledger times, with two workers taking at least half a shard's sum and at least its longest file, the old profile gives a slowest shard of 680 seconds, close to the 721 measured. The new profile gives 432 seconds, against a perfect six-way split of 400. That run is in the new profile's window, so the replay favors it. The next main runs measure the change.

## Responsibility and evidence contracts

| Owner              | Responsibility                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/quality`  | Pure scope classification, exact build transfer validation, aggregate CI verification, bounded timing summaries, test input ledgers and the reuse shadow. |
| `scripts/release`  | Release eligibility, generation, candidate verification handoff, Git effect admission, and PR evidence.                                                   |
| Node-runtime tests | Test-only clock and native-completion assertions; no production lease-policy change.                                                                      |
| GitHub workflows   | Event translation, job dependencies, pinned actions, least permissions, concurrency, and short owner-command entrypoints.                                 |

The implementation defines versioned build-transfer and verification receipts. Required fields include schema version, verification contract version, source SHA, workflow/run identity, platform, Node version, build digest, required job dispositions, and coverage mode. Expose only identifiers, digests, counts, durations, and closed failure codes. Exclude credentials, user payload, and local host paths. Store bounded current artifacts in GitHub; do not add a tracked file per CI run or a Lervo runtime event.

For verification, `passed` means all required jobs succeeded; `failed` blocks release effects; `cancelled`, `superseded` (a `main` push run that a newer push overtook while it waited, ADR-1044), and `unknown` grant no effect authority. `documentation_only` explicitly means the full suite was not executed. Failure and scope labels must remain distinct in the aggregate result and PR text.

## Expected effect and limits

| Change                                                                                                                               | Expected effect from the baseline                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Five builds reduced to one                                                                                                           | Avoid 16.0–19.8 runner-minutes per full CI before artifact-transfer overhead, approximately 23–24% of sampled CI use.                                                                                                  |
| Documentation-only light path                                                                                                        | Target 2–4 minutes wall time and avoid most of the 81.4-runner-minute full path on qualifying changes. Classification correctness remains an acceptance gate.                                                          |
| Release generation without duplicate full checks                                                                                     | Target 5–15 minutes for generation and handoff, compared with the observed 84.08-minute preparation median. Candidate verification still consumes runner time.                                                         |
| Short expiry tests and balanced shards                                                                                               | Remove roughly six minutes of intentional wait from the full test workload; measure the resulting critical path rather than promising an equal wall-time reduction.                                                    |
| Darwin native reuse ([ADR-0590](../../decisions/release/packaging/0590-reuse-verified-darwin-native-builds-for-identical-inputs.md)) | Replace the macOS native job, at least ten weighted minutes, with about one Linux minute on runs whose native inputs did not change, and run fallback preparation with pending intent on Linux. Measure after rollout. |

These are targets and gross opportunities, not measured savings. Removing tests from preparation may move them into candidate CI rather than eliminate their cost. Savings must include candidate verification, main verification, daily audits, cancelled work, artifact transfer, and storage. Do not add the percentages or claim a repository-wide reduction before measuring the complete lifecycle.

## Delivery and acceptance

Local implementation is verified: all four minimum-Node shards passed 5,145 tests across 1,041 files, with eight existing skips and exact discovered-file coverage. Quality, type, artifact, distribution, documentation, and task-base release checks passed. [Implementation evidence](../../evidence/quality/ci-cost-and-duration-implementation.md) preserves intermediate failure investigation and final results. Hosted rollout and lifecycle-cost acceptance remain open.

Owner confirmation was received before implementation. Deliver in this order:

1. Amend CI/release contracts and add tests for scope selection, failed admission, stale revisions, duplicate candidate routes, and aggregate failure propagation.
2. Implement shared build transfer with real create/restore, executable-mode, corruption, and wrong-revision tests. Retain full source-change coverage.
3. Implement conservative light-path admission and the full manual/daily fallback.
4. Separate release generation from candidate verification; gate every Git effect on its exact evidence and keep npm publication authority separate.
5. Remove expiry waits with cross-process assertions, then rebalance shards using new timing evidence.
6. Run focused suites, provider-neutral contracts if touched, full verification, `pnpm quality:check`, typecheck, architecture, documentation lifecycle, and `pnpm release:completion:check --base 7a5cce30966063861b2927be85d20be31f7e4627`.
7. With separately authorized remote rollout, observe ordinary code, documentation-only, generated-candidate, merged-release, stale/cancelled, and three-platform cases. Record at least five comparable successful full CI runs and seven days of complete lifecycle usage before claiming cost acceptance.

- [x] Owner confirmed the design and implementation scope.
- [x] Exact-revision transfer and failure contracts pass locally.
- [x] Full test and artifact coverage survives the new job graph.
- [x] Light-path exclusions and full fallbacks pass adversarial fixtures.
- [x] Candidate PR evidence and tag gates reject unverified or stale revisions.
- [x] Native-completion timing improvements preserve the expiry/recovery cases.
- [x] Required local checks and base-bound release inspection pass.
- [ ] Hosted workflow acceptance and measured lifecycle savings are observed.

Rollback the workflow graph to the prior full verification configuration if admission or transfer cannot be trusted. Rollback never moves a release tag, publishes npm, or replays an uncertain Git effect automatically.

### Pre-push check, one main, and one full suite per tree (2026-12-03)

[ADR-0704](../../decisions/operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md) moves the fast job's checks onto the host before a push, makes GitHub `main` the only integration point, and runs the full suite once per tree. Its steps and owners:

- [x] Lervo's hook v2 runs the repository's `.lervo/hooks/pre-push` where `lervo.repositoryHooks` is set, and lervo's pre-push check passes its tests (Sena). Done when the pull request merges, the next batched CLI release carries hook v2 to the host, `lervo.repositoryHooks` is set there, and the interim AGENTS.md clause is gone.
- [x] Where `lervo.repositoryHooks` is `true`, the provider hook refuses an agent session's `git push` that skips Git's hooks and records it as `git_push_verify_skipped` (Noel, #1048).
- [ ] Lervo keeps local `main` at `origin/main` plus its unpublished commits, new worktrees start from `origin/main`, and the owner's checkout is reset once (Juno).
- [ ] Branch protection on `main` requires the CI verification check, admins included; an up-to-date branch is required (ADR-0718); release preparation refreshes the candidate only when its inputs change, and the release pull request reuses quality by content (Sena). Done when one release cycle shows no main push and no candidate refresh running the full suite for a tree that already passed.

[ADR-0718](../../decisions/operations/services/continuous-integration/0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md) takes the up-to-date half of step 4 first:

- [ ] Branch protection on `main` requires an up-to-date branch, the test reuse shadow leaves 250 Actions API requests an hour for release approval and tagging, no workflow gives `actions/setup-node` the Actions token, a refused reuse lookup is reported as `reuseLookup: refused`, and AGENTS.md points completion at the scoped pre-push check (Haru). Done when the pull request merges, Bora reviewed it, a main push of an up-to-date pull request's merge reuses its runs, and release tagging passes without hitting the limit.

[ADR-0712](../../decisions/operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) takes the release half of step 4 first:

- [ ] Main checks are grouped by commit and never cancelled; release preparation starts from a verified commit that `main` contains, keeps an open candidate while `main` moves, and tags the CLI and the ADE at their preparation commits (Sena). Done when the pull request merges, Bora reviewed it, and one release cycle shows no cancelled main check and no preparation skipped because `main` moved.
- [x] Between a release merge and its tag (ADR-0686's first signal), the provider hook refuses an agent's `gh pr merge` into the checkout's repository and records `gh_pr_merge_release_held` (Sena). Shipped, then removed by ADR-0788 (2026-12-08).

### Affected tests, a main guard, and up-to-date release merges (2026-12-05)

[ADR-0725](../../decisions/operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) cuts pull request checks from a 20.7-minute median by running the tests of the affected workspace packages. It keeps the full suite on `main` behind a guard that marks a red `main`, and merges a release pull request only when it is up to date with `main`, without `strict`:

- [ ] Pull requests run the tests of the packages they affect, shards no longer wait for lint, and the shadow runs only after a full selection (Sena). Done when the pull request merges and at least 30 pull request runs are measured against the 20.7-minute median.
- [ ] The main guard reruns a failed main check once, then writes `refs/lervo/main-red`, opens the revert, and clears the marker on a passing descendant; pull request runs on a red base add its failing files; release preparation tags after a failed main check (Sena). Done when the pull request merges and `pli_4308be20` closes.
- [x] The provider hook refuses an agent's merge of a release pull request that is behind `main`, opens the release merge window, and treats `gh api` merges as merges (Sena). Shipped, then removed by ADR-0788 (2026-12-08).
- [x] Branch protection requires `CI verification (lervo-ci-v1)` with `enforce_admins: true` after the probe (Sena). Done when the probe results and the undo are reported and `pli_c24b7c14` closes. Applied 2026-12-06 07:18Z; probe on #1262.

### Main checks within the runner cap (2026-12-06)

[ADR-0741](../../decisions/operations/services/continuous-integration/0741-run-main-checks-within-the-runner-cap.md) lets a newer `main` push check supersede an older one, so main checks fit the runner cap, and makes the main guard find a red merge among the superseded commits. It amends ADR-0712, under which a main check is never cancelled, and the guard of ADR-0725, which now reads a cancelled push run as no verdict:

- [ ] The guard reads a cancelled push run on `main` as superseded, not as a verdict, and searches the superseded commits below a red head with probe runs on `lervo/main-guard/probe-<sha12>`, each step claimed by a leased marker write (Sena). Done when PR #1315 merges and two hand probe runs, one woken by its probe and one on a commit before the change, are recorded on `pli_0acad109`.
- [ ] Shards wait for a gate job that a newer `main` push supersedes, the receipt records `superseded`, and release preparation and admission refuse a superseded head with `release_tests_superseded` (Sena). Done when its pull request merges after the search runs on `main`.
- [ ] One `main` run keeps testing while merges continue, and the build job decides instead of a gate job ([ADR-0983](../../decisions/operations/services/main-test-place/0983-keep-one-main-run-testing-while-merges-continue.md), Sena). Done when the time from a merge with CLI release intent to the first candidate that holds it is shorter than on 2026-12-25, measured with the same script, and reported on `pli_b93b362fd2ac36558b8df84a`.
- [ ] The newest run that was waiting takes `main`'s free test place, and an older run gives it back when its last shard ends ([ADR-1011](../../decisions/operations/services/main-test-place/1011-give-mains-free-test-place-to-the-newest-waiting-run.md), Sena). Done when the first 10 `main` runs that test after the merge were each the newest that could take the place, no `main` run was cancelled by hand for a release in that time, and the times of the ADR's table are measured again, reported on `pli_2f37387bcc0882d2c1bebcc2`.
- [ ] Superseded by ADR-1044, which removed the gate this item measures: while a run holds the place, a push below a documentation head leaves its tests to a newer code run ([ADR-1024](../../decisions/operations/services/main-test-place/1024-leave-mains-tests-to-any-newer-run-that-checks-as-much.md), Sena). Done when no gate of 6 busy hours after the merge printed `head_runs_no_tests` while a newer run that checks as much was waiting, and the runners used and core pull requests' queue times before and after are reported on `pli_c455bbb3dc5134b2417329e3`.
- [ ] `main` runs one check at a time, only the newest push waits, and a push verifies everything since the last pass ([ADR-1044](../../decisions/operations/services/main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md), Sena). It replaces the gate and the test place of the items above. Done when a day of `main` runs after the merge has no superseded run with a job, its runner minutes are compared with the day before on `pli_312bf25af684f382f1f2574e`, and the time from a merge to the first passed `main` run is compared over busy hours on `pli_b93b362fd2ac36558b8df84a`.
- [ ] The measurement day is reported on `pli_0acad109` (Sena). Done when the report compares queue and wall time with the 2026-12-06 baseline.

### Six test shards (2026-12-08)

[ADR-0774](../../decisions/operations/services/continuous-integration/0774-run-the-code-quality-tests-in-six-shards.md) splits the tests into six shards to shorten the test span of a full run, which a release waits for, and has every reader of shard jobs judge a run by its own matrix:

- [ ] The workflow runs six shards, and the reuse receipt, the shadow, the ledger readers, the main guard, and release admission read shard jobs of any count (Sena). Done when its pull request merges.
- [ ] A day of `main` push runs after the merge is reported on `pli_0acad109` with median and p90 wall time, test span, and shard queue time (Sena). Done when the test span is under 9 minutes against the 12.7-minute median.

### Measured shard placement (2026-12-08)

[ADR-0779](../../decisions/operations/services/continuous-integration/0779-place-test-shards-by-the-times-recent-main-runs-measured.md) places test shards by the times recent `main` runs measured, so a new slow file no longer waits for a manual profile refresh:

- [ ] Main runs store their test times in the Actions cache, the plan hands the rebuilt profile to every shard, and the record job names files of at least 30 seconds that the committed profile lacks (Sena, `pli_a4147b5c`). Done when its pull request merges.
- [ ] The second `main` run after the merge reports the profile it placed by in its plan summary, and `pli_bb2b33fa` reports its test span (Sena). Done when that span is under 9 minutes.

### Release tags before merge, and no merge hooks (2026-12-08)

[ADR-0788](../../decisions/operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) tags the ADE release at its approved head before it merges, as ADR-0767 does for the CLI, and removes the provider hooks that read a `gh pr merge` command. It replaces the two hook items under ADR-0712 and ADR-0725 above:

- [ ] `ade-release.yml` takes a pinned dispatch, ADE preparation refuses a tagged version, the release wait judges the bot's ADE preparation as it is, and the release-held, release-behind, and merge window hooks and their attention are removed (Haru, `pli_74f5686d`). Done when the pull request merges and Orin reviewed it.
- [x] The merge-result turn hold of ADR-0748 is replaced by landing read from the heads an agent pushed that reach `main` ([ADR-0789](../../decisions/coordination/work-records/0789-land-a-record-by-the-heads-its-agent-pushed.md); Haru, `pli_74f5686d`). No hook in `apps/cli/src` matches a merge command, and `work-record-pushed.test.ts` shows a web or `gh api` merge landing the record.

### Reruns after a pass (2026-12-27)

[ADR-1035](../../decisions/operations/services/merge-admission/1035-rerun-what-mains-change-reaches-after-a-recorded-pass.md) limits the rerun of a head that already passed to the tests a newer `main` can have changed for it:

- [x] A passed attempt records its tested base, and a rerun reads it and narrows its tests and ADE jobs (Sena, `pli_e3f7bf5e10247b040ec8530f`). #2666 merged on 2026-12-27T12:58:36Z as `77a48cee8a`.
- [x] Attempts for each merged pull request, time from opening to merge, and open holds are reported for one day after the merge against the day before (Sena, `pli_e3f7bf5e10247b040ec8530f`).

The day before ends at 2026-12-27T09:20Z and the day after starts at the merge:

| Pull requests merged in the day                                | Day before      | Day after       |
| -------------------------------------------------------------- | --------------- | --------------- |
| Merged                                                         | 118             | 128             |
| Attempts for each: median, 90th percentile, most               | 3, 9, 21        | 2, 7, 14        |
| Attempts after a pass, over all pull requests                  | 93 on 56 heads  | 22 on 19 heads  |
| Hours from opening to merge: median, 90th percentile, most     | 3.4, 14.6, 27.3 | 6.4, 16.8, 42.4 |
| Open pull requests held, without drafts, at the end of the day | 22 of 31        | 12 of 21        |

- **Attempts fell, and the time to merge grew.** Why the time grew was not separated by cause. Part of it is the wait for a landing, which the next section measures.
- **19 of the 22 attempts after a pass started before the landing queue merged**, 9 hours and 18 minutes into the day. The other 3 came in the remaining 15 hours.
- **The two changes share this day**, so it does not show what ADR-1035 did alone.

### Landing passed pull requests together (2026-12-28)

[ADR-1047](../../decisions/operations/services/merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md) verifies the passed pull requests that wait once, joined, instead of each again after every merge:

- [x] The landing queue is on `main`, and the sweep leaves passed held heads to it (Sena, `pli_c53584f9490b4f057f51b792`). #2713 merged on 2026-12-27T22:16:15Z as `7685501fb3`.
- [x] One day after the merge, attempts after a pass and cancelled ones are counted as before, and the time from the first pass to the merge is read for both periods (Sena, `pli_c53584f9490b4f057f51b792`). From 2026-12-25 to 2026-12-27 there were 242 such attempts: 130 passed, 73 cancelled, 35 failed, and 4 unfinished. Done when attempts after a pass no longer grow with the number of waiting pull requests.

The same tool counted 24 hours on each side of the merge:

| Code quality runs of pull requests                                       | Day before     | Day after                    |
| ------------------------------------------------------------------------ | -------------- | ---------------------------- |
| Attempts after a pass                                                    | 69 on 48 heads | 4 on 4 heads                 |
| Attempts started                                                         | 301            | 280, 50 of them for landings |
| Cancelled attempts                                                       | 92             | 53                           |
| Merged pull requests                                                     | 100            | 145                          |
| Hours from the first pass to the merge: median, 90th percentile, longest | 0.4, 9.0, 13.0 | 3.0, 10.0, 21.1              |
| The same without one hand-made bundle of 33 pull requests                | 0.4, 9.0, 13.0 | 2.4, 4.9, 12.5               |

- **All 4 attempts after a pass were landings** that a push to `main` held again. 33 pull requests were open and not drafts at the end of the day.
- **The median wait grew.** A passed pull request now waits for the landing before it. The 74 that landed that way waited a median of 3.0 hours and at most 12.5.
- **The longest waits came from before the queue.** 33 pull requests that had passed earlier merged in one hand-made bundle at 23:54Z, up to 21.1 hours after their first pass. Without them the longest wait hardly changed, and the 90th percentile fell from 9.0 to 4.9 hours.
- **`main` stayed green.** Its own runs that day were 25 passed, 8 cancelled for a newer commit, 1 still queued, and none failed.
- **Limits.** Yuna stopped six of the cancelled runs by hand at 08:11Z, all of landings that were already closed. No first pass before the merge was found for 9 of the 145 merged pull requests and 11 of the 100 the day before. 10 attempts of the day after were still running when they were counted.

## Related contracts

- [Code convention](../../foundation/code-convention.md) and [repository script architecture](../../architecture/repository-scripts.md).
- [CI reference](../../foundation/code-quality-and-commit-ci.md) and [ADR-0470 CI requirements](../../decisions/operations/services/0470-admit-every-knowledge-resident-and-run-one-host-resident-service.md).
- [ADR-0221 release preparation](../../decisions/release/packaging/0221-reviewed-cli-release-preparation.md), [base-bound release completion](../../decisions/release/packaging/0223-base-bound-cli-release-completion.md), and [release workflow evidence](../../distribution/release-preparation-workflow-evidence.md).
- [Multi-platform release matrix](../../decisions/release/packaging/0089-cli-multi-platform-release-matrix.md) and [release automation roadmap](../release/version-management-automation.md).

### Runner time landings wait for (2026-12-30)

Landings wait for runners more than for their checks: 10.6 of the 19.3 hours that 27 merged landings took from 2026-12-28T19:00Z to 2026-12-29T19:00Z. [ADR-1120](../../decisions/operations/services/test-reuse/1120-reuse-the-ade-verdict-of-identical-inputs-and-end-the-run-of-a-closed-pull-request.md) removes work nobody needs:

- [ ] The ADE jobs take the verdict of an earlier run on identical inputs, and a run of a closed pull request ends itself (Remi, `pli_69cd2f65860c5aa5e3718f95`). Done when it is on `main` and one run there took an ADE verdict.
- [ ] The wait and the median landing are measured for a day after the merge, by the scripts that measured the day before (Remi, `pli_69cd2f65860c5aa5e3718f95`). Done when both are lower, or when the next largest load is named with its minutes.

Waits did not fall that day, because more pull requests ran: 27,773 of 28,800 runner minutes were used from 2026-12-29T23:30Z to 2026-12-30T23:30Z, 14,153 of them by the tests of pull request runs. [ADR-1159](../../decisions/operations/services/merge-admission/1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md) leaves the dependents of a change to the landing that verifies them anyway:

- [ ] The runner wait of the next five landings is written beside that of the five before, 57, 43, 32, 91, and 84 minutes (Remi, `pli_11ec38ad8e4ff48ca633b54d`). Done when all ten are recorded.
- [ ] A day's landing median, its share of waiting, and the breaks only a landing found are measured by the same scripts (Remi, `pli_69cd2f65860c5aa5e3718f95`). Done when they are recorded beside the days before.

[ADR-1142](../../decisions/operations/services/test-reuse/1142-repeat-tests-on-ci-only-while-few-checks-wait.md) lets agents repeat test files on CI instead of the owner's Mac, while few checks wait:

- [ ] A day of use is compared with the day before: the time repetitions took on the Mac and the wait of pull request checks (Remi, `pli_d67e1d820907b6e2b3c7a64b`). Done when both are recorded, with the minutes the wait grew if it did.
