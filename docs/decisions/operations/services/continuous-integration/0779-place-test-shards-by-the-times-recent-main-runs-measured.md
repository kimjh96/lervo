# ADR-0779: Place test shards by the times recent main runs measured

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (shard weights come only from the committed profile)
Related: [ADR-0774](0774-run-the-code-quality-tests-in-six-shards.md), [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), `pli_a4147b5c`, `pli_bb2b33fa`

## Context

The CI sequencer places test files in shards by the weights in `scripts/quality/ci-test-durations.json`. A file the profile lacks weighs the profile's default, 0.7 seconds. The profile changes only when someone runs `refresh-test-durations.mjs` and commits the result.

- **What happened.** The first `main` runs after ADR-0774 had a test span of 12.5 minutes against a target of 9. Shard 5 took 721 seconds while the others took 304 to 480. It held `memory-six-month-simulation.test.ts`, which took 294 seconds, and four more files the profile lacked. Each was placed as if it took 0.7 seconds.
- **The cause.** The profile was written before those files existed. Nothing in a run compares the times it measures with the profile, so a slow new file stays misplaced until someone notices and refreshes the profile by hand. PR #1502 refreshed it once (a replay placed the same files in 432 seconds instead of 680), but the next slow file would drift the same way.
- **What is already measured.** Every full run uploads one test ledger per shard with each file's test and collection time (ADR-0565). `createCiTestWeightProfile` builds a profile from the ledgers of several runs.

## Decision

1. **Main runs keep their times.** A new `test-profile` job, `Record test placement times`, runs after the test shards of a full push or scheduled run on `main` whose tests ran, passed or failed. It downloads that run's ledgers as artifacts of the same run, restores the stored times from the Actions cache, adds this run's times, and keeps the newest five runs. It rebuilds the profile with `createCiTestWeightProfile`, the same median of test plus collection time that the committed profile uses, and saves the store under the key `lervo-ci-test-profile-v1-<run id>-<attempt>`. A cache entry cannot be overwritten, so each run saves its own and the prefix `lervo-ci-test-profile-v1-` restores the newest.
2. **One profile for every shard.** The `plan` job restores the newest store once and hands its profile to every shard as the `testProfile` output. The `Run tests` step passes it as `LERVO_CI_TEST_PROFILE`, and the sequencer places by it. With no store, or a store that fails validation, the output is empty and the sequencer places by the committed profile, as before. Every shard of one run therefore sees the same profile, so each file is still assigned exactly once.
3. **Slow files are named.** The job's summary lists every file of this run that took at least 30 seconds and that the committed profile lacks. The stored profile places such a file by its measured time from the next run on. The committed profile stays the fallback, and `refresh-test-durations.mjs --from-ci` still rewrites it.
4. **It never decides a run.** The job is `continue-on-error`, and no job needs it, the `verification` aggregate included. Both commands of `scripts/quality/ci-test-profile.mjs` end with a warning instead of a failure. A failed `select` hands an empty profile, and a failed `record` saves nothing. Because a failed `record` saves nothing, every later main run would restore the same store, so `record` starts the store again from this run when the stored times do not parse or validate.

## Consequences

- **A new slow file is placed by its time one main run after it lands.** Before, it stayed misplaced until a manual refresh.
- **The reuse digest is unchanged.** The profile reaches the shards through the environment, outside the tree that the tests reuse digest covers. Placement changes which shard runs a file, never which files run, their isolation, or their assertions, so two runs of one tree that place files differently still verify the same thing. Affected-test selection ([ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md)) already places files differently from run to run.
- **No REST API cost.** The ledgers download as artifacts of the same run, and the cache restore and save use the runner's cache service, not the Actions REST API that ADR-0718 budgets.
- **Small cache and output use.** One store holds five runs of about 1,850 files each, well under a megabyte. The handed profile keeps the 128 slowest files, as the committed one does, so the plan output stays near 10 KB. Unused cache entries expire after seven days under GitHub's cache policy.
- **Pull requests read main's profile.** A pull request run can restore caches saved on its base branch, so it places by main's times too. It never saves one.
- **Reuse resets once.** The workflow changes, so the shadow's G and the tests reuse digest match no earlier run for one day, as after ADR-0774.

## Verification

- `scripts/quality/test/ci-test-profile-store.test.mjs`:
  - The 294-second file shares a shard under the committed profile and gets a shard of its own under the profile built from a run that measured it.
  - The store keeps the newest five runs and one entry per run, and rejects a store or a handed profile that a main run did not write.
  - The sequencer places by `LERVO_CI_TEST_PROFILE` when it is set and by the committed profile when it is not.
  - `record` then `select` hands the next plan the measured time and names the slow file in the summary. A profile that does not parse, or parses but fails validation, hands no profile, and a failed record exits 0 and saves nothing.
  - A stored store that does not parse, or names another contract, starts again from the run being recorded.
- `scripts/quality/test/test-agent-identity-isolation.test.mjs`: a test process never sees the profile its shard was handed.
- `scripts/quality/test/code-quality-workflow.test.mjs`: the plan's restore and output, the shard's environment variable, the job's conditions, ledger download, cache keys and save condition, and that no job, the aggregate included, needs `test-profile`.

## Rollout

One pull request carries the workflow, the scripts, the tests, and the documents (Sena). No CLI release is needed: none of it ships in the CLI. After the merge, the first `main` run saves a store and the run after it reports `Test placement: the profile measured on main runs <id>` in its plan summary. `pli_bb2b33fa` measures the test span against 9 minutes.
