# ADR-1225: End every proof when the global setup of its tests reads something else

Status: `accepted`
Superseded in part by: [ADR-1231](1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md) (without the choice the global setup ends no proof, and its record is gone; the files that a built folder stands for stay in the ledger)
Decision date: 2027-01-02
Amends: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) (recorder: Vitest's own process loads it too, for its global setup alone), [ADR-1183](../merge-admission/1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 4: what the global setup reads ends every proof too, not only a list of paths), [ADR-1211](../merge-admission/1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (decision 1: a set also holds what the global setup of each run used)
Related: `pli_317d96f436b2f7e8e9ddb98c`, `pli_2daba744`; [ADR-1202](../merge-admission/1202-mark-a-failure-against-every-pass-that-could-have-been-its-proof.md), [the function shadow](../../../../foundation/ci-test-function-shadow.md)

## Context

The count of planted faults found a first miss. The fault `load-075` changes one string in `packages/schemas/src/managed-block-patch.ts`. `scripts/quality/test/idle-timers.test.mjs` failed three times of three with it and passed three times of three without it, and its proof still held.

The cause is where the source is read. Vitest's global setup runs `packages/schemas/scripts/generate-validators.mjs`, which reads the sources of the schemas and makes the validators. When that fails, no test file starts. The setup runs in Vitest's own process, and the recorder of ADR-0565 was preloaded into the workers only. So no record named those sources. The comparison knew the setup files by their paths, but not what they import or read.

## Decision

1. **The recorder also observes the global setup.** The ledger's reporter starts it in Vitest's own process when the run starts. By then Vitest has looked for test files, and no setup file is loaded. A last setup file, `scripts/quality/lib/ci-test-setup-record.mjs`, ends the record before the first worker starts. `scripts/quality/lib/ci-test-ledger-configuration.mjs` puts it there. A worker refuses to start such a record, so a test that does it keeps its own. What Vitest's process reads afterwards, for one test file or another, is not in it.
2. **The ledger names it once, in `setup`.** It has the fields of a test file's closure: what was read, listed, copied, looked for, and taken from packages. It also names the children that stayed unseen. Each origin of a proof set carries it.
3. **A change to any of it ends every proof of that run**, as `setup_changed`. The comparison asks the same questions of the setup as of a test file. A module counts by its bytes, because nobody records which functions a setup runs. The setup belongs to no part of the repository. When it used something that nobody saw, such as a child process without the recorder, any change ends the proofs.
4. **A run whose setup was not recorded proves nothing.** Its proofs end with `setup_unrecorded`. In the count of step 3 such a pass is unknown, never one that would have run, so it cannot hide a miss (`scripts/quality/lib/ci-proof-marks.mjs`). The run says `ci_test_setup_not_recorded` when the recorder could not start.
5. **A built directory follows the sources of what it holds.** The setup lists the folder of the generated validators. `scripts/quality/lib/ci-test-build-output-map.mjs` now gives that folder the sources of its files. The ledger knew the files there, not the folder, and called it an input without a source. Any change near it would then have ended every proof.

## Alternatives

- **Add the schema sources to the list of setup paths.** It closes this one case. The next global setup, or the next file this one reads, would be missed again.
- **Record all of Vitest's own process.** It reads the modules of every test file, so every change would end every proof.
- **Follow the imports of the setup files.** The sources of the schemas are not imported. They are read, and bundled at run time.

## Cost

Of the 938 merges to `main` from 2026-12-18 to 2027-01-01, 35 changed what ended every proof before. Another 29 (3.1%) changed something this setup reads: the sources of the schemas, their generator, or the lockfile. Those would now run every test. The count comes from paths, not from runs.

## Limits

- A program that Vitest itself started before the setup, such as esbuild's service, is not seen when the setup uses it. The generator of the validators reads each of its sources itself to compare their hash, so they are all in the record. Another setup might not.
- The setup's own process is also the one that Vitest works in. Something Vitest reads for itself between the two marks counts as the setup's. That can end a proof too early, never too late.
- A ledger from before this change has no `setup`. Passes recorded on such a tree are unknown in the count of step 3.

## Verification

- `scripts/quality/test/ci-test-ledger-reporter.test.mjs`: in a real Vitest run the ledger's `setup` holds a setup file, what it imports, and what it reads, and not the test file that Vitest read later.
- `scripts/quality/test/ci-test-ledger.test.mjs`: the setup's record stays apart from the test files, its writes change no test's closure, and a record that was not ended counts as none.
- `scripts/quality/test/ci-proof-comparison.test.mjs`: a file the setup read, a folder it listed, and a package it used each end the proof, and so does a setup nobody recorded. When the setup hid something, any change ends it.
- `scripts/quality/test/ci-test-input-recorder.test.mjs`: the record keeps what was read until the setup ended and nothing after, and a worker's record stays its test file's.
- `scripts/quality/test/ci-proof-set.test.mjs` and `scripts/quality/test/ci-proof-tries.test.mjs`: a set keeps the setup, an older set has none, and a pass without one is unknown.
- The fault `load-075` was made again on the real sources, against a pass recorded with this change: the old comparison keeps the proof of `idle-timers.test.mjs`, and this one ends it with `setup_changed`. Five changes elsewhere, in the README, the CLI, two scripts, and a test of the schemas, kept it. This was seen on macOS, not yet on a CI runner.
