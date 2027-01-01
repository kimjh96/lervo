# ADR-1081: Judge an unchanged document from the facts an earlier lint read

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (a lint no longer reads every document's text)
Amends: [ADR-1045](../cycle-observation/1045-keep-what-each-document-came-to-between-convergence-discoveries.md) (a command that runs once now keeps what it read of a document)
Amended by: [ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (a lifecycle inspection keeps and uses the facts and the stored relation web too, and its plans take titles from the facts), [ADR-1173](../cycle-observation/1173-keep-what-a-document-check-read-when-its-turn-ends.md) (the resident's document check stores its derivations; its other work keeps them in memory), [ADR-1188](../cycle-observation/1188-follow-only-what-changed-in-the-residents-discovery.md) (the resident's discovery stores them too)
Related: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md), [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) (the caches this one joins), [ADR-1069](../../documents/links/1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md) (the refresh of the relation web)
Work records: `pli_c0caea56`, `pli_26cda270`, `pli_3b0b2197`

## Context

ADR-1058 made `lervo knowledge lint` scan once and keep its readings, and named a gap: it still read the text of every document, extracted every document's references, and tried the size split again, although nothing had changed. The cost of a lint therefore followed the number of documents.

Two more reads came to light while the gap was closed. The unconnected-document check opened each candidate for a generated-file marker. It also built a relation web from every document when the checkout had none, and dropped it afterwards.

## Decision

### A document's facts are kept, not its text

A lint asks a fixed set of questions of a document's text. `packages/repository-knowledge/src/document-text-facts.ts` names them all: the hash and size of the decoded text, its first heading, the historical marker, the references, the references of an entrypoint's user-owned prose, whether it declares itself a continuation source, whether a size split can divide it, whether it carries a generated-file marker, and the hash of what lies outside managed blocks. Reference, staleness, unconnected-document and normalization checks read these facts and no longer the text.

Each fact is a pure function of the path and the bytes. `lervo knowledge lint` keeps them in `document-facts`, a cache beside `file-reads`, under the path and content hash (`packages/repository-knowledge/src/stored-document-facts.ts`). A kept fact therefore equals a computed one, and needs no age. Edited bytes, and the same bytes at another path, are read anew.

The scan asks the cache before it leaves a text unread. A document without kept facts is read inside the scan, with the scan's own checks and retries, so no later step finds a text missing. An invalid entry is read again alone. The version of the cache covers the code that reads the facts, and a test holds a digest of the facts of sample documents beside that version.

The scan's hash also answers for the outputs of normalization records. That holds only for a scan the lint took itself. A scan handed in by a caller can be older than the files, so there the files are read as before, unless the caller hands in the facts of a scan it has just taken ([ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md)).

### The command refreshes the relation web instead of building one to throw away

With kept readings, the lint brings the stored web to the checkout and judges by it. It uses `refreshRelationWebOfCheckout`, which repository health uses too. That function refreshes from what Git says changed, and looks at every file when the last whole look is an hour old (ADR-1069). An uncommitted edit that connects a document now counts at once. Before, a web stored at HEAD answered until the next refresh. If the refresh fails, the lint builds a web from the checkout as before, and names `relation-web` in `unstoredPreparationCaches` with the reason.

The limit of ADR-1069 therefore holds for the lint as well: an edit that Git does not name, such as one to a file marked `assume-unchanged` or `skip-worktree`, can leave the unconnected-document finding out of date for up to an hour.

### An unchanged lint asks less of each document

- A link whose target the scan lists is not broken, so the lint looks there first. Before, it first asked of every link whether the target is a path Lervo generates, which takes about 40 path expressions.
- A path expression runs only when the path holds the longest literal piece of its pattern. A path without it cannot match. A pattern with a `?` or a NUL character always runs its expression: there `?` means that the character before it may be absent, so no piece is certain.
- The unconnected-document check reads from the store the edges of the living documents only. It loaded every document and edge before. `document-freshness-connection.ts` holds the one rule, for the stored web and for one built in memory.

### Everything else reads as before

A lint without `preparationCache: "reuse"` reads every document, computes only the facts it is asked for, and writes nothing. This includes every lint inside a knowledge transaction and the one at the end of `lervo upgrade --apply`. The resident still keeps its derivations in memory only, because it lives long enough to use them again.

## Privacy and retention

An entry holds a path, hashes, sizes, and the targets and line numbers of a document's references. It holds no other text. The cache follows the rules of its directory: owner-only files, at most 128 MiB, pruned to the documents of the last scan, and removed by `lervo state reset`.

## Measurements

Each version was bundled from source and had its own copy of a synthetic repository whose documents are copies of this repository's. The two took turns, 3 pairs for each row, on one Mac at load 28 to 41. Both copies had a stored relation web. The findings were equal in all 18 pairs. Medians; wall time followed the load, so CPU time is the better comparison:

| Documents | Case                | CPU of the lint | CPU with Git  | Wall time     |
| --------: | ------------------- | --------------- | ------------- | ------------- |
|     2,000 | nothing changed     | 1.74 → 0.94 s   | 2.62 → 1.82 s | 4.0 → 2.2 s   |
|     2,000 | one document edited | 1.90 → 1.09 s   | 2.89 → 2.05 s | 5.0 → 2.7 s   |
|     4,000 | nothing changed     | 3.57 → 1.70 s   | 4.93 → 3.01 s | 16.7 → 7.7 s  |
|     4,000 | one document edited | 3.58 → 1.82 s   | 5.04 → 3.23 s | 15.1 → 10.1 s |
|     8,000 | nothing changed     | 5.78 → 2.53 s   | 7.16 → 3.95 s | 14.7 → 7.7 s  |
|     8,000 | one document edited | 5.63 → 2.64 s   | 7.09 → 4.25 s | 16.9 → 8.2 s  |

The stored facts take 2.2 MB, 4.0 MB and 8.1 MB.

The table compares the version before this decision with its first commit. A second run, 5 pairs for each row, compares the version that kept facts and looked at every file hourly with the one that also asks less of each document. The findings were equal in all 45 pairs. The load was 28 at 2,000 documents, 20 at 4,000 and 47 at 8,000, so compare within a row only:

| Documents | Case                    | CPU of the lint | CPU with Git  | Wall time     |
| --------: | ----------------------- | --------------- | ------------- | ------------- |
|     2,000 | nothing changed         | 0.99 → 0.77 s   | 1.92 → 1.65 s | 3.1 → 2.3 s   |
|     2,000 | one document edited     | 1.12 → 0.93 s   | 1.97 → 1.87 s | 3.3 → 3.3 s   |
|     2,000 | every file is looked at | 1.21 → 0.97 s   | 2.12 → 1.91 s | 4.2 → 2.3 s   |
|     4,000 | nothing changed         | 1.46 → 1.15 s   | 2.77 → 2.47 s | 2.2 → 2.2 s   |
|     4,000 | one document edited     | 1.54 → 1.26 s   | 2.88 → 2.56 s | 2.3 → 2.0 s   |
|     4,000 | every file is looked at | 1.99 → 1.54 s   | 3.40 → 2.87 s | 3.4 → 2.8 s   |
|     8,000 | nothing changed         | 2.66 → 1.83 s   | 4.26 → 3.29 s | 13.9 → 9.5 s  |
|     8,000 | one document edited     | 2.78 → 2.04 s   | 4.25 → 3.56 s | 10.5 → 9.7 s  |
|     8,000 | every file is looked at | 3.47 → 2.59 s   | 5.08 → 4.10 s | 13.8 → 10.6 s |

## What still follows the number of documents

An unchanged lint still costs more in a larger repository, and no single step stands out any more. In one profile of 8,000 documents, normalization took 0.19 s, the source units 0.15 s, the unconnected-document check 0.14 s, and the layout and staleness checks 0.10 s each. Each asks something of every document. Taking the status of every walked file took 0.08 s, which is how a lint notices an edit that nobody reported. Git took about 1.5 s of CPU time beside the lint. The first lint after an hour also looks at every file for the relation web, as the last row of each size shows.

A portable skill's `SKILL.md` is still read when its contract is resolved, and the instruction bridge check still reads `AGENTS.md` and `CLAUDE.md`. Neither grows with the documents. When the scan's text budget releases a document, that document is read on every lint, and the lint reports partial coverage.

## Alternatives

- **Keep the findings of a document.** A finding also depends on other files: a link breaks when its target goes away. Facts depend on one file only.
- **Store the derivations of ADR-1045.** Its two kinds are asked for one at a time. A scan has to know before it leaves a text unread that nothing will ask for more, so one entry holds all facts of a document.
- **Trust the stored relation web at HEAD.** It leaves out uncommitted edits, and a checkout without a web would stay without one.

## Verification

- `packages/repository-knowledge/test/lint-document-facts.test.ts`: the second lint opens no document, and one after an edit opens only that document. The answers equal those of a lint that reads everything, across an edit, a copy, a changed status, a commit, a removal and a return to earlier bytes. Damaged facts are read again, and a cache or web that could not be stored is named.
- Twenty faults were planted one at a time in the facts, their storage, the scan and their readers. The first run caught 16. The other four were wrong in both compared lints or lay outside the lint, so tests that state the expected value were added: a byte order mark at the edge of the searched bytes, Lervo's blocks in an entrypoint, a source that is not included, and the handoff profile (`document-normalization.test.ts`). With them each of the 20 is caught.
- Fourteen faults were planted in the second part: which edges connect, the literal of a path expression, the order of the link checks, the path comparison, and the shared refresh. Each is caught, three of them by tests added after the first run.

## Rollout

The first lint after an upgrade reads every document once and stores the facts. An earlier CLI ignores the cache.

The installed command was timed on 2026-12-29 in one worktree at one commit, with 2,251 documents and 11,513 files. 0.111.2 is the last release without this decision and 0.111.3 the first with it:

| Release | Runs | Wall time, median | Range          | CPU with Git, median | Range          | Load     |
| ------- | ---: | ----------------: | -------------- | -------------------: | -------------- | -------- |
| 0.111.2 |    3 |            38.4 s | 37.1 to 41.6 s |               10.5 s | 10.2 to 11.8 s | 35 to 49 |
| 0.111.3 |    5 |            12.0 s | 8.2 to 12.8 s  |                3.7 s | 3.5 to 4.9 s   | 51 to 55 |

The releases were timed hours apart, not in turns, and 0.111.3 holds other changes too.
