# Relation Web

[ADR-0562](../../decisions/foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md) gives each checkout one relation web. This page defines extractor version 3. The governing index and the link web are answers kept with it (roadmap item 8, slice 1), and freshness reads supersession from its header edges (slice 2). Staleness, freshness references, and reference lint still compute their own relations until later slices move them onto the web.

## State

`.lervo/state/relation-web.sqlite` is private, rebuildable state with mode 0600. Markdown, repository files, workspace manifests, the CLI usage text, and source lineage records stay canonical. Deleting the file loses nothing.

It stores documents (path, content hash, extractor version, observed revision, ADR number, header status, scan role, historical flag, truncation), edges with evidence, tracked files, workspace packages, the CLI command catalog, and lineage facts. For each document it also stores what its file held: the file's stat stamp, the hash of the bytes read at that stamp, and whether the text marks itself historical. The Markdown links of each document, with their lines, are kept too, with the [answers](#the-answers-kept-with-the-web) that follow from all of these. It stores no document text.

A refresh covers every tracked or untracked, not ignored, Markdown file of at most 1 MiB outside `.lervo/`. It reads only a file whose stamp is not the stored one, and takes the stamp again after the read: a file that changed while it was read gets no stored stamp. A listed path with no file behind it, such as a deleted document or a symbolic link that leads nowhere or to itself, is left out. Any other failure to look at a file fails the refresh. The stamp holds the device, inode, mode, size, and the modification and change times in nanoseconds. A file that changed within two seconds of the refresh gets no stored stamp, because a second edit in the same instant can leave the same stat; the next refresh reads it again. A stored stamp counts only while the stored document has the same content hash and the current extractor version, so a store last written by a release that keeps no stamps is safe. A document that is read and has the stored content hash and extractor version keeps its extraction too. The scan role and the archive scope are computed on every refresh, because the document layout can change while the file does not.

The write brings the stored web to the new one in one transaction and writes only the rows that differ: a document whose content hash, extractor version, and observed revision are the stored ones keeps its edges.

A refresh has two ways to the same web.

**From the change.** A recording turn end asks for the web of one change, and the health prefetch and `lervo knowledge lint` for that of no change in particular (`refreshRelationWebOfChange` in `packages/repository-knowledge/src/relation-web-change-refresh.ts`). The stored web carries its basis: the commit and time it was built at, the extractor version, a digest of the document layout, and the paths to look at again. The refresh looks only at these paths, and for a project in a folder of its Git checkout only at those in that folder:

- what `git status` says differs from the commit, untracked files included;
- what `git diff-tree` says differs between the stored commit and this one;
- the paths of the basis: those that differed from the commit at the last refresh, documents and package manifests whose file changed too recently to vouch for what was read, and symbolic links, whose target can change while the link does not.

It reads the stored rows of those paths, writes the rows that differ, and reads back the part of the web that judges the change, in the same transaction. That part is the one a commit reads (below) with what the header declarations of the changed documents reach. The documents whose place in the summary set may have moved are read before and after the write.

**From the whole checkout.** `refreshRelationWeb` lists every file, takes one stat for each document, loads the stored web, computes every role, and compares every stored row. It runs when the change cannot be told or its rows cannot be trusted alone:

- the store has no basis or no answers, or another release or process stored a web since;
- the record folders of the knowledge policy are other ones;
- the extractor version or the document layout is another one;
- a workspace package changed its name or place, or Git no longer has the stored commit;
- more than 1,000 paths have to be looked at;
- no commit exists yet;
- Git moved the checkout while the change was read.

Both ways notice a checkout that moves while they read it. Another process can switch to a branch and back meanwhile: the rows read then belong to two commits, and no later difference names their paths. A refresh therefore takes the stat stamps of Git's `index` and `logs/HEAD` before `git status` and again after its last read. The index alone is not enough: `git status` reads the name of the commit first and compares with `HEAD` later, so a commit that ends in between gets the old name beside the differences from the new one, and `git commit` wrote the index before its hooks ran. Git writes `logs/HEAD` for each commit, reset, and switch. A checkout that keeps no such log is asked for its commit again instead, which misses only a commit that was also taken back meanwhile. When they differ, the refresh from the change stores nothing and the whole one runs. A whole refresh whose checkout moved stores its web without a revision and without a basis, so no reader takes it for the web of the commit and the next refresh is a whole one again.

