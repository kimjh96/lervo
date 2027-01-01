# ADR-0990: Prepare only what an edit changed

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md), [ADR-0839](0839-keep-a-querys-concept-and-publication-reads-across-edits.md)
Amends: [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md) (what impact analysis takes)
Amends: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) (a stopped preparation kept the readings it finished)
Amended by: [ADR-1042](1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md) (the kept index is held by group, and an edit hashes only its own groups), [ADR-1163](1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (an inspection follows a kept scan too), [ADR-1185](following/1185-follow-the-files-that-came-and-went-in-a-query.md) (files that came, went, or were renamed are patched too), [ADR-1209](following/1209-follow-stored-knowledge-that-moved-in-a-query.md) (stored knowledge and the decision taxonomy that moved are followed, and a corpus made of files just written is kept)
Related: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md), [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md), [ADR-0988](0988-search-a-stored-inverted-index.md)

## Context

ADR-0837 reuses a query's prepared corpus while everything it was read from holds. One edited file, or one commit, makes that check fail, and the preparation that follows scans the repository again: it reads every source-units shard, builds every source and unit, checks them, hashes them into the snapshot ids, and judges every document. ADR-0837 accepted that cost until edits prepare only what they touched, and ADR-0839 removed the part that decoded every concept.

Agents edit between queries, so this is the usual query and not the rare one. With ADR-0988 it still took about three times the CPU time of a query on an unchanged repository.

## Decision

### The check says what moved, not only that something did

`packages/repository-knowledge/src/scan-fingerprint.ts` already observes every input of a scan. It now returns the files whose bytes a stamp no longer vouches for, and the earlier and present revision. When any other input moved, it returns nothing: a listing, an ignore rule, a nested repository, a skill package, or a document's lineage decides which paths a scan reads or what they mean, so the repository is scanned in full. The decision taxonomy only orders what a scan reads, so a query follows it ([ADR-1209](following/1209-follow-stored-knowledge-that-moved-in-a-query.md)).

### A kept index holds what a scan's identities are made of

A new cache, `scan-index`, is stored beside the corpus. `packages/repository-knowledge/src/kept-scan-index.ts` owns it. It holds each source as JSON, each unit's id, version, and kind, and the source each unit belongs to, as byte columns in the scan's order, one entry per group of sources ([ADR-1042](1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md)). Replacing a source reads and hashes only its group, which gives the snapshot id a full scan would give.

It names the snapshot it was made from. An index of another snapshot is not used.

### The kept corpus is patched

`packages/repository-knowledge/src/edited-scan-sources.ts` reads only the edited files, with the checks a scan makes, and extracts their units. `packages/repository-knowledge/src/patched-corpus.ts` then makes the corpus from them:

- An edited publication is read and judged again. A document no concept file registers gets a new concept from its new bytes.
- Impact analysis judges stored concepts against the replaced units, as before.
- For every other entry the kept freshness holds unless the entry cites a unit version that left or joined with the edit. A current entry cited only versions the scan held, so it changes only when one of them left. An entry that was not current changes only when a version it cites joined.
- The corpus, its witness, and the index are stored for the next query. A file edited less than two seconds before the query stores none of them, as before, and the next query patches the older corpus with every file edited since.

Full preparation and the patch share the code that reads a walked file (`packages/repository-knowledge/src/walked-file-source.ts`), makes the revision a source (`packages/repository-knowledge/src/git-revision-source.ts`), derives a document's concept, judges an entry (`packages/repository-knowledge/src/prepared-entry.ts`), and refuses a wrong move binding (`packages/repository-knowledge/src/moved-source-bindings.ts`). `packages/repository-knowledge/src/impact.ts` takes the units it looks up and no longer the whole scan.

### When the patch cannot be exact, the repository is scanned in full

This is so when a path that came is one that decides more than its own source, as [ADR-1185](following/1185-follow-the-files-that-came-and-went-in-a-query.md) names them; when an edited file was or becomes anything other than ordinary included text; when it changed between its stat and its read; when the text no longer fits the budget; when the earlier scan released a source's text for the budget; and when no revision can be observed. A coded failure while patching also leads to the full scan, which meets the same failure and reports it.

