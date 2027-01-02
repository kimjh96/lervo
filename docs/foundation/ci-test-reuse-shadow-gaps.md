# CI test reuse shadow gaps

Status: `active`
As of: 2027-01-02

These are the known gaps of the recorder and the [shadow comparison](ci-test-reuse-shadow.md) of [ADR-0565](../decisions/operations/services/0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md). A gap that can hide a changed input must close before Stage 3 enables reuse.

## Inputs that can still go unseen

- **Timestamps.** Modification and access times are not digested, and the recorder cannot see which fields of a `Stats` object a test reads without wrapping it. A test that asserts on a repository file's time can be predicted reusable.
- **Writers outside the repository.** A child without a record of its own, started outside the repository, is assumed to write only there. A compared shard finds what it wrote in the repository anyway ([ADR-1031](../decisions/operations/services/test-reuse/1031-compare-the-shards-tree-instead-of-distrusting-every-unseen-writer.md)); a salvaged shard, which no reader reuses, does not.
- **Temporary files.** Reads under temporary directories are not inputs, because tests create their own. A file that reads a temporary path another file of its shard wrote, or one a setup step left, such as the workflow event file, is not detected. A run that records functions gives each test file a temporary directory of its own ([ADR-1227](../decisions/operations/services/test-reuse/1227-end-a-proof-when-what-made-its-input-was-not-seen.md)); other runs share one.
- **Environment by computed name.** A process that reads a run-unique variable through a computed name, or by iterating `process.env`, is not found by the name scan.
- **Unhooked readers.** Node's internal readers that bypass the public `fs` functions, such as the module resolver's existence checks and `package.json` reader, are covered only through resolution neighbourhoods and package scopes. Reads by the main Vitest process, including Vite's resolution, belong to no file.
- **SQLite and other bindings.** SQLite database paths are not observed. Replacing `DatabaseSync` would change its identity, and loading `node:sqlite` early would print its experimental warning in every process. A process that loaded it gets the note `sqlite_unobserved`. No database file is tracked in the repository.
- **Spool timing.** Existence and listings are read when the record is spooled. A worker killed within a second of its file's last hook loses what it observed after that hook. A thread that is ended from outside, by `Worker#terminate()` or with its process, keeps a journal, as every child does, so it loses nothing ([ADR-1229](../decisions/operations/services/test-reuse/1229-see-the-node-children-that-a-test-starts-with-a-clean-environment.md)). One that has no recorder counts as an unseen child.
- **Real clock.** `performance.now()`, `process.hrtime()`, `Date()` called as a function and `dgram` are not observed, and clock reads are counted without making a file uncacheable. A result that depends on the date can be predicted reusable for 24 hours. The daily audit still reuses nothing.

## Recorder side effects

- `process.emit` becomes an own property of `process`, so `Object.hasOwn(process, "emit")` is true and `process.emit` no longer equals `EventEmitter.prototype.emit`. Listeners run with one recorder frame below them.
- Hooks still call built-in prototype methods, such as `String.prototype.startsWith`, `Set.prototype.has` or `Dirent.prototype.isFile`, at call time. A program that replaces those methods can observe the recorder.
- Each wrapped synchronous call adds one recorder frame to stacks captured inside it. The limit rises by one during the call, so the caller's frames still fit, and is restored only if the call left it unchanged. A synchronous callback inside it, such as an `fs.cpSync` filter, reads a limit one higher. `Function.prototype.toString` of a wrapped function or of `Date` prints `function () { [native code] }`. On 2026-11-14, no test asserted on stacks, limits or that source text.
- Garbage collection timing changes, because the preload allocates. In CI, three test children lost an SQLite lock or transaction held only through an unreferenced object. They now keep the holder referenced, and a transparency row checks that only an unreferenced lock is released.
- A record holds at most 50,000 paths per kind and 2,000 child entries. Children without a record of their own, such as Git or a child started without the recorder, collapse into one counted entry per identical command.

## Costs of failing closed

- **Unseen writers.** Only a shard whose trees were not compared still marks every later file for them ([ADR-1031](../decisions/operations/services/test-reuse/1031-compare-the-shards-tree-instead-of-distrusting-every-unseen-writer.md)). A compared shard marks the files whose own paths changed, including a file that wrote them itself.
- **Host state.** Every test process looked for the pnpm and Rust folders of the home until [ADR-1031](../decisions/operations/services/test-reuse/1031-compare-the-shards-tree-instead-of-distrusting-every-unseen-writer.md), so no closure in five `main` runs of 2026-12-26 was complete. A shard now looks once. How many closures are complete in a full run since then is not measured yet.
- **Shells and system tools.** No recorder runs in them, so each makes its test file `unobserved_child`. Node children with a clean environment were the largest cause until [ADR-1229](../decisions/operations/services/test-reuse/1229-see-the-node-children-that-a-test-starts-with-a-clean-environment.md).
- **Short-lived recorded children.** A child that inherited the recorder but was killed before the recorder ran has no record and counts as unseen.
- **Strict G.** In run 43619547245, shards 1 and 4 ran on runner image build `20261111.370.1` and shards 2 and 3 on `20261111.127.1` of the same release. Such files rerun as `toolchain_changed` (`platform`). Dropping the build number needs evidence that both builds install the same tools.
- **Run-unique environment.** A variable that changes on every run and is not excluded makes every file `toolchain_changed` (`environment`). [ADR-1030](../decisions/operations/services/test-reuse/1030-let-main-runs-with-the-same-tools-share-a-toolchain-digest.md) removed the five that did so in 2026-12. `GITHUB_TRIGGERING_ACTOR`, which differs when a bot restarts a shard, followed on 2026-12-29. The names in G's components show which variables exist.
- **Two clouds.** `HCA_CLOUD_PROVIDER` and `SGX_AESM_ADDR` name the cloud a runner is on and stay in G, so a shard never reuses a result from the other cloud. In five `main` runs of 2026-12-26, 3 of 30 shards ran on the second one.
- **Shard writes.** Overlap is by path containment and ignores order, so a write anywhere below a listed directory, or by any other process to the repository root, reruns the file.
- **History.** A run that fails to load stops all reuse until a later shadow of the same event and branch reads it. A run that ran tests without a ledger stops it for 30 hours. A rerun attempt overwrites its shard's ledger, so an earlier attempt's failure is lost as revocation evidence. A run cancelled before its shadow job publishes no index, so its results are never reused.
- **Stage 3.** The predictor takes each file's G from the current run's ledger. Stage 3 must compute G in the shard before it decides. The estimated shard duration keeps the current placement and two workers.