A changed `.gitignore` needs no whole refresh: `git status` names each file it shows now, and each file it hides was untracked before, so the basis names it. A step that fails while it reads the checkout or writes the store is not tried again as a whole refresh, which needs the same step: the turn end records the change as unchecked with `relation_web_stale` and the error message of the step. Callers that need the whole web still use this way: the health prefetch and `lervo knowledge lint` when the last whole look is an hour old, lifecycle observation, and the declaration check. None of them is the end of a turn.

A full build also repairs what `git status` does not tell: a file marked `assume-unchanged` or `skip-worktree`, bytes that a clean filter or line-ending rule hides, and a change to `.git/info/exclude` or the user's global ignore file. It also repairs files that were moved away and back, with their old times, while a refresh read them: that writes nothing in Git and leaves no difference.

One step of a turn end still follows the size of the checkout: `git status` looks at each file once, because only that finds an edit nobody announced. At 11,064 files it took 61 ms (median of 12, load average 24). The source lineage records are read again as well; this repository has none.

Medians of one whole turn-end freshness check in milliseconds, from the paths a turn wrote to the recorded result. Before is the refresh from the whole checkout. Each version had its own copy of the same checkout and they took turns, 12 pairs at each size, load average 19 to 25. The larger checkouts hold copies of this repository's documents.

| Documents | Code file edited, before | after | Document edited, before | after |
| --------- | ------------------------ | ----- | ----------------------- | ----- |
| 2,210     | 210                      | 65    | 319                     | 85    |
| 4,490     | 318                      | 78    | 338                     | 92    |
| 7,910     | 326                      | 78    | 350                     | 75    |

The two versions gave the same suspicions and notices in all 72 pairs, and the new one was the faster in each. The sizes ran one after another, so compare the two versions within a row; differences between the rows of one version include the load of that minute. These are development measurements; the time in an installed hook is unknown.

The whole refresh reads only the documents that were written, but three of its steps follow the number of files: Git lists them, each document gets one stat, and the stored web is loaded and compared. Those steps find what `git status` does not tell, so the callers above keep them. With nothing changed, one whole refresh took 197 ms at 1,904 documents, 439 ms at 3,808, and 624 ms at 7,618 (one run each, load average about 30, development build).

If the build or the write fails, the previous web stays in place and the refresh reports `relation_web_stale` with the failure message. A store that cannot be opened or has another schema version is deleted and created again.

### The answers kept with the web

Three answers follow from the web, and the store keeps each as rows ([ADR-1069](../../decisions/knowledge/documents/links/1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md)):

