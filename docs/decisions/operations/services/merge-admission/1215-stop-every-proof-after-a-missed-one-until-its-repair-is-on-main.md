# ADR-1215: Stop every proof after a missed one until its repair is on main

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 10: the stop reaches every proof instead of those of one kind of input, and a landing that used a stopped proof is checked again as a whole instead of running those tests first), [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (limits: the stops are built)
Related: `pli_ca74c1892fbc34a8dc43d77b`; [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md), [ADR-1193](1193-let-one-run-on-main-land-what-passed.md), [specification](../../../../foundation/ci-test-proof-choice.md)

## Context

A test that fails in a whole run of `main` although a proof said that it still passes shows a hole in the records: some input is not recorded, or its change is not seen. ADR-1183 wants reuse to stop then for every test with that kind of input, and the landing step to ask again just before it merges.

No machine can tell the kind. The record names what was seen, and the hole is what was not.

## Decision

1. **A miss stops every proof.** The main guard writes the stop when tests failed twice in a run of every test on `main` and the run's own choice had called one of the failed files proven. The mark of the red `main` then has the cause `proof_missed`.
2. **While proofs keep tests from running, not knowing stops them too.** That is a run whose tests failed twice and whose record of misses is absent, incomplete, or from another attempt. In `observe` and `off` it does not, because nothing was left out.
3. **The stop is `refs/lervo/proof-stops`,** written with a lease as the red mark is. It holds the cause, the commit, the run, the time, and the missed files. A second miss at a commit that the stop still reaches adds its files and keeps the time.
4. **A choice on a stopped tree proves nothing.** It reads no set, and its run carries no older proof on. So every test runs, records again, and is its own proof later. A stop that does not read counts as one.
5. **The landing step asks again before it merges.** When the landing's run began before the stop and left tests out, the step closes the landing. The heads still ask, and their next landing runs every test. While the stop does not read, such a landing waits.
6. **A person ends it with the repair.** `node scripts/quality/proof-stop.mjs --repaired <commit>` names the commit of `main` that repaired the cause. Trees that hold it have proofs again, and older trees do not. Only passes that hold for such a tree count, so a repair of the comparison judges the older records anew, and a repair of the recorder has to change its file, which ends every older proof by itself (`setup_changed`).

## Alternatives

- **Stop one kind of input.** It keeps more proofs, but someone has to name the kind before the next landing, and a wrong name lets the same defect through again.
- **End the stop after the next whole run passes.** That run passes as soon as the one test is repaired, while the hole stays.
- **Run only the tests that the landing left out.** It is faster for one landing. It also needs a second list of tests beside the choice, for something that should be rare.

## Limits

- While a stop stands every run tests everything, so the way to `main` is as slow as before proofs.
- An unsteady test that fails twice where a proof stood stops the proofs too. A person who finds that names the commit that steadied the test.
- A release candidate's own run finds misses as well, but the guard does not read them. The next whole run of `main`, at most six hours later, does.
- Work that merges without the landing step, such as a person's own merge of a release, does not ask for the stop. Release candidates take no proof (ADR-1211, decision 5).
- The stop has run with Git and with a stand-in for GitHub, not on GitHub itself.

## Verification

- `scripts/quality/test/proof-stop.test.mjs`: the mark against a real Git remote, a lost race, a second miss, a stop that does not read, and its end.
- `scripts/quality/test/landing-step.test.mjs`: a landing that began before the stop closes and its heads are checked again; one that left nothing out, or began later, merges; an unread stop waits.
- `scripts/quality/test/main-guard.test.mjs` and `ci-proof-choice.test.mjs`: the cause and what is read; a stopped choice reads and carries nothing.
