# CI test reuse shadow evidence

As of: 2026-12-29
Scope: measurements behind [ADR-0565](../../decisions/operations/services/0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md) and the [shadow contract](../../foundation/ci-test-reuse-shadow.md). Hosted shadow reports require separate run receipts.

## Stage 1 local ledger

A local run of shard 1 of 4 on Node 22.13 with the recorder on passed 307 files. The two failing files failed the same way with the recorder off, because of the local environment. It wrote a 1.84 MB ledger for 315 files: 7,694 paths and 405 process records. The 27 MB spool stays on the runner. With this change's own files counted as tracked, 259 of the 315 files had a complete closure. The rest had these reasons:

- `host_state` in 43 files. In 37 of them, capability discovery probes `~/.lervo/capabilities/packages`, because the test setup isolates `LERVO_USER_STATE_DIRECTORY` but not `LERVO_USER_CAPABILITY_ROOT`. TypeScript's case-sensitivity probe and a `/.dockerenv` probe were also recorded.
- `unobserved_child` in 26 files, mostly fixtures and providers started with an environment that drops `NODE_OPTIONS`.
- `git_in_repository` in 5 files.
- `untracked_input` in 3 files, from four unmapped CLI build outputs: `.tsbuildinfo`, `bin.metafile.json`, `repository-runtime.json` and `terminal-hook-launcher.mjs`.

Five files then exceeded the child bound, before identical children were collapsed.

## Recorder overhead

Measured on WSL with Node 22.13, the recorder's own CPU time in the worker for `apps/cli/test/cli.test.ts` was about 0.25 seconds of 18 seconds. With the Proxy wrappers, it adds about 1 µs to each repository fs call or listing, 0.5 µs to each temporary-path call or clock read, nothing measurable to a Git spawn, and about 7 ms to the startup and exit of each recorded Node child. Paired runs of three heavy files varied more from host load than from the recorder.

## Hosted ledgers and Stage 2 dry run