| Answer                                                                                                                                            | Tables                                        | What one changed document reaches                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------ |
| Which paths some document governs ([governing index](#governing-index))                                                                           | `governed_paths`                              | The paths it names                                                             |
| Broken links, orphans, and counts ([ADR-0551](../../decisions/knowledge/documents/links/0551-measure-the-document-link-web-deterministically.md)) | `link_documents`, `link_rows`, `broken_links` | The documents it links to                                                      |
| Amendments not named back ([ADR-0880](../../decisions/knowledge/documents/links/0880-count-a-missing-back-link-by-the-planners-own-answer.md))    | `missing_backlinks`                           | The documents it amends, and those that carry its number, with what they amend |

A refresh from the change updates them in the transaction that changes the web (`derivingFromChange` in `packages/repository-knowledge/src/relation-web-derived-rows.ts`). It takes the paths whose rows differ, reads what they reach before the write and after it, and finds the answers of that reach again. A file or directory that appears or goes also reaches the documents that link to it. The rule for each answer is the one function that a whole refresh uses. A whole refresh finds every answer again.

`derivedBasis` in the store's `meta` says what the answers were derived with: the rule version, the record folders, and when every file was last looked at. It counts only beside the build it was stored with, so a store that an earlier release wrote last has no answers, and the next refresh is a whole one. When the knowledge policy does not read, the last known record folders stay in use, and `recordRootsUnread` gives the reason.

`refreshRepositoryLinkWeb` in `packages/repository-knowledge/src/repository-link-web.ts` is the look of the health prefetch. It refreshes through `refreshRelationWebOfCheckout` (`relation-web-checkout-refresh.ts`), which `lervo knowledge lint` and a lifecycle inspection with kept readings ([ADR-1107](../../decisions/knowledge/maintenance/preparation/1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md)) use too: from the change, and from the whole checkout when the last whole look is an hour old, so what `git status` does not tell is found within the hour. A look at an unchanged checkout writes nothing and reads no document. A refresh that fails gives its reason and no count, because the stored counts are those of before the change.

The look does not end at the revision of the repository snapshot that the prefetch took just before. That revision leaves out some folders by name, such as `build` and `vendor`, and does not follow Git's list of files. `apps/cli/test/repository-health-link-web.test.ts` holds these cases.

Medians of one look in milliseconds, as elapsed time and CPU time with that of Git (10 pairs for each case, taking turns with the version before, load average 9 to 11):

| Current documents | Unchanged, before | after    | One document edited, before | after    |
| ----------------- | ----------------- | -------- | --------------------------- | -------- |
| 1,803             | 58 / 104          | 46 / 72  | 263 / 392                   | 56 / 80  |
| 3,608             | 70 / 133          | 50 / 90  | 320 / 550                   | 56 / 94  |
| 7,234             | 110 / 228         | 62 / 121 | 495 / 887                   | 64 / 124 |

The process itself took 34 to 51 ms of CPU time at every size. The rest is `git status`, which follows the number of files. The record gives the conditions and the limits.

### The part one commit reads

The commit gate (ADR-0716 section 3) does not load the web. `readRelationWebNeighborhood` reads, in one snapshot, the changed documents, every document that names a changed path or a directory above it, and, for a removal, what the removed document or package defined and the documents that link those it reached. The answer for the change is the same as the whole web's; a test compares both for every single change and removal of its fixture. Indexes on an edge's source document, target, and origin, and on a document's ADR number, serve these reads. An index a store lacks is added at its next write, and until then the same query scans.

## Nodes and edges

Node identities are `path:<path>` (a file, directory, or document), `adr:<NNNN>`, `package:<name>`, and `command:<words>`. An ADR number resolves to the one document whose `# ADR-NNNN` title or `NNNN-` decision file name carries it. A number that several documents carry resolves to none of them.

Every edge has evidence: extractor version, source document, line, strength, and observed revision. One document declares each edge kind to each target once. A strong mention after a weak one of the same target keeps the strong evidence, both within one reference kind (the shared reference extractor upgrades it in place) and across kinds; that came with extractor version 2, and version 1 kept the first mention. Version 3 reads the `Changes:` and `Contract:` header lines as outgoing `amends` edges ([ADR-0716](../../decisions/knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md)). A change to what a document's text alone decides needs a new version, because an unwritten file is not read again.

| Edge                                                            | Source                                                                                                                                                                    | Strength                          |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `links_to`                                                      | Markdown links and reference definitions                                                                                                                                  | `strong`                          |
| `names_path`                                                    | Inline code paths, path symbols, and fence paths ([ADR-0464](../../decisions/knowledge/documents/0464-report-document-drift-and-historical-documents.md) reference rules) | `strong` or `weak`                |
| `names_package`                                                 | `@lervo/<name>` anywhere                                                                                                                                                  | `strong`                          |
| `names_command`                                                 | `lervo` and up to six command words; resolved to the longest catalog command or a command group                                                                           | `strong` in code, `weak` in prose |
| `names_adr`                                                     | A bare `ADR-NNNN` outside link syntax and outside header declarations                                                                                                     | `weak`                            |
| `amends`, `supersedes`, `supersedes_part`, `part_of`, `related` | The ADR header grammar                                                                                                                                                    | `header`                          |
| `moved_to`, `merged_into`, `retired`                            | Document move lineage and its closures                                                                                                                                    | `lineage`                         |

The ADR header is every line before the first `##` heading, at most 80 lines. Header keys are `Status`, `Supersedes` (targets after `in the named part:` are `supersedes_part`), `Supersedes in part`, `Superseded by`, `Superseded in part by`, `Amends`, `Amended by`, `Part of`, and `Related`, optionally as list items. Targets are Markdown links or bare `ADR-NNNN` numbers. A key line without targets continues through the bulleted list below it. A `Status: superseded by <target>` line declares an incoming `supersedes` edge.

A document has at most 1,024 edges; a document at the bound is marked truncated.

## Governing index

The ADR-0552 Stop check and the ADR-0556 preference read the governing index from the edges of the web. Each current document governs the targets of its `links_to` edges and strong `names_path` edges, Markdown targets excluded, in whatever folder it stands ([ADR-1023](../../decisions/execution/grounding/1023-let-any-current-document-that-names-a-file-govern-it-wherever-it-stands.md)). A path keeps at most 16 documents, the `instructions` and `canonical_documents` first. `governingExclusion` in `packages/repository-knowledge/src/document-governing-index.ts` is the one rule for what is left out:

| Reason       | What it leaves out                                                        |
| ------------ | ------------------------------------------------------------------------- |
| `historical` | A document that is no longer current                                      |
| `roadmap`    | A document in a `roadmap` directory                                       |
| `record`     | A document under a record root that the layout does not declare canonical |
| `skill`      | A portable skill                                                          |
| `path_full`  | A document past the 16 of one path                                        |

The record roots are `documentFreshness.recordRoots` of the knowledge policy and the layout's reserved trees that hold no canon (`repositoryRecordRoots`). For each path, a query's answer shows the exact count of each reason and the first two documents. Other record roots, or another version of this rule, make the next refresh a whole one.

A document at the reference bound is listed as truncated: references are bounded in document order, so a code path after 512 references is not recorded. `readGoverningIndex` in `packages/repository-knowledge/src/governing-store.ts` gives the part of the index for the paths a caller asks about, by the same rule as the whole one, with the number of governed paths at and below each. `governed_paths` serves only those numbers. A store without answers gives no index, and nothing is recorded then. The query preference reads only the nearest level a document names for each named path, so a convention that names `apps/` counts only when nothing nearer is named, and a named Markdown document governs itself (ADR-0852 §8).

## Suspects

`relationSuspectsFor(web, change)` maps changed and deleted paths to the documents that may no longer match the repository. A directory is removed when no tracked file remains below it. Historical and deleted documents are never suspects.

| Reason               | Meaning                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `path_removed`       | A path or directory the document links to, names, or declares in its header no longer exists                            |
| `moved_target`       | Such a removed path has a lineage destination                                                                           |
| `path_changed`       | A non-Markdown path it names strongly changed, or one changed below a directory it names strongly that is not top-level |
| `package_removed`    | The directory of an `@lervo/` package it names was removed                                                              |
| `command_removed`    | A catalog command, or a command group whose every command was removed, left the catalog                                 |
| `target_superseded`  | A document it names is superseded in full by a header declaration that is new in a changed document                     |
| `target_amended`     | A document it names is amended by such a new declaration                                                                |
| `superseded_in_part` | A new declaration supersedes a named part of this document                                                              |
| `amended`            | A new declaration in another changed document amends this document                                                      |

A document superseded in full by a new declaration is listed under `superseded`, because it becomes historical.

## Document lifecycle

Every document in the web has one lifecycle state ([ADR-0562](../../decisions/foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md) section 2):

| State                  | Meaning                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `current`              | Assessed at `assessedRevision`, and nothing it names changed since                               |
| `suspect`              | At least one reason is open; `assessedRevision` stays at the last revision it was known to match |
| `refreshed`            | A `verified_no_change` freshness assessment of its current bytes still matches HEAD              |
| `superseded`           | Its header `Status:` is `superseded`                                                             |
| `partially_superseded` | Another document supersedes a named part; the rest stays current                                 |
| `archived`             | Another historical marker: archive scope, front matter, or banner                                |
| `retired`              | A reviewed lineage record retired its path                                                       |

A suspect's reasons are the suspect reasons above plus `cadence_due` (the sweep has not reached it) and `superseded_undeclared` (another document supersedes it in full, but its own header does not say so). Each reason is settled in one of four ways:

- `deterministic`, with no edit and no provider call:
  - the changed lines of a changed path contain no code name the document mentions;
  - an amendment of a target it names;
  - a lineage move of a removed target;
  - a supersession it already names;
  - a removal that every line naming the removed part already records.
- `mechanical`: a missing reverse header line (`Amended by`, `Superseded in part by`, or a superseded status). This is a deterministic edit, never a provider call. [ADR-0631](../../decisions/knowledge/documents/links/0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md) writes the `Amended by` and `Superseded in part by` lines through the freshness apply path, into specifications as well ([ADR-0805](../../decisions/knowledge/documents/links/0805-write-reverse-header-lines-into-amended-specifications.md)); a superseded status changes the owner's line, so it stays for a person.
- `provider`: the remainder, which goes to the freshness path of ADR-0463 and ADR-0561.
- `cadence`: the document is waiting for the sweep.

The sweep reaches at least 16 documents per UTC day, and enough to reach every document within 14 days. Documents that name code go first, then canonical documents, then by path. A never-assessed document is evaluated from its own last commit. A recorded one is evaluated from its assessed revision, with one diff per baseline group. A document whose provider reason is open keeps its baseline. Its reasons are reused until a later change reaches it.

### Record and failure

`.lervo/state/knowledge/document-lifecycle.json` (mode 0600) holds the only lifecycle state the web cannot rebuild:

- per document: its content hash, assessed revision, evaluation time, and up to 32 open provider reasons;
- the day's sweep count;
- the fence;
- the last summary.

It holds at most 4,096 documents, the first by path. A document past that bound is never swept, so it stays unassessed instead of being counted as swept. A write that would exceed 4 MiB drops the cached reasons first, because without them a document is evaluated again from its own baseline. A record still too large is refused, so a record never reads back as empty. A missing or malformed record reads as empty, and each document then falls back to its own last commit; an invalid entry is dropped alone.

A baseline that Git cannot diff, such as a rewritten commit, makes the document `suspect` with the evaluation unknown. Its entry is dropped, so the sweep evaluates it again from its last commit.

### When it runs (shadow)

The lifecycle runs in shadow, only in the two callers that record the staleness reading: the knowledge currency pass and the freshness observation. Read-only lint never evaluates it.

**Fence.** The fence is the recorded staleness coordinate: HEAD, the scan's document hashes, the UTC day, coverage, and assessments. A recording call whose coordinate equals the record's fence does nothing, so an unchanged repository builds the web at most once per day.

**Per-call budget.** A call that runs starts at most 32 diff groups, and none after 20 seconds. Each Git call is bounded at 20 seconds.

- A document whose group does not fit is deferred. A swept one is not counted as swept, and a recorded one keeps its assessment.
- The fence stays open until a call completes without deferring, so the next recording call continues.
- A failure leaves the shadow reading missing and changes nothing else.

**Writes.** The web is written with its `lifecycle` table, then the record with its fence and summary.

The staleness findings that lint, freshness and health act on still come from the ADR-0023 connected-path evaluator. Repository health reads the recorded summary and never evaluates the lifecycle. When the summary was recorded at the current HEAD, health adds `freshness.lifecycle` to its projection: counts per state, suspects by what settles them, and cadence coverage. Its text line is unchanged.

Switching the findings to the lifecycle is roadmap item 8, after the shadow counts are measured on installed hosts. That switch also replaces the ADR-0023 review interval (`reviewIntervalDays`, ADR-0464), so it needs its own decision. No new event is recorded, and the lifecycle itself changes no repository bytes. The freshness cycle reads the stored web to write reverse header lines (ADR-0631).

## Inspection

`lervo knowledge web stats [--json]` refreshes the web and prints its counts by node kind, edge kind, and strength. `lervo knowledge web suspects --since <revision> [--json]` refreshes the web and lists the suspects of the change from the revision to the worktree. Renames count as a deletion and an addition, untracked files count as added, and a deleted workspace manifest keeps its package name. It does not compare command removals, because the catalog at the revision is unknown. Both commands change no repository bytes and exit with status 1 when the web is stale.

## Acceptance replay

`packages/repository-knowledge/test/relation-web-replay.test.ts` replays the ADR-0560 merge on main (pull request 286, both sides of `a9c25602`). The fixture lists 87 documents that still named a removed package, command, or path, found by an oracle independent of the web and reviewed line by line. The web marks all 87 as suspect with a removal reason. In CI, where the history is complete, a missing replay revision fails the test instead of skipping it. At least 90 percent of its suspects are confirmed by the oracle or were edited by the removal itself; the rest name a fully superseded decision.
