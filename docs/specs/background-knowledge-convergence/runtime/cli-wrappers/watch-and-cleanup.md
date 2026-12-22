# Watch output and cleanup limits

Watch opens storage and starts the autonomous worker. Cycle callbacks print JSON. Failure callbacks write one line through `knowledgeWorkerFailureLine`:

- The code must match `^[a-z][a-z0-9_]{0,63}$`; otherwise it becomes `knowledge_job_transient_failure`.
- A `RepositoryKnowledgeError`, `KnowledgeConvergenceRuntimeError`, or `RepositorySnapshotError` adds its message in parentheses, limited to 300 characters on one line, with the repository root replaced by `.`.
- Native and provider errors stay code-only. A `RepositorySnapshotError` for `git_ignored_paths_unavailable` says which Git command missed and why: a timeout at Git's own limit or at the snapshot deadline, output over its bound, a process that could not start, an exit code or signal with the stderr byte count, an answer that is neither `true` nor `false` with its byte count, or a root Git itself answered `false` for, which is outside a work tree. A time limit, applied in `packages/orchestrator/src/repository-snapshot-git-run.ts`, only stops Git: an answer Git wrote before the stop is still read, even when Lervo was blocked past the limit, and output that had to be cut counts as a timeout, never as an empty answer. The snapshot's HEAD read (`packages/orchestrator/src/repository-snapshot-git.ts`) follows the same limit: only a root in no repository or a branch Git names without a commit means there is none, and a stopped, killed, or unexpected read, or a HEAD or ref Git cannot read, fails the snapshot with `repository_snapshot_deadline_exceeded` or `repository_snapshot_failed`, so neither a timeout nor a damaged HEAD is recorded as a repository without commits. Git's own stderr text never enters the line.

The line names what failed. `Knowledge convergence failed in <root>` is a cycle or another step of the resident. `Repository health refresh failed in <root>` is the redraw of read-only projections after a cycle or at its age bound: it leaves the cycle's result as it was, and the resident offers it again with backoff ([ADR-0597](../../../../decisions/knowledge/maintenance/0597-keep-idle-and-non-owner-residents-off-the-repository.md)). Count convergence failures by the first text only.

A refresh takes a repository snapshot, so a slow Git fails it at Git's own limits: 10 seconds for the ignored-path listing and 5 seconds for the work-tree probe. The limits stay. On 2026-12-22, at a load average of 24 to 30, the listing took 0.02 to 0.10 seconds at normal scheduling and 0.12 to 2.74 seconds as background work, one run per repository. A longer limit would hold the one refresh in flight for longer without making Git faster, and raising the resident's priority would take the Mac from its owner. What pushed the logged runs past 10 seconds was not reproduced and is unknown.

Every failure line, of a cycle or of a refresh, ends with what the process ran under when it was written: ` [load 24.31, cycles running 2, waiting 5]`. The load is the Mac's one-minute load average. `running` counts the cycles this process has started and not finished, less those waiting for the host's one full-cycle admission, which run no Git; `waiting` counts those. A cycle whose failure is written before it ends counts itself. Work the resident starts outside a cycle is not counted: a refresh at its own deadline or after another process wrote a projection input, a continuity turn at its deadline, after a continuity input changed, or after a cycle ended, and retention. Git of another process is not counted either. A value that could not be read is `unknown`, never 0, and does not hold the line back. The values say what else ran, not what made Git slow; the same values on [completed cycles](../discovery-and-progress/resident-cycle/cycle-cost.md) are what a failure line is compared with.

The line goes to the owner-only worker log and may name a repository-relative path, such as the source that changed during a scan ([ADR-0465](../../../../decisions/knowledge/documents/0465-commit-settled-knowledge-documents-at-batch-boundaries.md)).

After startup, the wrapper waits for SIGINT or SIGTERM. The signal handler removes both registered listeners and resolves the wait. The intended finally cleanup sequence is to await `stop()`, then await `storage.close()`.

Two failure paths limit cleanup:

- `startAutonomousKnowledgeWorker` runs before the cleanup try/finally. A synchronous startup exception leaves opened storage without a closure attempt here.
- In finally, rejection of `stop()` prevents the subsequent `storage.close()` call.

The outer catch reports failure and returns one, with no additional cleanup path.
