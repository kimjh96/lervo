# ADR-1197: Keep the judgment of a reviewed document apart from its review

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1175](1175-judge-only-the-documents-that-changed-for-staleness.md) (the judgment of a document with a review answer is kept too)
Related: [ADR-1195](1195-judge-again-only-what-a-commit-touched.md), [ADR-0943](../../../documents/freshness/0943-depend-on-a-referenced-directory-existing-not-on-its-content.md)
Work record: `pli_7205ca9b57a1fcd55a06ab93`

## Context

A review can answer that a document is right as it stands although a connected file changed. ADR-1175 kept no judgment of such a document, because the answer rests on more than commits: on the policy, on the time, and on every file the review read. Each lint therefore judged these documents again, and asked Git about every path that any answer names. That work grew with the number of answers. This repository had 10 on the day of this decision.

## Decision

Two things are kept instead of one, and each rests on commits alone.

1. **What the document comes to without its review.** It is judged, named, and kept like that of any other document (ADR-1175, ADR-1195).
2. **Whether the commit still holds what the review read.** Its entry is named by the digest of the answer's dependencies, which covers every path and object. It is asked again when a commit since touched one of those paths, or anything below one.

Everything else about an answer is looked at in every lint and needs no Git: whether the answer speaks of these bytes and every connected path, whether it was given under today's policy, whether its digest is its own, and whether today lies within its year. `packages/repository-knowledge/src/reviewed-staleness.ts` puts the two together. A review has a say only in a finding whose reasons are `connected_path_changed` or `review_interval_elapsed`, as before.

Git is asked about an answer only when the document has such a finding or is judged in this lint, and the second entry does not answer.

An answer that was withdrawn, came late, or ended by time changes no kept judgment. The digest in an entry's name is the one that the answer claims, but an entry is made only after the digest was computed again and was the same.

The cache holds at most one more entry for each answer, with a digest and one of two words. An entry goes when no answer uses it. A cache of the earlier shape costs one full judgment. No event or failure code is added.

## Measurements

The judging of all documents when nothing changed since the last lint, in ms. The two clones are of this repository, with 8,213 files (1,742 documents) and 14,770 (3,477). Source bundle, one process for each row, nine runs of each build, load average 42 to 50: medians, with the lowest and highest. The answers were made for this measurement. CPU time leaves out Git's own processes, which the elapsed time includes.

| Answers |  Files | CPU before          | CPU after         | Elapsed before         | Elapsed after  | Objects asked |
| ------: | -----: | ------------------- | ----------------- | ---------------------- | -------------- | ------------- |
|      10 |  8,213 | 33.0 (25.8 to 57.3) | 6.6 (3.9 to 13.4) | 499 (300 to 744)       | 22 (17 to 30)  | 89 to 0       |
|     150 |  8,213 | 59.6 (55.6 to 82.3) | 9.8 (7.3 to 35.3) | 1,066 (610 to 1,675)   | 39 (27 to 66)  | 1,273 to 0    |
|      10 | 14,770 | 39.5 (35.3 to 73.9) | 11.4 (8.1 to 16)  | 1,263 (678 to 1,517)   | 43 (22 to 78)  | 88 to 0       |
|     150 | 14,770 | 69.3 (63.1 to 105)  | 12.8 (9 to 30.2)  | 1,995 (1,456 to 2,250) | 76 (44 to 175) | 1,276 to 0    |

The reports of both builds were equal in all four rows. The time in an installed release is unknown.

## Limits

These are known defects, not accepted costs.

- The digest of each answer that has a say is computed again in every lint, so a small part still grows with the number of answers: 1.4 and 3.2 ms of CPU for 140 more, within the noise of this measurement. `pli_60cdaa13866bfbabaf4ad207` holds the rest of the growth.
- The list of documents is still walked once, under the same record.
- An answer is forgotten when its document has no finding, and costs one question to Git when the finding comes back.

## Alternatives

- **Name the whole answer and the policy in the key of one judgment.** Time decides an answer at two more points than the review date: when it was given and when it ends. Each would need its own part in the name, and a withdrawn answer would have the document judged again.
- **Ask Git for the answers' paths in one call and judge the rest from what was kept.** One call costs most of the elapsed time, whatever it asks.

## Verification

- `packages/repository-knowledge/test/kept-staleness-judgments.test.ts` compares each answer with one that judges every document, and lists what Git was asked. One thing changes at a time: the answer is gone, is about other bytes, or has a digest that is not its own; the policy is another or none; the time is before the answer, after the document's own review date, and after the answer's year. Commits touch a file that nobody read, one that only the review read, a folder that stays and one that goes, a connected file, and a change that was taken back.
- It also covers an answer that left a connected file unread, two answers of one document in both orders, an answer that another one replaced, and one that went.
- Eighteen planted faults were tried. The tests caught thirteen. A fourteenth failed only because a test ran out of time. The five scenes for the others were added, and each of those five faults now fails one of them.
- Random histories with random answers over twelve documents gave the same report as the earlier code judging everything in 330 of 330 lints. Some answers had another policy, a later time, or a wrong digest. Git was asked about 6,153 objects where it had been asked about 13,117, and reviews had answered 317 documents. The script is not in the repository.