The first hosted ledgers, from [run 43619547245](https://github.com/kimjh96/lervo/actions/runs/43619547245), gave 1,021 complete closures in 1,267 files. In 77 files, the only reason was `host_state` from the capability probe. The Vitest setup now isolates `LERVO_USER_CAPABILITY_ROOT` like the user state directory. A WSL run of those 77 files with the ledger on recorded a complete closure for all 77, so the same suite would have 1,098 complete closures (86.7%). On that host, with Node 26.5, the same 36 of the 77 files failed with and without the fix, because the repository source gate could not be acquired; the hosted shards passed all 77.

A Stage 2 dry run on WSL applied the committed predictor to hosted ledgers. It rebuilt each run's tree from its revision, a frozen install and its build artifact. Rebuilding the changed packages without a change reproduced all 7,585 indexed digests, so the rebuilt outputs equal the CI bytes. Each index took 1.4 to 3.5 seconds and about 1 MB; each prediction took under 3 seconds.

| History → head (run 43619547245's files)                          | Predicted reuse | False reuses |
| ----------------------------------------------------------------- | --------------- | ------------ |
| Same run, unchanged rerun                                         | 1,021 (80.6%)   | 0            |
| Run 43614766532 → next push (three test files changed)            | 1,017 (80.3%)   | 0            |
| Same pair, with each shard's actual G                             | 507 (40.0%)     | 0            |
| Unchanged rerun plus one edit in `packages/execution-reliability` | 1,019 (80.4%)   | not run      |
| Unchanged rerun plus one edit in a CLI command                    | 981 (77.4%)     | not run      |
| Unchanged rerun plus one edit in `packages/core`                  | 659 (52.0%)     | not run      |

Run 43614766532 had a failed shard, so the rules would not trust it; the dry run trusted it to measure input changes, and none of its failed files was predicted reusable. Every unchanged rerun reused exactly the complete closures. The pair of pushes reran three files through `input_changed` on the changed fixture, and 633 files through `toolchain_changed` (`platform`) when each shard kept its own runner image build. The edit rows predict only; their tests were not run.

Reuse by file count overstates the time saved. In the unchanged rerun, the 246 rerun files still took 2,620 of the 4,076 seconds of file time. `uncacheable_unobserved_child` alone took 1,820 seconds in 105 files, `uncacheable_host_state` 592 seconds and `uncacheable_git_in_repository` 139 seconds. With the current placement, the shard jobs of 734, 477, 537 and 624 seconds would take an estimated 523, 312, 360 and 449 seconds. The `packages/core` edit would leave 661, 412, 474 and 566 seconds. Three to five minutes per shard therefore needs children observed and fewer host reads, not only reuse.

## Fail-closed follow-up (2026-11-15)

An adversarial review demonstrated nine false reuses, each with a script: an unreadable link target, a copied link to a directory, writes by another file of the shard, a history run that failed to download, a Buffer path, the environment, a file replaced by a link, listing text collisions, and permission bits. The [shadow contract](../../foundation/ci-test-reuse-shadow.md) now fails closed on each, and the tests keep them as r1 to r9. The dry run was repeated with the same trees and Node 22.13.

Hosted ledgers are version 1, so they hold no writes. Their listings have no kind and count as unverifiable. G is compared as recorded, because version 1 G has no environment component.

| History → head (run 43619547245's files)                          | Before | After       | False reuses |
| ----------------------------------------------------------------- | ------ | ----------- | ------------ |
| Same run, unchanged rerun                                         | 80.6%  | 983 (77.6%) | 0            |
| Run 43614766532 → next push                                       | 80.3%  | 979 (77.3%) | 0            |
| Unchanged rerun plus one edit in `packages/execution-reliability` | 80.4%  | 982 (77.5%) | not run      |
| Unchanged rerun plus one edit in a CLI command                    | 77.4%  | 944 (74.5%) | not run      |
| Unchanged rerun plus one edit in `packages/core`                  | 52.0%  | 623 (49.2%) | not run      |

The loss is 36 files whose closure names a run-unique variable, 30 of them through `.github/workflows/cli-release-matrix.yml`, which names `GITHUB_SHA`, and two packages that could not be scanned. A first scan matched `INVOCATION_ID` inside unrelated constants and cost 230 files; names now count only as whole tokens, and the two systemd variables stay in G.

Writes need version 2 ledgers. Shards 1 and 2 of the branch ran on WSL with Node 22.13 and the recorder on, from the branch revision with run 43619547245's build. About 41 files per shard failed there for local reasons, as before. Findings, in the order they were fixed:

- Node's own `fs.rm` passes child paths as Buffers, so the first run noted `unobserved_write` in 184 of 318 files and no closure was complete. The recorder now reads a Buffer path as UTF-8, and a file descriptor as covered by its observed `open`.
- No test wrote a repository path that another file read: shard 1 recorded no repository writes at all, and shard 2 recorded one, a write to the repository root.
- Every shard still held children without a record of their own working in the repository, so without ordering every file of both shards was `shard_written_input`. Git clones and inits into temporary paths, and `git --version`, are now exempt. What remained came from three files that start children with a clean environment: `scripts/quality/test/ci-test-ledger-reporter.test.mjs`, `packages/adapter-codex/test/app-server-client.test.ts` and `packages/adapter-contract/test/runtime-inspection.test.ts`. In shard 1, dropping only the first would leave 280 of 318 closures complete.
- With wall-clock ordering, files that finished before the first unseen writer, 374 and 324 seconds into each shard, stay reusable.

| Branch shard on WSL, unchanged rerun | Complete closures | Predicted reuse | `shard_written_input` |
| ------------------------------------ | ----------------- | --------------- | --------------------- |
| Shard 1 (271 files passed)           | 131 of 318        | 100 (31%)       | 166                   |
| Shard 2 (273 files passed)           | 119 of 317        | 91 (29%)        | 175                   |

`host_state` fell to 13 and 11 files per shard, from about 43, with the capability-root isolation.

## Child processes and runner images (2026-11-15)

**WSL umask.** The WSL shell used umask `0002`, so fixture directories were group-writable and failed the repository safety checks: about 41 files per shard failed before reaching their children. With umask `022`, as on hosted runners, 0 to 3 files per shard fail. The shard measurements above ran under `0002` and overstate reuse; the hosted ledgers of run 43635404608, with 5 complete closures in 1,271 files, agree with the corrected runs.

**Three files.** `ci-test-ledger-reporter.test.mjs` now starts its recorder-free nested Vitest in its scratch directory with its cache there. `runtime-inspection.test.ts` runs from a temporary directory. The first test of `app-server-client.test.ts` passes the recorder's own variables in its explicit environment. In the corrected runs, the first two no longer start unseen writers. The app-server children still do: they inherit the recorder but are killed before their first spool, so no record exists.

| Shard (umask `022`, all four on WSL) | Main: complete / reuse | Branch: complete / reuse | Files starting unseen writers |
| ------------------------------------ | ---------------------- | ------------------------ | ----------------------------- |
| 1                                    | 0 / 0                  | 0 / 0                    | 18 → 17                       |
| 2                                    | 6 / 0                  | 0 / 0                    | 16 → 15                       |
| 3                                    | 0 / 0                  | 0 / 0                    | 16 → 16                       |
| 4                                    | 0 / 0                  | 0 / 0                    | 17 → 17                       |

Main's native ledger in shard 2 counted 6 complete closures that the branch's rule, which no longer trusts an inherited child without a record in the shard, does not. Each shard has 15 to 18 files that start an unseen writer in the repository, the first 20 to 140 seconds in. Most are the provider fixtures of the `apps/node-runtime` supervision tests, about 25 files, followed by `ps` in the upgrade tests, `pnpm` in release tests, and `chmod`, `esbuild`, `tar`, `mv` and `bash`.

**Runner images.** In run 43619547245, build `20261111.370.1` ran on Azure in centralus and `20261111.127.1` on AWS in us-west-2, by the job logs. Only `ubuntu24/20261111.370` has a published release and software manifest, so the two builds' tools cannot be compared. The ledgers record equal Node, pnpm, Git, lockfile and configuration. The environment differs in `HCA_CLOUD_PROVIDER`, in `SGX_AESM_ADDR`, which only Azure sets, and in `ImageVersion`. G keeps all three, and the kernel release is now observed outside G.

**Environment.** In run 43635404608, every shard had another environment digest, even the three on one build, because systemd and the runner set per-process and per-job values. Those five variables are now excluded, and each value's digest is recorded outside G for the next comparison.

## Hosted reports and the history's cost (2026-12-26)

All 60 shadow reports read that day were incomplete with `ci_test_history_api_budget`, so none compared a prediction. The window held 425 completed runs of every branch, and each shadow needed up to 10 requests for each of them.

[ADR-0998](../../decisions/operations/services/continuous-integration/0998-read-each-ci-run-into-the-shadow-history-once.md) limits the history to one event and head branch and reads each run once. The new loader read the pushes to `main` from GitHub on a Mac, once without a store and once from the store of the first load:

| Load           | Runs listed | From the store | With ledgers | Requests | Seconds | Problems |
| -------------- | ----------- | -------------- | ------------ | -------- | ------- | -------- |
| Without store  | 108         | 0              | 30           | 380      | 102     | 0        |
| From the store | 108         | 108            | 30           | 5        | 8       | 0        |

29 of the 30 runs with ledgers were trusted, and each of those had its input index. The second load took the store from a local copy, so its time leaves out the 76 MB download. No hosted shadow has run with this loader yet. Reuse stays at zero until the environment and host state gaps in the [shadow gaps](../../foundation/ci-test-reuse-shadow-gaps.md) are closed.

## Restarted shards and unseen children (2026-12-29)

**Restarted shards.** In runs 52160293832 and 52342235542, a bot restarted one shard on the same cloud. `GITHUB_TRIGGERING_ACTOR` was the only variable that G held and that differed from the first attempt. G now leaves it out, and a file that can read it reruns. No restarted shard has run with this G yet.

**Unseen children.** The report of `main` run 52160293832 predicted 761 of 2,449 files reusable. It reran 242 files, with 3,229 seconds of file time, for `unobserved_child`. Each file has one cause here:

| Cause                                                                                  | Files | Seconds |
| -------------------------------------------------------------------------------------- | ----- | ------- |
| A Node child that product code starts with a clean environment, without `NODE_OPTIONS` | 81    | 1,871   |
| Another program, such as `ps`, `chmod`, `sh`, `mkfifo`, `esbuild` or `cargo`           | 98    | 646     |
| More than one of these causes                                                          | 45    | 553     |
| A Node child that inherits the recorder but leaves no complete record                  | 18    | 158     |

The clean environments are behavior under test: the product keeps the caller's variables away from a provider. Most of these files are the knowledge worker tests of `packages/repository-knowledge-runtime` and the supervision tests of `apps/node-runtime`.

**What seeing them would save.** The 204 pull request and landing plans of 2026-12-28 that selected tests were replayed over the closures of `main` run 52376030216, which had 2,543 files. A file counts as reusable when no path that the plan's change touched is in its recorded inputs. G counts as equal, so the numbers are upper bounds:

| Share of the selected test time that could be reused | 160 pull requests: mean, median | 44 landings: mean, median |
| ---------------------------------------------------- | ------------------------------- | ------------------------- |
| Closures complete today                              | 13%, 10%                        | 5%, 3%                    |
| Also Node children with a clean environment          | 21%, 10%                        | 7%, 3%                    |
| Also every other unseen child                        | 25%, 11%                        | 8%, 4%                    |
| Every closure complete                               | 41%, 18%                        | 14%, 8%                   |

The median pull request gains nothing from seeing the clean Node children, because its change is an input of most of the expensive files. The unseen children therefore stay as they are until reuse is close to being turned on. The way to see them is known: the recorder would add its own variables to a Node child's environment and remove them in the child before any other code runs, so the child still sees a clean environment. This is not built.
