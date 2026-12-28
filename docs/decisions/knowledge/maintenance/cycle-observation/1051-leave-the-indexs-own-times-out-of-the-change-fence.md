# ADR-1051: Leave the index's own times out of the change fence

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0461](../../../operations/services/0461-drive-resident-runtime-service-work-from-changes-not-timers.md) (Decision 1: the change fence held the size and modification time of the Git index)
Related: [ADR-0894](0894-wait-for-git-without-holding-the-other-repositories.md)

## Context

The change fence of ADR-0461 tells whether a repository changed between two looks. It holds the commit, the `git status` output, the metadata of every path that status names, and the size and modification time of the Git index. Discovery compares the fence before and after it observes the repository, and observes again when the two differ.

Git rewrites its index without any change to the repository. When a tracked file is touched and its bytes stay the same, a command that compares files with the index stores the new file times there. Discovery runs such a command itself: `git diff --name-only` against `HEAD` rewrites the index in this case, even with `--no-optional-locks` (measured with Git 2.50.1). The index time moved, the fence differed, and discovery read the whole repository a second time for nothing.

On the installed CLI, 854 discovery cycles were counted in the host log. The capture ran twice or more in 223 of them. How many of the 223 had this cause is not known, because the log does not hold the parts of the fence.

## Decision

**The change fence holds no size and no time of the index.** What the index can say about the repository is already in the other parts: a staged change, a staged deletion, and an intent to add all show in `git status --porcelain=v2`, and a commit shows in the head.

**The fence holds the paths that `git status` does not compare.** They are the entries of `git ls-files -v` with the `skip-worktree` or the `assume-unchanged` bit. `git sparse-checkout set` and `disable` remove and restore files through the first bit, while the status, the head, and the metadata of modified paths stay the same. Without this part, discovery would reuse an observation of files that are gone, for up to 30 minutes.

**The index's own bits are listed again only when the index was written.** Git replaces the index file on every write. While the file is the same, a look uses the answer of the last one. The listing reads every tracked path, so running it on every look would cost more as the repository grows, even when nothing changed. The file's identity decides only whether to list again; it does not enter the fence.

**While the index holds a `skip-worktree` path, every look lists the paths.** In a sparse checkout, Git drops that bit for a file that is in the working tree, and it does so in memory only. A person who puts such a file back with the same content, or removes it again, changes which paths are hidden, and neither the index nor the status shows it. The listing of the index therefore runs with `core.sparseCheckout=false`, which names the bits as the file holds them. Asking Git's usual listing instead would find no hidden path after every file was put back, and would miss the next removal.

`convergenceRepositoryDigest` in `packages/repository-knowledge-runtime/src/source-fingerprint.ts` owns the fence, and `paths-hidden-from-status.ts` beside it owns the listing and its last answer, one per repository and in memory only. The digest of a host that does not own convergence ([ADR-0599](../0599-read-health-history-incrementally-and-fence-non-owners-without-git.md)) is a separate function and stays as it was.

## States, privacy, and failure meaning

No event, stored state, or code is new. When the index file cannot be observed, every look lists the paths. A listing that fails fails the look, as `status` does. A fingerprint stored by an older CLI differs once from the new one, so each repository runs one more full cycle after the upgrade.

## Alternatives rejected

- **Stop discovery's own command from writing the index.** Any other Git command on the same checkout, such as an editor's, rewrites it in the same way.
- **Refresh the index before the first look.** Observation would write to the checkout it only reads.
- **Hash the content of the index.** The stored file times are part of that content, so it moves in the same case.

## Consequences

- A look after the index was written runs one more Git command, or two when the index holds a `skip-worktree` path. Later looks at such a repository run one each. A reviewer measured a median of 14 ms more on a repository of 10,266 files. In every other repository, other looks read one file's metadata instead.
- An edit of a file that already has one of the two bits does not move the fence, except in a sparse checkout, where `status` shows it. It did not before this decision either, unless something else rewrote the index.
- Discovery's own `git diff` can still take the index lock for a moment. This decision does not change that.

## Verification

- `packages/repository-knowledge-runtime/test/baseline-discovery.test.ts` holds six cases. When a file's times moved and its bytes did not, discovery scans once, both when another Git command writes the new times into the index and when discovery's own `git diff` does. When a change is staged during the scan, discovery scans again. When a sparse checkout or an `assume-unchanged` bit is set and then undone, the next discovery scans each time. It also scans each time after a file outside a sparse checkout is put back and removed by hand.
- `packages/repository-knowledge-runtime/test/paths-hidden-from-status.test.ts` holds when the paths are listed: once while the index stays, on every look while it holds a `skip-worktree` path (three kinds of sparse checkout), again after every write, also one during the listing, apart for a linked worktree, and on every look when the index cannot be observed.
- Not measured yet on an installed CLI. Count the capture calls of each discovery in the host log before and after the installation, by the same method.
