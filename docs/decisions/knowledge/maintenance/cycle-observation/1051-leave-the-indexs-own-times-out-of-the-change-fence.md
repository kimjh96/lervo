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

`convergenceRepositoryDigest` in `packages/repository-knowledge-runtime/src/source-fingerprint.ts` owns the fence. The digest of a host that does not own convergence ([ADR-0599](../0599-read-health-history-incrementally-and-fence-non-owners-without-git.md)) is a separate function and stays as it was.

## States, privacy, and failure meaning

No event, state, or code is new. A fingerprint stored by an older CLI differs once from the new one, so each repository runs one more full cycle after the upgrade.

## Alternatives rejected

- **Stop discovery's own command from writing the index.** Any other Git command on the same checkout, such as an editor's, rewrites it in the same way.
- **Refresh the index before the first look.** Observation would write to the checkout it only reads.
- **Hash the content of the index.** The stored file times are part of that content, so it moves in the same case.

## Consequences

- A change of the `assume-unchanged` or `skip-worktree` bit alone no longer moves the fence, because `git status` does not show it. Such a file's later edits were already hidden from status before this decision. The reconciliation that runs at the ceiling interval still observes the repository.
- Discovery's own `git diff` can still take the index lock for a moment. This decision does not change that.

## Verification

- `packages/repository-knowledge-runtime/test/baseline-discovery.test.ts` holds three cases. When a file's times moved and its bytes did not, discovery scans once, both when another Git command writes the new times into the index and when discovery's own `git diff` does. When a change is staged during the scan, discovery scans again.
- Not measured yet on an installed CLI. Count the capture calls of each discovery in the host log before and after the installation, by the same method.
