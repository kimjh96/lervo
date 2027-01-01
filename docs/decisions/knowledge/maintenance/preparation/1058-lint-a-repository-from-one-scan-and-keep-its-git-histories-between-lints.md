# ADR-1058: Lint a repository from one scan and keep its Git histories between lints

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-1038](../cycle-observation/1038-read-the-repository-once-in-one-convergence-discovery-and-name-what-it-waits-for.md) (when the layout check scans for itself)
Amends: [ADR-0706](../../repository/source-intake/0706-share-one-repository-scan-across-a-knowledge-worker-cycle.md) (how long an author history is kept)
Amends: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md) (`lervo knowledge lint` uses the file-reading cache too)
Amends: [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md) (`lervo knowledge lint` takes its units from the source-unit cache too, not only a query)
Amends: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md) (`lervo knowledge lint` no longer extracts every source unit by default)
Amended by: [ADR-1081](1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md) (a lint no longer reads every document's text), [ADR-1206](following/1206-ask-git-only-what-no-earlier-document-check-was-answered.md) (a kept history also holds beside the kept commit)
Amended by: [ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (`lervo terminal status`, a declaration, and the resident use the kept caches too)
Amended by: [ADR-1163](1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (a lint that keeps its readings follows the changes of a kept scan)
Amended by: [ADR-1175](following/1175-judge-only-the-documents-that-changed-for-staleness.md) (a lint also keeps whether each document was stale by these histories)
Related: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md), [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md) (the per-file caches)
Work records: `pli_26cda270`

## Context

`lervo knowledge lint` of the installed 0.107.0 took 88.6 and 86.7 seconds in a checkout of about 11,200 files with 2,224 Markdown documents, at load 19 to 35. Each run read the repository as if no lint had run before, and more than once:

- The command handed no scan to its checks, so the layout check, the normalization inspection and the lint itself each scanned every file. ADR-1038 shared one scan inside a convergence discovery, but let the layout check scan again wherever Lervo had generated a document, which this repository has.
- It read each document's author history and latest change from the whole Git history, although almost no commit since the last lint had touched them.
- It opened every document once more to look for a generated-file marker in text the scan already held.

## Decision

### One lint scans once

The lint hands its scan to every check in it. The scan now names the generated paths it left out (`generatedPathsLeftOut`), and the layout check reads only those, by the scanner's own rules (`packages/repository-knowledge/src/document-layout-snapshot.ts`), because a directory's capacity counts every document. It still scans for itself in two cases: when a left-out document changed or went away after the scan, and when the caller requires complete coverage, because the coverage of a scan that left documents out does not say that they fit the budget too.

Normalization takes the lint's scan only when that scan left out exactly the paths the generation manifests record. Its own reading of the manifests is stricter than the lint's, so a malformed manifest can make the two differ, and then it scans for itself.

Tool ownership judges the text the scan holds. It opens a file only where decoding dropped bytes, such as a byte order mark.

### The command keeps what it read for the next lint and query

`lervo knowledge lint` uses the `file-reads` and `source-units` caches that a query keeps (ADR-0829, ADR-0842). An unchanged file that is no document is not read, and no unchanged file is parsed. An unchanged document's text was still read on every lint here; [ADR-1081](1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md) ends that.

Two caches join them in the same directory, under the same bounds:

| Cache                | Holds                                         | Read again when                                                  |
| -------------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| `author-histories`   | who changed the documents of one group of 256 | a commit since changed a document of the group                   |
| `document-revisions` | each document's latest first-parent change    | only the commits since are read, and they replace what they name |

An uncommitted edit reads neither again, because both are answers about commits. `packages/repository-knowledge/src/lint-git-history.ts` joins them to one lint.

This gives the answer a full read would give. For a commit that left the asked paths as one of its parents has them, Git follows only that parent, and it takes the first such parent. So when the kept commit is on the first-parent line of the new one, and no commit on that line since then changed a path of the group, the group's history is the same (`packages/repository-knowledge/src/first-parent-changes.ts`). When the two commits stand beside each other on one line, the paths that either side changed are read again ([ADR-1206](following/1206-ask-git-only-what-no-earlier-document-check-was-answered.md)). After a switch to an unrelated line, or more than 512 commits, the histories are read whole and kept anew.

### A history that could have been cut while it was read is not kept

In a shallow clone, under a replacement ref, and under a grafts file, a commit's name does not decide its history. There the lint neither uses nor writes a kept history, and the ones kept before hold again once the history is whole.

Asking once is not enough. A `git fetch --depth 1` that ends between the question and the read stores the cut history under the name of a whole commit. In a review of the first version, this happened in 6 of 8 runs of the built command, and the authors of all 300 documents stayed wrong after `git fetch --unshallow`, two more commits and two more lints. So the lint takes a stamp before its first read and again after its last (`packages/repository-knowledge/src/whole-history-stamp.ts`), and stores what the two caches read (`packages/repository-knowledge/src/stored-author-history.ts` and `packages/repository-knowledge/src/stored-document-revisions.ts`) only when both are equal. The stamp exists only where no such cut is present. It is made of the file stamps of the directories in which Git replaces the files that say so: the common Git directory, `refs/replace`, `reftable`, and the directory of the grafts file. Git renames a new file into place there, so a cut that is taken back before the lint ends moves the stamp too.

The lint writes its histories only when both stamps are equal. Otherwise it answers with what it read, leaves the earlier kept histories in place, and names each history it did not write with `preparation_cache_history_moved`. The next lint reads it again. With this, the runs of that review gave no wrong author and no wrong latest change in 8 of 8.

Other changes move the stamp too, such as a commit or an index refresh in the main checkout, or packed refs. They cost one more read and never a wrong answer. In the busy checkout of this repository, the common Git directory changed 3 times in 100 seconds, and `refs/replace` did not change.

The lint asks Git itself for the replacement refs (`git replace --list`), so refs that `GIT_REPLACE_REF_BASE` moves elsewhere count too.

Three limits remain. In each, a cut and its repair within one lint do not move the stamp, so the cut history is kept:

- Both fall within one tick of the first stamp, on a filesystem with a coarse clock.
- The replacement ref is under a base that `GIT_REPLACE_REF_BASE` names. The stamp covers only `refs/replace`.
- Something other than Git writes a loose ref into a folder that already exists below `refs/replace`, and removes it. `git update-ref` moves the stamp there.

### Only a settled repository's readings are kept

A lint that runs inside a knowledge transaction keeps nothing. Neither does the lint at the end of `lervo upgrade --apply`: it also runs in a repository the owner holds, where an upgrade writes nothing ([ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)), and it takes the scan the upgrade already made ([ADR-0582](../../../distribution/0582-reuse-one-repository-scan-across-an-upgrade-command.md)). Every other caller of `lintRepositoryKnowledge` reads every file and writes nothing unless it asks for `preparationCache: "reuse"`. A cache that could not be stored is named in `unstoredPreparationCaches` and on its own line of the text output, code first, and the findings are not affected.

## Measurements

The packages were built from source before and after, and the runs alternated on one Mac under its usual load. Every pair gave the same digest of findings. The installed command is not measured yet.

A checkout of this repository, about 11,200 files with 2,224 documents, load 22 to 29:

| Run                    | Wall time      | CPU time       |
| ---------------------- | -------------- | -------------- |
| Before                 | 43.4 s, 36.4 s | 18.1 s, 19.1 s |
| After, first run       | 9.2 s          | 4.4 s          |
| After, nothing changed | 6.1 s, 7.0 s   | 4.0 s, 4.1 s   |

Synthetic repositories, CPU time. Wall time followed the load, which went from 17 to 40:

| Documents | Before           | Nothing changed | One document edited | One commit later |
| --------: | ---------------- | --------------- | ------------------: | ---------------: |
|     2,000 | 3.6 s to 3.9 s   | 2.2 s, 2.4 s    |               2.5 s |            2.5 s |
|     4,000 | 7.1 s to 7.8 s   | 4.4 s, 4.7 s    |               4.5 s |            4.5 s |
|     8,000 | 12.1 s to 12.8 s | 8.0 s, 8.6 s    |               8.4 s |            7.8 s |

The first table and the row of 8,000 were measured before tool ownership took the scan's text. The synthetic repositories have no stored relation web, so there each lint also builds one from every document, which took about 1.2 s of the 8,000. A checkout that has one reads only the documents that moved.

## What still follows the number of documents

An unchanged lint of 8,000 documents still costs almost twice one of 4,000. In a profile of that size, the CPU time went to these steps:

| Step                                                          | CPU time |
| ------------------------------------------------------------- | -------: |
| References of every document                                  |    0.9 s |
| The size split that normalization tries on every document     |    0.7 s |
| `git cat-file --batch-check` for the paths the documents name |    1.0 s |

The rest is spread over reading each text, looking at each file, and judging each finding. The first two depend only on one document's bytes, so they can be kept between lints. [#2703](https://github.com/kimjh96/lervo/pull/2703) moves those derivations into one module and keeps them in memory between resident cycles. Storing them for the command follows on that module, instead of beside it (`pli_c0caea56`).

A document that is added or removed shifts every later group of 256 paths, so those groups' histories are read again.

## Alternatives

- **Leave generated documents out of the layout check.** A directory over its capacity would then pass.
- **Keep one history for each document.** The 512-commit window of tool ownership belongs to a group's paths together, so a history read alone can answer differently.
- **Trust a document's kept findings without reading it.** That needs the derivations above to be stored, and is left to that work.

## Verification

- `packages/repository-knowledge/test/lint-one-scan.test.ts`: one scan with and without kept readings, the same answer after edits, additions, removals and commits, no read of unchanged code, and named caches that could not be stored.
- `packages/repository-knowledge/test/stored-git-history.test.ts`: each kept history against a fresh read, across a commit, a merge, a reset, and another version. For a shallow fetch, a replacement ref, and a grafts file, it cuts the history while it is read, cuts it and takes that back within one lint, and lints under the cut and after it.
- `packages/repository-knowledge/test/document-layout-enforcement.test.ts`: the same evaluation with generated documents left out, and a scan of its own where one moved or completeness is required.
- `packages/repository-knowledge/test/document-tool-ownership.test.ts`: the scan's text and the file give the same ownership.
- `apps/cli/test/knowledge-lint-kept-readings.test.ts` and `apps/cli/test/upgrade-knowledge-materialization-wait.test.ts`: the command keeps its readings, names what it could not store, and keeps nothing inside a transaction.
- `apps/cli/test/upgrade-hold-host-stages.test.ts` and `apps/cli/test/upgrade-knowledge-scan-reuse.test.ts`: an upgrade leaves a held repository as it was, and an apply with nothing to do scans once.

## Rollout

The caches are rebuildable state. `lervo state reset` removes them, and an earlier CLI ignores the two new ones. After installation, time `lervo knowledge lint` twice in the checkout of the first table. Until then the installed gain is unknown.
