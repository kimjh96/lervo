# ADR-1215: Stop every proof after a missed one until its repair is on main

Status: `superseded` by [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) (without the choice there is no proof to stop)
Decision date: 2027-01-01
Amends: [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 10: the stop reaches every proof instead of those of one kind of input, and a landing that used a stopped proof is checked again as a whole instead of running those tests first), [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (limits: the stops are built), [ADR-1214](1214-land-one-head-without-a-pull-request-of-its-own.md) (decision 2: before the head's own pull request merges, the step also asks whether proofs are stopped)
Related: `pli_ca74c1892fbc34a8dc43d77b`; [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md), [ADR-1193](1193-let-one-run-on-main-land-what-passed.md), [specification](../../../../foundation/ci-test-proof-choice.md)

## Context

A test that fails in a whole run of `main` although a proof said that it still passes shows a hole in the records: some input is not recorded, or its change is not seen. ADR-1183 wants reuse to stop then for every test with that kind of input, and the landing step to ask again just before it merges.

No machine can tell the kind. The record names what was seen, and the hole is what was not.

## Decision

1. **A miss stops every proof.** The main guard writes the stop when tests failed twice in a run of every test on `main` and the run's own choice had called one of the failed files proven. The mark of the red `main` then has the cause `proof_missed`. The stop is written before the mark. When it cannot be written, the mark is still made and keeps the finding as `unwrittenStop`, and the guard's run fails. Each later guard, at the latest the one that starts every 15 minutes, writes it then. No pass clears a mark that still holds one: the mark takes down the commit that passed, as `passedCommit`, and the guard that writes the stop clears it, so a repaired ref is enough to end both. A later failure takes `passedCommit` out again.
2. **While proofs keep tests from running, not knowing stops them too.** That is a run whose tests failed twice and whose record of misses is absent, incomplete, or from another attempt. In `observe` and `off` it does not, because nothing was left out.
3. **The stop is `refs/lervo/proof-stops`,** written with a lease as the red mark is. It holds the cause, the commit, the run, the time, and the missed files. A second miss at a commit that the stop still reaches adds its files, keeps the time and the run, and moves the commit up when it is newer.
4. **A choice on a stopped tree proves nothing.** It reads no set, and its run carries no older proof on. So every test runs, records again, and is its own proof later. A stop that does not read counts as one, and so does one that only the red mark holds.
5. **The landing step asks again before it merges.** When a stop stands, in its own ref or only in the red mark, and the landing's run left tests out, the step closes the landing. The heads still ask, and their next landing runs every test. No time is compared: a choice on a stopped tree leaves nothing out, so one that did was made before the stop, also when failed jobs of its run ran again later. For this the test jobs are called `Tests without a proof` only when a file is left out. While the stop or the mark does not read, such a landing waits, for ten minutes after its check ended, and then closes too. The choice of the next one cannot read the stop either and leaves nothing out, so the queue goes on. A landing of one head asks the same before its own pull request merges. A head that lands without a check (ADR-1214, decision 4) changes documentation only, and its run had no test to leave out. `scripts/quality/lib/landing-stopped-proofs.mjs` owns the question.
6. **A person ends it with the repair.** `node scripts/quality/proof-stop.mjs --repaired <commit>` names the commit of `main` that repaired the cause. It refuses one that the run with the miss already held. Trees that hold it have proofs again, and older trees do not. Only passes that hold for such a tree count, so a repair of the comparison judges the older records anew, and a repair of the recorder has to change its file, which ends every older proof by itself (`setup_changed`).

## Alternatives

- **Stop one kind of input.** It keeps more proofs, but someone has to name the kind before the next landing, and a wrong name lets the same defect through again.
- **End the stop after the next whole run passes.** That run passes as soon as the one test is repaired, while the hole stays.
- **Compare when the run began with when the stop was written.** GitHub gives a run a new start when only its failed jobs run again, while the old choice stands. The start of the job that chose would do, but the stop is written some time after the choice could have read it, and two clocks would decide.
- **Run only the tests that the landing left out.** It is faster for one landing. It also needs a second list of tests beside the choice, for something that should be rare.

## Limits

- While a stop stands every run tests everything, so the way to `main` is as slow as before proofs.
- An unsteady test that fails twice where a proof stood stops the proofs too. A person who finds that names the commit that steadied the test.
- A release candidate's own run finds misses as well, but the guard does not read them. The next whole run of `main`, at most six hours later, does.
- People hear of a stop from the red `main`, its `proof_missed`, and a warning of the guard's run. Nothing else calls anyone, and `node scripts/quality/proof-stop.mjs` shows it.
- A finding whose stop and whose mark both fail to be written is known only to the failed run of the guard. The next whole run of `main` finds a test that still fails.
- Work that merges without the landing step, such as a person's own merge of a release, does not ask for the stop. Release candidates take no proof (ADR-1211, decision 5).
- The stop has run with Git and with a stand-in for GitHub, not on GitHub itself.

## Verification

- `scripts/quality/test/proof-stop.test.mjs`: the mark against a real Git remote, a lost race, a second miss, a stop that does not read, one that only the red mark holds, its end, and a repair that is too old.
- `scripts/quality/test/landing-step.test.mjs`: a landing that left tests out closes on a stop, also after its failed jobs ran again, and its heads are checked again; one that left nothing out merges; an unread stop holds the queue no longer than the limit. `landing-lone.test.mjs` has the stop and the unread stop for one head.
- `scripts/quality/test/main-guard.test.mjs` and `ci-proof-choice.test.mjs`: the cause and what is read; a guard that is cut off, or whose stop is refused, loses no finding; a mark whose pass waited for the stop is cleared with it, and stays when `main` failed again; a stopped choice reads and carries nothing.
