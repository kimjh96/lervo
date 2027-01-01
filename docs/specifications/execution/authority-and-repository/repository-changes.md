# Repository Snapshots, Writes, and Verification

## Snapshots and writes

Plans bind state, expected paths, before and desired hashes, and verification. Apply rejects symlinks, escapes, changed targets, unapproved paths, and stale plans.

Every managed-write provider turn receives the exact repository-relative target path and instructions to change only that path, in single-file and multi-file schedules. Write authorization and byte verification remain authoritative.

Snapshots include repository-authored source and tracked generated files. They exclude runtime data and state, dependencies, and conventional generated build or cache directories, including Python `.venv` and `venv` dependency environments at any depth. Excluded environments consume neither the snapshot file-count nor byte budget; limits still apply to included repository files. Snapshots also skip untracked paths that Git ignores through `.gitignore`, `.git/info/exclude`, or `core.excludesFile`, and any nested directory containing a `.git` entry, such as a linked worktree, cloned repository, or submodule checkout. Tracked files stay in the snapshot even when an ignore rule matches them. Outside a Git repository, only the named exclusions apply.

No snapshot counts Git's own entry at the top of a checkout, `.git`, among its files, whether it is a folder or, in a linked worktree, a file that names one. The revision is therefore the same for the same files in a repository and its worktrees. A capture names the entry apart, as `gitEntry`. A managed run, the verification of a run, the verification of an integration candidate, and a background verification compare it before and after in the one checkout they work in, and reject a changed one as the path `.git`: a file that names another folder gives the checkout another Git configuration (`entriesOfCheckout` in `packages/orchestrator/src/repository-snapshot-changes.ts`). A verification compares it with the entry in the capture it was asked to verify, so one that changed after that capture starts no suite (`repository_snapshot_mismatch`). What changes inside a `.git` folder is not compared.

User content changes only through explicit content-bound operations. Managed blocks preserve outside bytes. Generated files may change or be deleted only when recorded generation proves current-hash ownership.

Repository assignments bind role, dependency, acceptance, verification, approval, workstream, and path coordinates. Short atomic leases serialize overlapping scopes. Disjoint root agents and subagents share one lease and handoff contract. Managed execution revalidates lease, provider, role, path, and suite authority before provider creation. Generation-bound expiry permits recovery but never proves former external work stopped.

Assignment interactions have a separate specification. Outcome supervision defines accountable continuation.

## Verification

Suites declare exact commands, working directories, limits, and outcomes. Lervo compares pre- and post-snapshots and rejects unexpected changes. Bounded command output is artifact data, not event content.

## Decisions

- [ADR-0154: Multi-File Managed Provider Turns and Context Reinjection](../../../decisions/execution/providers/0154-multi-file-managed-provider-turns.md)
