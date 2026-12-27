# ADR-0990: Prepare only what an edit changed

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md), [ADR-0839](0839-keep-a-querys-concept-and-publication-reads-across-edits.md)
Amends: [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md) (what impact analysis takes)
Amends: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) (a stopped preparation kept the readings it finished)
Related: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md), [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md), [ADR-0988](0988-search-a-stored-inverted-index.md)

## Context

ADR-0837 reuses a query's prepared corpus while everything it was read from holds. One edited file, or one commit, makes that check fail, and the preparation that follows scans the repository again: it reads every source-units shard, builds every source and unit, checks them, hashes them into the snapshot ids, and judges every document. ADR-0837 accepted that cost until edits prepare only what they touched, and ADR-0839 removed the part that decoded every concept.

Agents edit between queries, so this is the usual query and not the rare one. With ADR-0988 it still took about three times the CPU time of a query on an unchanged repository.

## Decision

### The check says what moved, not only that something did

`packages/repository-knowledge/src/scan-fingerprint.ts` already observes every input of a scan. It now returns the files whose bytes a stamp no longer vouches for, and the earlier and present revision. When any other input moved, it returns nothing: a listing, an ignore rule, a nested repository, a skill package, a document's lineage, or the decision taxonomy decides which paths a scan reads or what they mean, so the repository is scanned in full.

### A kept index holds what a scan's identities are made of

A new cache, `scan-index`, is stored beside the corpus. `packages/repository-knowledge/src/kept-scan-index.ts` owns it. It holds each source's canonical JSON, each unit's id and version, the source each unit belongs to, and which sources enter the publication snapshot, as byte columns in the scan's order. It decodes no object per source or unit. Replacing a source copies the columns around it and hashes them, which gives the snapshot id a full scan would give.

It names the snapshot it was made from. An index of another snapshot is not used.

### The kept corpus is patched

`packages/repository-knowledge/src/patched-corpus.ts` reads only the edited files, with the checks a scan makes, and extracts their units. Then:

- An edited publication is read and judged again. A document no concept file registers gets a new concept from its new bytes.
- Impact analysis judges stored concepts against the replaced units, as before.
- For every other entry the kept freshness holds unless the entry cites a unit version that left or joined with the edit. A current entry cited only versions the scan held, so it changes only when one of them left. An entry that was not current changes only when a version it cites joined.
- The corpus, its witness, and the index are stored for the next query. A file edited less than two seconds before the query stores none of them, as before, and the next query patches the older corpus with every file edited since.

Full preparation and the patch share the code that reads a walked file (`packages/repository-knowledge/src/walked-file-source.ts`), makes the revision a source (`packages/repository-knowledge/src/git-revision-source.ts`), derives a document's concept, judges an entry (`packages/repository-knowledge/src/prepared-entry.ts`), and refuses a wrong move binding (`packages/repository-knowledge/src/moved-source-bindings.ts`). `packages/repository-knowledge/src/impact.ts` takes the units it looks up and no longer the whole scan.

### When the patch cannot be exact, the repository is scanned in full

This is so when a file was added, removed, or renamed; when an edited file was or becomes anything other than ordinary included text; when it changed between its stat and its read; when the text no longer fits the budget; when the earlier scan released a source's text for the budget; when more than 100 files were edited; and when no revision can be observed. A coded failure while patching also leads to the full scan, which meets the same failure and reports it.

The limit of 100 files bounds what a stopped patch loses. A patch keeps nothing it read when a deadline passes or an extraction fails, so the next query reads the same files again. Without a limit, a query after a large pull could stop at the same place each time, which is what [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md) ended for scans. Past the limit the full scan runs and keeps what it finished. Reading and extracting one file of this repository took 0.9 ms on average (400 files, warm, load 21), so a stopped patch loses about 0.1 s of such work. Of the last 300 merges to `main`, 95% changed 46 files or fewer, and the largest changed 161. A patch checks the deadline before each file.

## What still follows the repository

- The check reads the stat of every file and the listing of every directory.
- Hashing the snapshot id passes over every source and unit, because the id is defined as a hash over all of them. In a profile of the larger measured repository this took about 13 ms.
- The kept corpus is decoded whole, as on an unchanged repository.

The loops around these were made shorter on 2026-12-27 without changing what they decide or any id: replacing a source copies the runs between the edited sources instead of one piece per source, a cache shard is compared by its key set instead of a digest of its keys, a cache header is serialized for that comparison only when a shard could be kept, an entry's search key is no longer hashed before the key made from it is, and the search corpus makes each sort key once. [The measurements](../../../../evidence/quality/knowledge-query-after-an-edit.md#shorter-loops) show about 12% fewer instructions at both sizes. The cost still grows with the repository.

The first two are kept because leaving them out would change what a snapshot id means or trust that no file changed without looking. `pli_e51f399e` stays open for the rest of a query's cost.

## Verification

- `packages/repository-knowledge/test/patched-corpus.test.ts` compares the patch with a full preparation without caches after each kind of edit: the hits, freshness, snapshot id, and impact report id must be equal. It also checks each case that must be scanned in full.
- Planted faults, each removing one guard or one comparison, fail at least one of these tests.
- `packages/repository-knowledge/test/kept-scan-index.test.ts` compares an index whose sources were replaced with the index of the scan after the same edit.
- [The measurements](../../../../evidence/quality/knowledge-query-after-an-edit.md) compare built CLIs before and after at two repository sizes.

## Limits

- Adding, removing, or renaming a file costs a full scan, and so does editing more than 100 files between two queries.
- The patch needs a stored corpus. The first query of a build scans in full, and so does each one after it until a query runs on files that have been still for two seconds.
- A patch does not update the file-reading and source-unit caches, so the next full scan reads every file edited since the last one.
- A patch does not observe the revision again when it ends. A commit made while a query runs is found by the next query.
- The index takes about 10 to 12 MB on disk for about 10,500 sources and 172,600 units.
- The built CLI was measured, not the installed one.
