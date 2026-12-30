# ADR-1152: Ask about a document only after its history was read

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0558](../0558-treat-never-tracked-path-mentions-as-not-removed.md) (how history is read, and what a failed read means)
Related: [ADR-1058](../../../maintenance/preparation/1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (a history cut while it is read is not kept), [ADR-1066](../1066-ask-about-a-document-that-states-a-removed-code-name.md) (kept state and waiting documents), [ADR-0687](../../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (the store view's assembled commit), [ADR-1129](../../../maintenance/admission/1129-begin-a-turn-with-the-step-that-has-waited-longest.md) (when a check gets its turn)

## Context

A path that a document mentions and the tree does not hold is stale evidence only when the repository once held it. ADR-0558 asked Git's history about all such paths in every observation, 128 at a time, with 60 seconds for each call. When a call failed, every path in it counted as removed, and nothing said so.

On 2026-12-30 both checks of this repository ended with no question and no token spent, although 88 documents waited. The documents they had chosen name private state files, such as `.lervo/state/workstreams/current.json`, that no commit ever held. History had not answered, so the files counted as deleted. Their names bar them from evidence, so each question was refused with `changed_path_not_readable`, and the turn of the check was over.

The cause is the cost of the question. It walks the whole history each time: 13,017 commits here, for 350 absent paths. In the background band of a busy Mac, where the resident runs, two of two such reads were cut at 60 seconds and found none of the 316 paths that were never held. In the foreground the slowest call took 16.5 to 16.9 seconds.

## Decision

1. **History is read once, and then only what is new.** An observation keeps every path that the history of a commit ever added, with that commit. The next one reads the commits after it. Which paths the documents name does not matter to what is kept, so a new mention costs no read.
2. **A long read goes on where it ended.** The first read goes along the main line in steps of 200 commits, each with what it merged. Each step is kept when it ends. The read stops when 60 seconds are over.
3. **A path is undecided until history was read to its end.** A path already found was held. Any other may still be found, or never have been there. A document that names an undecided path is not asked about. It is counted, and the observation is incomplete, so an open finding of it is not taken as resolved.
4. **A shallow clone keeps the old answer.** Its history stays cut, so waiting would never end. Every absent path counts as removed, as ADR-0558 decided. Whether the clone is shallow is asked before the read and again before a step is kept, because a fetch can cut the history in between.
5. **The assembled commit is not kept.** A knowledge store view stands on a commit that Lervo makes anew at every move. The kept commit is the repository's own commit below it, and the paths of the assembled commit are read each time.
6. **A rewritten history is read anew.** When the kept commit is not an ancestor of the current one, or Git holds it no more, what was kept says nothing about this history.
7. **A question reads only what it names.** The paths stand in a database under their names, so a check looks up the absent paths that documents name and adds the paths of the new commits. It never reads the kept paths as a whole, and their number has no bound of its own.
8. **An answer holds only for the commit it was read to.** Two processes can read at once, also for different heads. The database gives the paths and the commit it stands at in one answer. When that is not the commit this reading left it at, nothing is decided, and the state is `reading`, so the stage runs again.

`packages/repository-knowledge/src/document-path-history.ts` owns the reading, `packages/repository-knowledge/src/document-path-history-store.ts` what is kept, `packages/repository-knowledge/src/document-freshness-reference-history.ts` what it says of a target, `packages/repository-knowledge/src/document-freshness-open-finding.ts` which documents wait, and `packages/repository-knowledge-runtime/src/freshness-cycle-observation.ts` whether the stage runs again for them.

## States, privacy, and failure meaning

`pathHistory` in the cycle state, and a line of `lervo knowledge freshness status`, show the last cycle's reading:

| Value              | Meaning                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`             | History was read to its end. No document waits.                                                                                                                                             |
| `reading`          | Commits are left to read, or another process moved the kept history. `waitingDocuments` were not asked about, and they keep the stage running.                                              |
| `unavailable`      | History could not be read: `freshness_path_history_unreadable`, with Git's exit code, `git_timed_out`, or the code of the database. `waitingDocuments` as above. The next check asks again. |
| `shallow`          | The clone holds part of the history, so every absent path counts as removed.                                                                                                                |
| none (older state) | The status says that the last cycle did not observe it.                                                                                                                                     |

An unavailable history does not keep the stage running by itself, because repeating it at once would fail the same way.

`.lervo/state/knowledge/freshness-suspicions/path-history.sqlite` holds one commit identifier and the paths. It is private, holds no file text, and can be rebuilt from Git. A damaged file, or one of another version, is made anew. A process adds a step only where the kept history still ends as it read it, so two of them cannot leave a gap.

## Alternatives rejected

- **Give the old question more time.** Each check would still walk the whole history, and the time grows with every commit.
- **Keep the verdict of each absent path.** A path that was never held can be added and removed later, so each verdict still needs the new commits. Keeping the paths of history answers for new mentions too.
- **Keep the paths in one JSON file.** Every check would read and write all of them, and a history past the file's bound would be read from its start each time.
- **Pass over a document whose evidence names a barred file.** The turn would go to another document, but every other path that was never held would still be called removed.

## Consequences

- Measured on this repository on 2026-12-30 in the background band at load 22 to 24, three runs: the first read takes 10 to 20 seconds and keeps 1.6 MB. With 73 new commits the next read takes 0.9 to 1.8 seconds, and with none 0.1 to 0.5. The cost of a check now follows the commits that came since the last one.
- On a copy of this repository's store view, one observation read all of the history and no document waited. The three documents that had been asked about private state files no longer name one as deleted.

- Of 350 absent paths that living documents name here, 316 were never held. Once history is read, none of them counts as removed.
- The first check of a large repository in a new release may ask about fewer documents, because some wait for the first read.

## Limits

- A document that names an absent path is not asked about until the first read is over, also when it has another reason to be asked. Documents that name none are asked meanwhile.
- One step of 200 commits that needs more than 60 seconds is cut each time. The state then stays `unavailable` with `git_timed_out`.
- A path that Git cannot take literally counts as removed, as before.
- `.git/info/grafts` and replace refs are not considered.

## Verification

- `packages/repository-knowledge/test/document-path-history.test.ts`: going on from what was kept, a read cut by time, merged branches, a rewritten history, the assembled commit, a place that cannot be written, damaged files, another process before a step and before the question, and a document that waits. On the earlier code that document was asked about.
- `packages/repository-knowledge/test/document-freshness-reference-history.test.ts`: what counts as held, and a Git failure that decides nothing.
- `packages/repository-knowledge-runtime/test/freshness-removed-names.test.ts`: when the stage runs again.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the status line for each value.
- Not shown yet: that an installed release asks about these documents.
