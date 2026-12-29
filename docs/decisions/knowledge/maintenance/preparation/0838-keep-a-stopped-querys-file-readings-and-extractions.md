# ADR-0838: Keep a stopped query's file readings and extractions

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md) (a stopped or failed preparation stores its finished file readings and extractions), [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md), [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md)
Amended by: [ADR-0990](0990-prepare-only-what-an-edit-changed.md)
Related: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md)

## Context

A knowledge query stores its `file-reads` and `source-units` caches only after every preparation stage has finished. Preparation checks its signal between stages (`pli_c34ea3f5`), and that check comes before the store. So when the retrieval deadline passes during impact analysis, stored concepts, publication reads, or ranker preparation, the query throws away every file it read and every unit it extracted.

On a cold clone under load the scan alone can take most of the 30 s budget. The next query then starts cold again, reads the same files, and is rejected at the same place. This repeats until one query happens to finish inside the budget. Bora found the gap while reviewing #1829 (`pli_1bf84f2f`).

ADR-0829 and ADR-0831 both say that a failed scan or preparation writes nothing. The rule kept a half-finished attempt from pruning entries it never reached, because each cache's snapshot holds only what the last attempt visited (ADR-0829 decision 5).

## Decision

1. The two per-file caches are stored as soon as the scan ends, before impact analysis. A deadline that passes in a later stage no longer discards them. The per-concept and ranker caches, the corpus, and its witness are still stored only by a preparation that completes, in the ADR-0837 order: the caches the corpus was prepared with come before the corpus.
2. When the scan itself fails or is abandoned, each cache stores what the scan finished, and the scan then fails with its own error. `RepositoryFileReadCache.abandonedSnapshot()` keeps every loaded reading and adds the ones this attempt made, one per path; when a path has both, the new one wins. A reading forgotten because its bytes no longer matched its hash is left out. `SourceUnitCache.abandonedSnapshot()` keeps every loaded extraction and adds the complete ones this attempt made. Its keys name a source's path and bytes, so an entry is only ever reused for the same bytes.
3. A stopped attempt prunes nothing. Pruning stays with a completed scan's `snapshot()`, because only a completed scan knows which paths are gone. A stopped attempt that recorded nothing new writes nothing.
4. A write that fails is reported in `unstoredPreparationCaches` when the preparation completes. A preparation that is stopped has no result, and the preparation host (`packages/repository-context/src/context-preparation-host.ts`) gives up on a result once its last waiter has left. So the stopped preparation leaves a record of each cache it tried and failed to store: the cache, the same code and cause a result would name, and when it was stopped.
   - The record is `.lervo/state/knowledge/stopped-preparation/<cache>.json`, one per cache, and the latest stop replaces it. It is beside the caches' `indexes` folder and not in it, because that folder may be what is broken. It holds no text of the repository.
   - This covers a stopped scan, a stopped patch (item 5), a completed scan whose later stage is stopped, and a lint that keeps its caches ([ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md)) and fails after its scan.
   - A stopped preparation that stores a cache removes that cache's record. A query that completes removes every record, and a lint that completes removes those of `file-reads` and `source-units`: from then on their results name what they could not store.
   - `lervo application attention` shows each record, and it shows a record or folder that does not read as unread, never as none.
   - When the record itself cannot be written, the process emits a warning that names the cache and both codes. A caller that drops its standard error loses that warning; nothing else is left to write to.

   `packages/repository-knowledge/src/stopped-preparation.ts` writes, removes, and reads the records, and `apps/cli/src/stopped-preparation-attention.ts` shows them. Before `pli_f45bb940` the failure was dropped, on the ground that the next preparation that completes would report it. When every query is stopped, none does.

5. A patch of the kept corpus ([ADR-0990](0990-prepare-only-what-an-edit-changed.md)) is not a scan. When it stops, it keeps the files it finished in its own cache, `patch-readings`, and the next patch takes them from there.

A stopped query stores its scan caches before its preparation settles. The process therefore takes longer from printing the rejection to exiting, by up to the time those writes take. The store rewrites only the shards whose keys changed (ADR-0831). In the runs measured for `pli_3f6f`, a rejected query exited less than 0.3 s after printing. The added time on the installed build is unknown until a release carries this decision. It is accepted because every query after the first one no longer pays again for the same reads and extractions.

## Verification

- `packages/repository-knowledge/test/query-preparation-keeps-scan.test.ts` runs the real preparation twice. When the deadline passes after the scan's second file read, the next query reads none of those two files again. When it passes during impact analysis, the next query reads no file, reads no deferred text, and extracts no unit. When the third extraction fails, the next query extracts neither of the first two sources again and reads no file. Two more cases start from a completed query and then change some files and add one, so that the next query scans, so the stored caches hold entries the stopped attempt never reaches: when the deadline passes after the first file read, or when the first extraction fails, the next query reads and extracts only the changed and added files.
- `packages/repository-knowledge/test/file-read-cache.test.ts` shows that an abandoned snapshot is empty when every reading was reused, keeps a path the attempt did not reach with one reading per path, and leaves out a reading the attempt forgot before it stopped.
- `packages/repository-knowledge/test/source-unit-cache.test.ts` shows that an abandoned snapshot is empty when nothing was extracted, and that it keeps loaded and new extractions so that the next scan extracts nothing.
- `packages/repository-knowledge/test/query-preparation-abort.test.ts` now checks the caches on disk. A query that stops after its scan leaves only `file-reads` and `source-units`, and a query that stops before its scan leaves none. Before this decision the test spied on a function the store no longer calls, so its checks passed whatever was written.
- `packages/repository-knowledge/test/stopped-preparation.test.ts` makes a cache's write fail and stops the real preparation: during a patch, during a scan, after a scan, and in a lint after its scan. Each leaves the record, and with the recording taken out 8 of its 11 tests fail. It also shows which completed run removes which record, that a broken `indexes` folder does not hide the failure, that a linked folder is neither written nor emptied, that a record that cannot be written is warned of, and that a record that does not read is named. `apps/cli/test/stopped-preparation-attention.test.ts` shows the records in the attention report.
- Each of these 11 mutations fails a test: not storing on failure; using the pruning snapshot for an abandoned file-read cache; storing the pruning snapshot in place of the abandoned one where the stopped scan writes, once for each cache (found by Orin's review of #1832, when every integration case still started from an empty cache); keeping more than one reading per path; keeping a forgotten reading; never marking a new reading; keeping only this attempt's extractions; never marking a new extraction; storing the scan caches only at the end; and leaving a scan cache's write failure out of `unstoredPreparationCaches`.

The done condition of `pli_1bf84f2f` also needs the installed build: back-to-back cold queries under load, each one reading fewer files than the one before. That is measured once a release carries this decision.