### A stopped patch keeps the files it finished

The number of edited files does not decide between a patch and a scan. Until 2026-12-27 a patch kept nothing it read when a deadline passed, so more than 100 edited files led to a full scan, whose cost follows the repository.

A patch now finishes one file before it starts the next: it checks the deadline, reads the file, checks it, extracts its units, and records the result. `packages/repository-knowledge/src/stopped-patch-readings.ts` owns these records. `packages/repository-knowledge/src/query.ts` stores them as the `patch-readings` cache when the preparation stops, at a deadline or with a failure, also in a stage after the reads. The next patch takes a finished file from there and reads only the others, so a query that is stopped again and again still moves forward, as [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md) decided for scans.

A record is keyed by the file's path and stamp and holds its byte count, its content hash, its source id, and its units' identities. It holds no text. It is used only by the same build, under the same scan inputs, for the same stamp. A file edited less than two seconds before its stat is not recorded, because its stamp does not vouch for its bytes. One entry that does not read drops them all. The records are removed once a corpus is stored.

## What still follows the repository

- The check reads the stat of every file and the listing of every directory.
- The kept corpus is decoded whole, as on an unchanged repository.

The first is kept because leaving it out would trust that no file changed without looking. [ADR-1043](1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) makes the check cheaper and gives the reasons for keeping both. Hashing the snapshot id also passed over every source and unit until [ADR-1042](1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md).

Other loops were made shorter on 2026-12-27 without changing what they decide or any id: a cache shard is compared by its key set instead of a digest of its keys, a cache header is serialized for that comparison only when a shard could be kept, an entry's search key is no longer hashed before the key made from it is, and the search corpus makes each sort key once. [The measurements](../../../../evidence/quality/knowledge-query-after-an-edit.md#shorter-loops) show about 12% fewer instructions at both sizes. They were taken before ADR-1042's groups and include a shorter copy of the scan index that the groups replaced. [Later runs](../../../../evidence/quality/knowledge-query-combined-changes.md) measure both changes together with ADR-1043's check. The cost still grows with the repository.

## Verification

- `packages/repository-knowledge/test/patched-corpus.test.ts` compares the patch with a full preparation without caches after each kind of edit: the hits, freshness, snapshot id, and impact report id must be equal. It also checks each case that must be scanned in full.
- Planted faults, each removing one guard or one comparison, fail at least one of these tests.
- `packages/repository-knowledge/test/kept-scan-index-edits.test.ts` compares an index whose sources were replaced with the index of the scan after the same edit.
- For stopped patches it counts reads: each edited file is read once across queries that stop, 1,000 edited files cause no scan, and records left by another build, other inputs, another schema, an older stamp, or a damaged write are not used.
- [The measurements](../../../../evidence/quality/knowledge-query-after-an-edit.md), with every run in `docs/evidence/quality/knowledge-query-after-an-edit.json`, compare built CLIs before and after at two repository sizes, and after edits of 1, 150, and 1,000 files at one size.

## Limits

- An edited publication is judged from its bytes, which `patch-readings` does not hold, so each attempt reads it again.
- One edited file that the kept scan left out, such as one whose name suggests a secret, leads to a full scan however many ordinary files were edited beside it. The patch looks for such a file, and for every other reason it can know without a read, before it reads any file.
- A file that turns out not to be text, or that changed after its stat, is found only when it is read. The patch has then spent the reads before it, and the full scan follows.
- When storing the readings of a stopped patch fails, those files are read again. The stopped query has no result to name the failure in, so it leaves a record that `lervo application attention` shows ([ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), item 4).
- The patch needs a stored corpus, so the first query of a build scans in full. Until [ADR-1209](following/1209-follow-stored-knowledge-that-moved-in-a-query.md) so did each one after it while a file had been written less than two seconds before.
- A patch does not update the file-reading and source-unit caches, so the next full scan reads every file edited since the last one.
- A patch does not observe the revision again when it ends. A commit made while a query runs is found by the next query.
- The index takes about 9 MB for about 11,000 sources and 206,400 units.
- The built CLI was measured, not the installed one.
