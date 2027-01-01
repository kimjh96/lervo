# ADR-1195: Judge again only what a commit touched

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1175](1175-judge-only-the-documents-that-changed-for-staleness.md) (what a kept judgment is taken for, and how it is stored)
Amended by: [ADR-1206](1206-ask-git-only-what-no-earlier-document-check-was-answered.md) (a judgment also holds beside the kept commit)
Related: [ADR-1058](../1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md), [ADR-0831](../0831-store-query-preparation-caches-as-keyed-shards.md)
Work record: `pli_8f131f7582b5eb3861dcef13`

## Context

A lint keeps what it judged of each document's staleness (ADR-1175). HEAD was part of the one header of that cache, so any commit made every kept judgment useless. The next lint judged every document again and wrote the whole cache, although a commit is tied to few documents. A new normalization record did the same.

## Decision

A kept judgment is also taken after commits, unless one of them touched what it rests on. `packages/repository-knowledge/src/document-staleness-evaluation.ts` hands over each document with its records and references, and `packages/repository-knowledge/src/kept-staleness-judgments.ts` asks `packages/repository-knowledge/src/first-parent-changes.ts` for every path that the commits since the kept one changed. A document is judged again when one of these is among the paths:

1. the document itself, since that commit is the one that verifies it now;
2. a normalization record that names the document as an output, for the same reason;
3. a path that the document may be connected to, or anything below such a path.

A path counts also when a later commit took its change back, because the commit that verifies a document moved all the same. So does a submodule whose commit moved, also where `.gitmodules` or the Git configuration has Git leave it out of a list of changes, because the folder that holds it is another object.

A judgment is also made again when it holds a finding and the kept commit is the one that verified the document. While that commit is HEAD it is compared with nothing, so a document that it removed is stale by `document_path_missing`. After any later commit the same document is unknown by `document_path_unobserved`.

Every document is judged again when the kept commit shares no first-parent line with HEAD, or lies more than 512 commits back ([ADR-1206](1206-ask-git-only-what-no-earlier-document-check-was-answered.md)). The rules of ADR-1058 on shallow clones, replacement refs, and grafts files hold as before.

### How it is stored

The commit is now the key of one entry, and the header names only the build and what connects any document. The key of a judgment names the document's path, the hash of its text, its normalization records, the side of its review, and the hash of the judgment. That last part is needed because a commit can change the judgment of the same text, and the store does not write an entry again whose key did not change (ADR-0831). A write after a commit then stores the shards of the changed judgments and of the commit, and not all 64. The manifest still replaces the old one last, so the commit and the judgments are always of one write. When the entry with the commit is lost, every document is judged again.

The three readers of kept histories now share one question to Git about the commits since (`packages/repository-knowledge/src/lint-git-history.ts`).

A cache of the earlier shape costs one full judgment. No event or failure code is added, and an entry holds no more than before but the paths of the normalization records.

## Measurements

CPU time in ms of the first lint after one commit, in a process that already holds the scan. The two clones are of this repository at `54510c7811`, with 8,213 files (1,742 Markdown files) and with 14,770 (3,477). Source bundles, each run a new process, three rounds with the builds in turns, load average 56 to 78: medians, with the lowest and highest. Before each commit the same build had linted, so its caches were its own.

| The commit changed | Part           |  Files | Before             | After            |
| ------------------ | -------------- | -----: | ------------------ | ---------------- |
| one code file      | staleness      |  8,213 | 105 (87 to 125)    | 46 (46 to 59)    |
| one code file      | staleness      | 14,770 | 186 (157 to 202)   | 68 (49 to 71)    |
| one document       | staleness      |  8,213 | 93 (88 to 94)      | 39 (29 to 45)    |
| one document       | staleness      | 14,770 | 183 (166 to 211)   | 59 (54 to 64)    |
| one code file      | the whole lint |  8,213 | 820 (656 to 851)   | 644 (636 to 705) |
| one code file      | the whole lint | 14,770 | 910 (870 to 928)   | 788 (702 to 813) |
| one document       | the whole lint |  8,213 | 638 (556 to 746)   | 575 (488 to 757) |
| one document       | the whole lint | 14,770 | 949 (842 to 1,047) | 830 (741 to 842) |

The ranges of the whole lint overlap for the document in the smaller clone, so there no gain is shown. The time of Git's own processes is not counted. The staleness counts and the number of issues were the same from both builds in all 22 comparisons at the same commit.

The time in an installed release is unknown.

## Limits

These are known defects, not accepted costs.

- The staleness part still grows with the repository, by 20 and 22 ms between the two clones, and the whole lint by more. The list of documents is walked once, and each document's references are looked up in the touched paths. `pli_60cdaa13866bfbabaf4ad207` holds the rest of that growth.
- When a commit is tied to any document, the kept history of all documents is read and stored again as one entry (`packages/repository-knowledge/src/stored-document-revisions.ts`). It is under the same record.
- At the time of this decision documents with a review answer were still judged on every lint. [ADR-1197](1197-keep-the-judgment-of-a-reviewed-document-apart-from-its-review.md) ended that.
- A change of the excluded paths, a generated path, or a name at the root still has every document judged again (`pli_60cdaa13866bfbabaf4ad207`).

## Alternatives

- **Compare the trees of the two commits.** It would work between any two commits, but it does not show a change that was taken back, and that one moves the commit that verifies a document.
- **Keep the paths each document is connected to.** The references of each document are already at hand from the kept facts (ADR-1081), so nothing more has to be stored.

## Verification

- `packages/repository-knowledge/test/kept-staleness-judgments.test.ts` compares each answer after a commit with one that judges every document, and counts which documents Git is asked about. Nine kinds of commit are covered: a file that nothing names, a connected file, a file deep in a connected folder, the last file of such a folder, a file that became a folder, a document that another one links to, a change that was taken back, a normalization record, and a merged branch. It also covers a submodule that Git was told to ignore, a document that the kept commit removed, another line of commits, a lost commit entry, and a lint that reads what the one before stored.
- Eleven faults were planted, each removing one of these conditions. Ten fail one of these tests; one of them, a document judged again for a mere link, did so only after its scene was changed. The eleventh takes a cache without its commit entry for one of a commit without a name. It changes no answer, because Git finds no commits since such a one, and every document is judged again.
- Random histories of commits, merges, resets, and reverts over twelve documents gave the same report as a full judgment in 240 of 240 lints. They asked Git about 794 of 2,658 documents. The script is not in the repository.
