# ADR-1165: Name the moment a recorded knowledge lifecycle describes

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0356](0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md) (what an exact match compares), [ADR-0923](0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (which entries count as current, and which undone changes a recording sees), [ADR-0776](0776-read-attentions-knowledge-lifecycle-as-recorded-for-its-revision.md) (which entry attention takes for the present one), [ADR-1107](../../knowledge/maintenance/preparation/1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (when the end of a declared turn inspects again)
Amended by: [ADR-1177](../../knowledge/maintenance/preparation/following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) (a moment names the recorded judgments of the documents too, and the end of a declared turn compares no sources), [ADR-1180](../../knowledge/maintenance/preparation/following/1180-name-all-generated-knowledge-in-a-recorded-lifecycles-moment.md) (the generated knowledge is named by stamps before the inspection, and an entry can end at a date), [ADR-1191](../../knowledge/maintenance/preparation/following/1191-keep-an-inspections-answer-while-only-code-changes.md) (an entry stays current while only code changes)
Related: `pli_e0035224`, `pli_21615df4`

## Context

A recorded knowledge lifecycle counted as current while the repository revision, the generated knowledge, and the CLI version were the ones it was recorded with. An inspection reads two more things, and a change of either left the old answer standing as the present one:

- **The history of HEAD.** Document staleness is judged from the commits after a document's last check. A commit, a reset, or a checkout of the same files moves HEAD and not the revision, which names bytes.
- **Files the revision leaves out.** The snapshot policy skips folders by name, such as `.vercel` and `vendor`. The knowledge policy of a repository decides what a scan reads, and the default one does not exclude `.vercel`.

Nari reproduced both while reviewing #3189. Two commits with one revision gave different answers, and an edited `.vercel/n.md` still got the answer from before the edit.

## Decision

1. An entry names the moment it describes: the revision, the commit HEAD names, and a digest of what a scan reads outside the revision (`apps/cli/src/inspected-moment.ts`). It is current, and an exact read takes it, only when all three are the present ones (`apps/cli/src/terminal-knowledge-lifecycle-cache.ts`). Since ADR-1191 the revision may differ in the bytes of code files that the inspection did not read. The end of a declared turn asks for less, as said below.
2. A capture returns `leftOut`: the paths its policy skipped, without those Git ignores, and the paths inside them that Git ignores (`packages/orchestrator/src/repository-snapshot.ts`). It passes the first on its walk and already holds Git's list, so naming both reads nothing more and starts no process.
3. `packages/repository-knowledge/src/unrevised-scan-inputs.ts` drops the paths the knowledge policy excludes too and walks the rest with the scan's own walk, which skips what Git ignores as the scan does. The digest holds each path and each file's stat stamp, no bytes. When nothing is left, it makes no walk.
4. A digest that cannot be told matches no entry, and nothing is recorded with it. The moment then holds the failure itself instead: an unread policy, a closed folder, and a passed file limit each keep the error a scan would end with. Attention shows that error as why the resident recorded nothing ([ADR-0923](0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md), Failure meaning).
5. A recording (`apps/cli/src/terminal-knowledge-lifecycle-inspection.ts`) compares the digest before and after the inspection as well. A file outside the revision that was written and put back therefore discards the recording, also when only a step read it.
6. A checkout that reads another checkout's entry judges it by its own files. The stamps name files of one checkout, so where it holds such files, that entry is `earlier` for it.
7. The digest of the generated knowledge reads the generation manifest whatever its size. A limit of 512 KiB made that digest unknown once the manifest of this repository had grown to 529,090 bytes, so no inspection was recorded there any more (`pli_5ff4a136f317f2e84d65ced5`). ADR-1180 replaced that digest by one of stamps, which reads no file and has no limit.
8. The revision leaves out the `.git` entry at the top of a checkout, whatever kind of entry it is (`packages/orchestrator/src/repository-snapshot.ts`). The snapshot policy skips folders by name, and in a linked worktree `.git` is a file that names the worktree's Git folder. Hashing that file gave every worktree a revision of its own, so the repository's entry was `earlier` in each of them although the files were the same (`pli_7f1b8437483da0879081301d`). A capture names the entry apart (`gitEntry`, `packages/orchestrator/src/repository-snapshot-contract.ts`), so a run or a verification that must leave its checkout as it found it still rejects a `.git` that changed meanwhile ([repository changes](../../../specifications/execution/authority-and-repository/repository-changes.md)). A first version left it out altogether, and a managed run that pointed the file at another Git folder ended as completed. A second took what the verification itself saw first for the original, so a change between the run's last capture and that one passed. The run now hands its entry to the verification with the revision (`gitEntry` in `packages/orchestrator/src/provider-run-types.ts`).

An entry of an earlier release names no moment. It is shown as `earlier` until the next inspection or recording replaces it. The two fields are optional in schema version 2, so an earlier release still reads the entry after a rollback, by its own rule.

### The end of a declared turn

The `Stop` hook and the settlement worker ask for less: whether the turn they end may end on what it declared. `lervo terminal declare` inspected these files and refused the declaration if a gate was open. They take the gates recorded for the same files, sources, generated knowledge, and CLI version, whichever commit HEAD names (`inspectDeclaredTurnKnowledgeGates` in `apps/cli/src/terminal-knowledge-lifecycle-inspection.ts`). They get no advisories, and the inspection says so by leaving them out. When nothing is recorded for the files, they inspect. A turn may be asked to declare after its last commit; this check never enforced that, because it compares bytes.

A first version of this decision compared HEAD here too. An agent that declared and then committed was inspected again in full, and the turn ended with the open gate `repository_knowledge_ready`. The generated state names a snapshot that holds the commit, so any commit makes it a file to write again, although the knowledge in it is the same.

### Why HEAD is not split off in a report

A commit of the same files can change the staleness advisories, which read history, and the gate above. Keeping two validities in one entry would let a report call one half current. The report has one coverage value for the whole, and it has to be true of all of it. The price is that a commit makes the entry `earlier` although no file changed: a command that needs an exact entry inspects again, and the resident records again by the interval of ADR-0923.

### Alternatives

- Add the skipped files to the revision. Rejected: the revision also names what a turn changed, and build output would enter it.
- Compare contents instead of stamps. Rejected: every read of the entry would read every such file. A stamp only errs toward `earlier`.

## Limits

- Every look lists and stats all scanned files in the skipped folders, also when none changed, so it costs more as those folders grow. This is a known defect, not an accepted cost: `pli_4da6efe6bc8512bc8820d467` holds the work that removes it.
- A folder outside the revision that came and went during a recording, and a file there that only a step read before it went, are still not seen. ADR-0923 lists the undone changes that stay unseen.
- The changed paths of a terminal turn no longer name `.git`. Such a turn is observed and not refused, and the paths come from the files of the revision.
- A managed run in a folder without Git that creates `.git` while it runs is now refused as an unmanaged change. Before item 8 such a run ended as completed.
- A turn in a linked worktree that began under a release before item 8 and ends under one with it compares a list of files that holds `.git` with one that does not, so `.git` counts as changed in that turn. The next turn compares two lists of one release.
- A `.git` that changes after the verification ended is not seen, also in a run whose context is corrected then. That step (`apps/cli/src/managed-run-outcomes.ts`) compares the revision alone, because the result of a run does not name its Git entry. The recorded verification is not wrong: it ran against the entry the run left. A run without a correction does not compare the revision then. It compares only the files that the run changed. A difference there makes that file's outcome unavailable, and fails the run only when the policy requires a passed outcome.

## Failure and privacy

No event or failure code is added. The entry gains a commit hash and a digest, and no path or text.

## Verification

- `apps/cli/test/recorded-lifecycle-moment.test.ts`: with an unchanged revision, an entry is no longer current after HEAD moved, after a file outside the revision was edited, came, or went, and after such a folder came, went, or was moved, and after Git no longer ignored a file there. A folder that Git ignores there, with more files than the limit or closed, stops no recording. An entry stays current while only `node_modules` changes. An entry of an earlier release is `earlier`. A checkout that reads another's entry judges it by its own files. A linked worktree of the same files takes the repository's entry for the present one, whatever judgments the worktree holds, until a judgment comes to the repository or a file of the worktree differs.
- `apps/cli/test/terminal-knowledge-lifecycle-recording.test.ts`: a recording sees such a file written and put back by a step.
- `packages/orchestrator/test/repository-snapshot-left-out.test.ts`: a capture names what its policy skipped, and not what Git ignores. A linked worktree of the same files gets the capture of its repository, also when it starts from hashes that an earlier release kept.
- `packages/orchestrator/test/repository-snapshot-left-out.test.ts` also: a Git file that names another folder, is gone, or became a folder counts as an unmanaged change with an unchanged revision. `managed-provider-run-failures.test.ts` and `workspace-integration.test.ts` beside it, `apps/cli/test/run-verification.test.ts`, and `packages/repository-knowledge-runtime/test/git-kept-snapshot.test.ts` show that each of the four comparisons rejects it. `run-verification.test.ts` also shows that no suite starts when the file changed or went after the run was captured.
- `apps/cli/test/operating-attention-lifecycle-evidence.test.ts`: attention in a linked worktree of the same files shows the repository's entry as the present one, and as `earlier` once a file differs.
- `packages/repository-knowledge/test/unrevised-scan-inputs.test.ts`: a closed folder, a passed file limit, and an unread policy fail differently.
- `apps/cli/test/terminal-stop-after-commit.test.ts`: through the real hooks, a declared turn ends without a scan and without an open gate, also when its work was committed after the declaration.
- In a clone of this repository Orin measured the check of a `Stop` after such a commit at 19.7, 19.3, and 28.2 s with the first version (load 35 to 41), where the build before this decision took 2, 33, and 2 ms. It now takes 5, 6, 19, 50, and 135 ms, with 2 to 3 ms of CPU (load 42). These are source bundles.
- Eleven faults planted one at a time each failed one of these tests. With the policy filter of item 3 taken out they all pass: the walk applies the same policy, so the filter only saves the walk.
- In this checkout and seven repositories of the owner's Mac (65 to 12,583 files, 2026-12-31, load average 48) no scan reads anything outside the revision. Telling that took at most 3.9 ms of CPU, the last of seven looks each, in a source bundle. In a scratch repository whose `.vercel` holds 1,000, 2,000, and 4,000 files that a scan reads, the last look took 24, 61, and 61 ms; one run each, so the numbers show a cost and no slope. The installed release was not measured.
- Naming the ignored paths looks up each folder above an ignored path once, so it does not multiply the ignored paths by the skipped folders. With made-up lists of 50,000 and 300 it took 7 ms of CPU instead of 418 for the first version, which compared every pair, and 17 instead of 874 with 100,000 (medians of 5). In 20,000 random rounds both gave the same lists.
