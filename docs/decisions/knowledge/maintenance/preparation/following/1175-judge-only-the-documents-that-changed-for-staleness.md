# ADR-1175: Judge only the documents that changed for staleness

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1058](../1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (a lint keeps one more answer about commits)
Amends: [ADR-0464](../../../documents/0464-report-document-drift-and-historical-documents.md) (which lints reuse the recorded staleness projection)
Related: [ADR-1081](../1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md), [ADR-0831](../0831-store-query-preparation-caches-as-keyed-shards.md)
Amended by: [ADR-1197](1197-keep-the-judgment-of-a-reviewed-document-apart-from-its-review.md) (the judgment of a document with a review answer is kept too), [ADR-1206](1206-ask-git-only-what-no-earlier-document-check-was-answered.md) (a judgment also holds beside the kept commit)
Work record: `pli_71e420f284953022379dcb1f`

## Context

A lint judges for each document whether a connected path changed since the document was last verified. The recorded projection of ADR-0464 answers only for one text of every document, so after an edit of one document all were judged again. The judgment also looked up each document by a search through all of them. Of the parts of a lint that were profiled, this one grew most: 168 ms of CPU time in a clone of this repository with 12,454 files, and 526 ms in one with 24,792.

## Decision

A lint that keeps its Git histories also keeps what it judged of each document, in the cache `staleness-judgments` beside them. The next lint judges only the documents that this cache does not answer for. `packages/repository-knowledge/src/kept-staleness-judgments.ts` owns the cache, and `packages/repository-knowledge/src/document-drift-lint.ts` gives it the digest of what the judgments rest on.

A kept judgment is taken only when all of these are the same as when it was made:

| What                                                                                                       | Where it is named      |
| ---------------------------------------------------------------------------------------------------------- | ---------------------- |
| the document's path and the hash of its text                                                               | the entry's key        |
| whether its review interval has elapsed                                                                    | the entry's key        |
| HEAD                                                                                                       | the cache's one header |
| the publication root, the excluded paths, the generated paths, and the names at the root of the repository | the cache's one header |
| the normalization records and the outputs they name                                                        | the cache's one header |
| the build of the code that judges                                                                          | the cache's one header |

When the header differs, every document is judged again. Kept entries of documents that are gone are dropped.

One judgment is never kept: one that inconsistent evidence prevented. At the time of this decision that of a document with a recorded review answer was not kept either, because the answer rests on more than commits. [ADR-1197](1197-keep-the-judgment-of-a-reviewed-document-apart-from-its-review.md) keeps it apart from the answer.

The cache follows the rules of the other two histories in ADR-1058. It is neither used nor written in a shallow clone, under a replacement ref, or under a grafts file. When a stamp of the Git directories moved while the lint read, it is not written, and the lint names it with `preparation_cache_history_moved`. The histories are read up to the commit that was HEAD when the judging began, so a commit made meanwhile does not enter a judgment stored under the earlier one.

The two uses of the recorded projection part here. A lint with kept judgments no longer reads `.lervo/state/knowledge/document-staleness.json`. The background pass still writes it under the same key, for the consumers that read it.

An entry holds the document's repository-relative path, the hash of its text, its status, reason names, revisions, and connected paths. It holds no document text. A cache that is missing, damaged, or of another shape costs a full judgment and changes no answer. No event or failure code is added.

## Measurements

CPU time of the lint in ms, after the scan, in the two clones. Source bundles, each run a new process, medians and ranges. The two builds ran in blocks, not in turns, because a changed bundle starts its caches over.

| Before the lint             |  Files | Before                 | After              | Runs of each | Load      |
| --------------------------- | -----: | ---------------------- | ------------------ | -----------: | --------- |
| one code file edited        | 12,454 | 512 (504 to 553)       | 344 (333 to 350)   |            4 | about 35  |
| one code file edited        | 24,792 | 1,011 (905 to 1,026)   | 482 (451 to 496)   |            4 | about 35  |
| one document edited         | 12,454 | 552 (543 to 571)       | 370 (362 to 379)   |            3 | about 35  |
| one document edited         | 24,792 | 1,052 (1,040 to 1,053) | 476 (474 to 483)   |            3 | about 35  |
| one code file edited, again | 12,454 | 636 (602 to 643)       | 358 (356 to 388)   |            3 | 51 to 140 |
| one code file edited, again | 24,792 | 1,019 (998 to 1,041)   | 470 (429 to 482)   |            3 | 51 to 140 |
| a commit                    | 12,454 | 604 (592 to 627)       | 508 (508 to 532)   |            3 | 51 to 140 |
| a commit                    | 24,792 | 1,074 (1,011 to 1,104) | 942 (942 to 1,025) |            3 | 51 to 140 |

The first four rows ran an earlier state of this change, and the last four the final code. In the last four both builds reported the same number of issues, 8 and 95. The larger clone holds more documents than the evaluation's limit of 4,096, so there the rest is not judged in either build.

A second measurement, by the reviewer on another clone with 12,533 files, took the builds in turns. One edited document went from 542 to 623 ms down to 331 to 368 ms (four runs each). After a commit it saw no gain: 655 and 701 ms before, 695 and 704 ms after. The last two rows above are therefore no evidence that a lint after a commit became faster.

The time in an installed release is unknown.

## Limits

- The lint still grows with the repository. After an edit it took 106 to 138 ms more in the larger clone. `pli_60cdaa13866bfbabaf4ad207` holds the rest of that growth.
- At the time of this decision every document was judged again after a commit, because HEAD was in the header. [ADR-1195](1195-judge-again-only-what-a-commit-touched.md) ended that, and moved HEAD and the normalization records out of the header.
- A change of the excluded paths, a generated path, or a name at the root also has every document judged again.
- The list of documents is still walked once, to look up each judgment and to count.
- At the time of this decision documents with a review answer were judged on every lint. [ADR-1197](1197-keep-the-judgment-of-a-reviewed-document-apart-from-its-review.md) ended that.
- Git gives one answer, `missing`, for a path that a commit does not have and for an object that this repository does not hold. The second is no property of the commit, yet a judgment made from it is kept until HEAD moves. Two ways there are known: a repository that lost an object, and a partial clone linted with `GIT_NO_LAZY_FETCH=1`. In this repository only the call that looks for the objects of a knowledge view (`packages/repository-knowledge-runtime/src/knowledge-store-view-base-commit.ts`) sets that variable, for itself. A partial clone whose remote cannot be reached fails in Git, and nothing is kept.

## Alternatives

- **Record the projection after every lint.** It stands for one text of every document, so the next edit would leave it behind again.
- **Keep the object names Git answered with, and judge from those.** It would save the reads of Git, but still judge every document.

## Verification

- `packages/repository-knowledge/test/kept-staleness-judgments.test.ts` compares each answer from kept judgments with one that judges every document. It covers an edited, a new, and a removed document, a commit, a changed policy, new normalization records, other code, a review that falls due, documents with a review answer, damaged entries, and HEAD moving meanwhile. It counts which documents Git is asked about.
- Eighteen planted faults, such as one part left out of the header, each fail one of these tests. The first run missed three, because one scene hid another. Each scene now changes one thing and undoes it.
