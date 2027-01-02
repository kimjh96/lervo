# ADR-1211: Choose tests from the proof sets that runs leave, behind a switch

Status: `superseded` by [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) (the choice saved too little and was taken out before its switch was on)
Decision date: 2027-01-01
Amends: [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (order, step 4: it is built and watched before the count of step 3 ends, and the holds, units, and shadow leave in the change after it is on), [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (stage 3: the count of step 3 takes the place of its 14-day shadow as the condition for reuse by file), [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 1), [ADR-1035](1035-rerun-what-mains-change-reaches-after-a-recorded-pass.md) (what a rerun tests), [ADR-1159](1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md) (what a pull request tests), [ADR-0774](../continuous-integration/0774-run-the-code-quality-tests-in-six-shards.md) (the count and the name of the shards, once the choice decides), [ADR-0807](../continuous-integration/0807-keep-a-held-heads-rerun-on-its-own-selection.md) (what a rerun selects, once the choice decides), [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md) (what a push to `main` whose tree no landing had runs, once the choice decides). Once the choice decides, every file without a proof runs instead of the units that ADR-0725, ADR-1035, and ADR-1159 select.
Amended by: [ADR-1215](1215-stop-every-proof-after-a-missed-one-until-its-repair-is-on-main.md) (limits), [ADR-1225](../test-reuse/1225-end-every-proof-when-the-global-setup-of-its-tests-reads-something-else.md), [ADR-1226](1226-leave-what-a-pull-requests-change-does-not-hold-to-its-landing.md) (decision 3, for a pull request that a landing follows)
Related: `pli_ca74c1892fbc34a8dc43d77b`, `pli_2daba744`; [ADR-1202](1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md), [order of work](../../../../roadmap/operations/test-and-merge-flow.md)

## Context

Step 4 of ADR-1183 lets proofs decide which tests run. ADR-1183 put its building after the count of step 3, so nobody had started it while that count ran. The owner asked on 2027-01-01 why it was not being done. Only turning it on needs the count. Building it does not.

ADR-1183 also left open where a plan finds the proofs. The records lie in the artifacts of many runs, up to twelve a run. A landing of ten heads that read each of them would spend hundreds of GitHub requests, out of about a thousand an hour that the releases share.

## Decision

1. **A run leaves one set of all the proofs its tree has.** It holds what the run passed and recorded, and each older proof that held for its tree. Every proof keeps the run and the tree that passed it, and is always compared from that tree, never from the one that carried it. A chain of small steps could hide a module that came in between. A run that cannot name all its failures, because it made no choice, a shard left no whole ledger, or a shard failed for something outside every test file, says so in its set: then no pass from before it counts. In a shard of that last kind any test may be the cause, so its own passes are no proof either.
2. **A plan reads the newest set at each place of ADR-1202:** the same branch, `main` and the landings below the tree, and each head that a landing joins. The count of step 3 and the choice ask the same function for the places and the same function for the comparison. So what was counted is what decides.
3. **The plan names the tests that are proven, not the tests to run.** The shards run every test file that Vitest finds except those. A file that the plan did not see therefore runs. A shard that cannot read the choice, or that stands on another tree, fails. When files are left out, the jobs are called `Tests without a proof`, not `Tests`, so everything that asks for a run of every test, such as the main guard, a tag, or the reuse of a result, finds none in it.
4. **Whatever is not known means run.** This holds for a file without a record, a tree that GitHub no longer has, a set that cannot be read, and a comparison that throws. When the choice itself cannot be made, every test runs.
5. **These runs take no proof:** every push to `main` that ADR-1187 makes whole, except one whose tree no landing had; that covers six hours without a whole run, a red `main`, a rerun, and an answer of GitHub that could not be read; a release candidate's pull request and its own run; the daily run and every other run that was started by hand or by a workflow, except the check of a landing; a probe of the main guard; and a change to what records, compares, or chooses. The guard clears a red mark only after a run of every test. A pull request or a landing on a red `main` also runs the files that failed there.
6. **A failure ends the older proofs of that file.** The set keeps the failed file with its run. Only a later recorded pass is a proof again. A rerun of a job records nothing (ADR-1202, decision 5), so a pass that came only with the second try is no proof.
7. **One repository variable, `LERVO_CI_TEST_PROOFS`, has three values.**
   - `observe`, also when it is unset: the choice is made and reported, and nothing else changes. Each test that failed although the choice called it proven is named as a miss.
   - `on`: the choice decides. Pull requests, landings, and pushes to `main` record what they run, also when one of them runs every test. They start one shard for each ten minutes of test time that is left, up to six, and at least one, so that the required check always has a test job to judge.
   - `off`: no choice is made. This is the way back, and it needs no commit.
8. **A change to what makes built files ends every proof that used one.** A ledger names the sources of a built file but not its compiler. So the comparison reads what the `build` scripts of the workspace run: those scripts with all they import or name, and the packages they take with everything these need in the lockfile.
9. **It goes on when `pli_2daba744` has found no miss** in 100 repaired failures and 300 planted faults, build scripts and the compiler among them, and `observe` has shown none either. The change after that removes the holds, the units, and the shadow job. Until then they work as before.

## Alternatives

- **Read each run's own records.** It needs no set, but up to 120 artifacts for one landing.
- **Carry a proof over to the newest tree.** One comparison would then do for each set. But a module that only defines things may come in on the way and later start to do something. The carried proof would not name it.
- **Hand the shards the files to run.** A file that the plan missed would then silently not run.
- **Wait for the count.** It saves nothing, and `observe` adds failures from real runs to it.

## Limits

- In `observe` only the whole runs of `main` record and leave a set, so the choice has fewer proofs than it will have once it decides. The time it reports is an upper bound.
- A plan compares its tree with that of each origin, so a set holds the 64 with the most proofs. A file whose proof stood in another one runs. Comparing one tree with each of the 39 commits of `main` before it took 37 seconds on a busy Mac, so a full set takes about a minute of the job's five.
- A run that was cancelled, or whose set was not made or uploaded, leaves none, and what failed in it ends no proof. An older proof is then wrong only where the comparison has a gap or the test is unsteady, which the count of step 3 measures.
- While the choice decides, the count of false marks between two whole runs (step 3) also reads pushes to `main` that ran only a part. It is over by then, and leaves with the shadow.
- The tools of the job that chooses stand for those of the shards. GitHub can give one run two machine images. Then a file is skipped on the word of the first.
- What a build script reaches through a path it puts together is not among its files (decision 8). One that starts that way, or a tool of the runner that is not in the lockfile, ends no proof when it changes. Neither does the configuration that `vite build` finds by itself; no test that CI runs in these shards used what it builds on 2027-01-01. The whole run of `main` every six hours finds what that hides.
- The second try in the same job (ADR-1183, decision 9) is not part of this change. Neither were the proof stops (decision 10), which ADR-1215 builds. The switch goes on only with them.
