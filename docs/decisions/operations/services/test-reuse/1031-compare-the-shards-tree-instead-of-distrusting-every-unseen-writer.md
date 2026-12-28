# ADR-1031: Compare the shard's tree instead of distrusting every unseen writer

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), Stage 2 (what makes a closure `shard_written_input` or `host_state`)
Related: [ADR-1030](1030-let-main-runs-with-the-same-tools-share-a-toolchain-digest.md), [Shadow contract](../../../../foundation/ci-test-reuse-shadow.md), `pli_ca554ad89be6d285e577af8d`

## Context

A result can be reused only when its file's closure is complete. In five passed `main` runs of 2026-12-26, with 2,409 to 2,415 files each, no closure was. Two causes covered almost every file:

- **`host_state`.** The isolation set-up gives each test process a private home. It first looks in the developer's home for the pnpm and Rust folders, so every test file read the host.
- **`shard_written_input`.** A child without a record of its own, such as `ps`, `chmod` or a provider fixture, could have written anything. The first one starts 12 to 287 seconds into a shard and marks every file that ends later. The writes that were seen numbered 0 to 2 per shard and marked no file.

Removing either cause alone leaves at most 4 complete closures in a run. Removing both leaves 1,938 to 1,942.

The gaps document proposed a write model for commands that write only their operands. That is a list of commands that grows with each new one, and a wrong entry hides a write.

## Decision

1. **The ledger compares the repository tree.** The reporter reads the inode and change time of every entry outside `.git` before the first worker starts, and again after the last test. An entry with the same two values was not itself written, replaced or moved. A program can set a modification time, but not a change time. No command is named, and no clock is compared.
2. **A closure is `shard_written_input` when one of its paths changed,** whoever changed it:
   - a directory changes with anything below it;
   - a path that is not there takes the change of its nearest directory, so a file that existed for a while is found;
   - moving a directory changes it and the one that holds it, but nothing inside it. When both changed, everything below may have been replaced for a while and counts as changed;
   - a link is followed to where it leads, through every directory on the way, and one that leads outside the trees counts as changed;
   - a package changes with its files. When a package came or went anywhere, only a key of a store entry that is there, unchanged, and in a directory that was not replaced is still trusted.
3. **Writes the recorder saw still count,** by the containment rule of ADR-0565.
4. **Without a comparison the old rule holds.** A salvaged shard, or one whose tree could not be read, still distrusts every unseen writer. The ledger then says `changedPaths: null`, and the shard's log says why under `ci_test_trees_not_compared`.
5. **A CI shard looks for the tool folders once,** when its configuration loads. The workers inherit the names, so G holds them, and no test process reads the host for them. A run without that configuration still looks in each process.

## Consequences

- **A file's own writes in the repository now mark it too.** The trees do not show who wrote. This costs little, because so few writes happen.
- **Two unrelated changes can look like a move.** A file added to a directory and another added to the directory above it also mark everything below the first. That costs reuse, never a wrong result.
- **A writer started outside the repository is now found.** That gap is closed for shards with a comparison.
- **Each shard reads its tree twice.** 63,679 entries took 1.2 to 1.9 seconds per reading on a Mac.
- **G changes once with this decision,** so no earlier result is reusable after the merge.
- **What remains incomplete** is named by its own reason, such as `unobserved_child` or `git_in_repository`.

## Verification

- `scripts/quality/test/ci-test-ledger-changes.test.mjs`: a file written and restored with its content, mode and times, a file that existed for a while, a removed and a replaced file, a parent and a grandparent replaced for a while, the same on the way through a link, a file added beside others, workspace links, links that lead nowhere, and packages by either key.
- `scripts/quality/test/ci-test-ledger.test.mjs`: the comparison decides instead of an unseen writer, a seen write still counts, a file in a directory that an unseen child replaced and put back is marked, and without a comparison the strict rule holds.
- `scripts/quality/test/ci-test-ledger-reporter.test.mjs`: a real Vitest run writes a compared ledger, and the CI configuration loads as the bundle Vitest makes of it.
- `scripts/quality/test/test-agent-identity-isolation.test.mjs`: a worker does not look again after the shard did.
- One local shard of 30 files with the CI configuration, and 32 unseen writers, had 21 complete closures.
- Not shown yet: the count in a full CI run. It is read from the pull request's own ledgers and from `main` after the merge, under `pli_ca554ad89be6d285e577af8d`.
