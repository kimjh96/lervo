# ADR-1081: Judge an unchanged document from the facts an earlier lint read

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (a lint no longer reads every document's text)
Amends: [ADR-1045](../cycle-observation/1045-keep-what-each-document-came-to-between-convergence-discoveries.md) (a command that runs once now keeps what it read of a document)
Related: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md), [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) (the caches this one joins), [ADR-1069](../../documents/links/1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md) (the refresh of the relation web)
Work records: `pli_c0caea56`, `pli_26cda270`

## Context

ADR-1058 made `lervo knowledge lint` scan once and keep its readings, and named a gap: it still read the text of every document, extracted every document's references, and tried the size split again, although nothing had changed. The cost of a lint therefore followed the number of documents.

Two more reads came to light while the gap was closed. The unconnected-document check opened each candidate for a generated-file marker. It also built a relation web from every document when the checkout had none, and dropped it afterwards.

## Decision

### A document's facts are kept, not its text

A lint asks a fixed set of questions of a document's text. `packages/repository-knowledge/src/document-text-facts.ts` names them all: the hash and size of the decoded text, the historical marker, the references, the references of an entrypoint's user-owned prose, whether it declares itself a continuation source, whether a size split can divide it, whether it carries a generated-file marker, and the hash of what lies outside managed blocks. Reference, staleness, unconnected-document and normalization checks read these facts and no longer the text.

Each fact is a pure function of the path and the bytes. `lervo knowledge lint` keeps them in `document-facts`, a cache beside `file-reads`, under the path and content hash (`packages/repository-knowledge/src/stored-document-facts.ts`). A kept fact therefore equals a computed one, and needs no age. Edited bytes, and the same bytes at another path, are read anew.

The scan asks the cache before it leaves a text unread. A document without kept facts is read inside the scan, with the scan's own checks and retries, so no later step finds a text missing. An invalid entry is read again alone. The version of the cache covers the code that reads the facts, and a test holds a digest of the facts of sample documents beside that version.

The scan's hash also answers for the outputs of normalization records. That holds only for a scan the lint took itself. A scan handed in by a caller can be older than the files, so there the files are read as before.

### The command refreshes the relation web instead of building one to throw away

With kept readings, the lint brings the stored web to the checkout and judges by it. It uses `refreshRelationWebOfCheckout`, which repository health uses too. That function refreshes from what Git says changed, and looks at every file when the last whole look is an hour old (ADR-1069). An uncommitted edit that connects a document now counts at once. Before, a web stored at HEAD answered until the next refresh. If the refresh fails, the lint builds a web from the checkout as before, and names `relation-web` in `unstoredPreparationCaches` with the reason.

The limit of ADR-1069 therefore holds for the lint as well: an edit that Git does not name, such as one to a file marked `assume-unchanged` or `skip-worktree`, can leave the unconnected-document finding out of date for up to an hour.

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

## What still follows the number of documents

The table shows lints within an hour of the last whole look. The first lint after that hour looks at every file; ADR-1069 measured that look at 341 ms for 7,234 documents.

An unchanged lint still costs more in a larger repository. In one profile of 8,000 documents, loading the whole stored relation web took 0.9 s and deciding each walked file about 1.2 s. The Git commands take another 1.4 s. `pli_3b0b2197` takes up the first two.

A portable skill's `SKILL.md` is still read when its contract is resolved, and the instruction bridge check still reads `AGENTS.md` and `CLAUDE.md`. Neither grows with the documents. When the scan's text budget releases a document, that document is read on every lint, and the lint reports partial coverage.

## Alternatives

- **Keep the findings of a document.** A finding also depends on other files: a link breaks when its target goes away. Facts depend on one file only.
- **Store the derivations of ADR-1045.** Its two kinds are asked for one at a time. A scan has to know before it leaves a text unread that nothing will ask for more, so one entry holds all facts of a document.
- **Trust the stored relation web at HEAD.** It leaves out uncommitted edits, and a checkout without a web would stay without one.

## Verification

- `packages/repository-knowledge/test/lint-document-facts.test.ts`: the second lint opens no document, and one after an edit opens only that document. The answers equal those of a lint that reads everything, across an edit, a copy, a changed status, a commit, a removal and a return to earlier bytes. Damaged facts are read again, and a cache or web that could not be stored is named.
- Twenty faults were planted one at a time in the facts, their storage, the scan and their readers. The first run caught 16. The other four were wrong in both compared lints or lay outside the lint, so tests that state the expected value were added: a byte order mark at the edge of the searched bytes, Lervo's blocks in an entrypoint, a source that is not included, and the handoff profile (`document-normalization.test.ts`). With them each of the 20 is caught.

## Rollout

The first lint after an upgrade reads every document once and stores the facts. An earlier CLI ignores the cache. The installed command is not measured yet: time `lervo knowledge lint` twice in the main checkout after installation.
