# ADR-1180: Name all generated knowledge in a recorded lifecycle's moment

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1165](../../../../operations/trace/1165-name-the-moment-a-recorded-knowledge-lifecycle-describes.md) (the moment names the generated knowledge by stamps, and an entry can end at a date)
Amends: [ADR-1177](1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) (a review date that passes and a lost concept file end an entry)
Amends: [ADR-0923](../../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (which entries count as current, and a knowledge write during a recording discards it)
Work records: `pli_ab78649e47160fd97552760b`, `pli_f56fd03898f9a030e1dfc482`

## Context

A recorded knowledge lifecycle is taken for the present answer while the moment it names holds (ADR-1165). Of the generated knowledge under `.lervo/state/knowledge/current` it named two files: `source-units.json` and the generation manifest. An inspection reads more:

- **The inventory and the impacts.** With `inventory.json` or `impact.json` gone, a new inspection reports `repository_knowledge_lint_failed`. The recorded one still answered that nothing was wrong. Orin reproduced both.
- **The bundles and the concepts.** One that was lost while the manifest stayed was not seen either. Nari found that.
- **The clock.** A document is due for review a year after the commit that last verified it. On that day a new inspection reports it, and the recorded one stayed current without it.

The two files were also hashed when the entry was written, after the inspection. A knowledge write that landed during an inspection therefore gave the old answer the name of the new knowledge.

## Decision

1. `packages/repository-knowledge/src/generated-knowledge-stamps.ts` makes one digest of the stat stamps of everything under `.lervo/state/knowledge/current`, except that a shard of the concepts gives the stamp of its folder alone. The stamp of a folder changes when a file in it comes, goes, or is replaced, and Lervo replaces a file it writes.
2. `apps/cli/src/inspected-moment.ts` joins that digest to those of the files outside the revision and of the recorded judgments. The moment is taken before the inspection and compared after it, so a knowledge write during a recording discards it. The two hashed files are no longer compared on their own.
3. A lint names the next date on which time alone changes what it says of a document (`nextReviewDueAt`): the review date of a document, or the end of the year for which a review answered. The entry keeps that date as `holdsUntil`, and from then on it is `earlier`.
4. The end of a declared turn does not compare the date. It takes only the gates, and a review date changes only advisories.

An entry of an earlier release names another digest, so the first gate or recording after an upgrade inspects once. After a rollback the earlier release does the same.

## Cost

CPU time in ms of one look at the generated knowledge in a source bundle, medians of 21 looks in one process. This repository holds 2,354 files in 257 folders of concepts.

| Generated knowledge                 | Two files hashed (before) | Stamps (after) | Load     |
| ----------------------------------- | ------------------------: | -------------: | -------- |
| the registered checkout             |                  0.6, 0.6 |       5.2, 5.3 | about 37 |
| a copy of it                        |                  0.6, 0.6 |       5.1, 5.2 | about 37 |
| a copy with twice the concept files |                  1.0, 1.0 |       5.2, 5.4 | about 37 |

The first look of a process took 12 to 23 ms in these six runs. Nari's review measured medians of 6.7, 3.4 and 1.6 ms in three repositories at load 30 to 40, and first looks of 3 to 102 ms. An inspection looks twice and a reader once. The number of concept files does not count, because a shard is named by two hexadecimal digits. Each of the nine repositories on this Mac holds one bundle file. What this costs in an installed release is unknown.

## Limits

- A concept file that somebody edits in place is not seen: its folder keeps its stamp. Lervo never writes one so, and a new inspection reads it. Seeing it would take a stat of every concept file at every look, which grows with the documents.
- Stamps only err toward `earlier`. A generated file that is written again with the same bytes ends the entry. Lervo writes only those whose bytes differ.
- A stamp holds the device number. If a restart of the Mac changes that number, every repository's entry ends once and its resident records again. Nobody has compared a digest across a restart, so whether it does is unknown.
- After a date passed, attention shows the entry as `earlier` until the resident records again after a refresh (ADR-0923). How long that takes in an idle repository was not measured.

- A date ends the entry of a whole repository, and each commit that last verified a document brings one. If no document changed again, this repository would have 468 such dates from 2027-08-24 to the end of that year, up to 35 in a day, and argo 203, up to 53 in a day. Those counts take every Markdown file, so they are upper bounds. The resident records at most once an hour for them, which is 366 hours here and 100 in argo.

## Failure and privacy

No event or failure code is added. A folder that cannot be looked at makes the moment unknown, which matches no entry, and nothing is recorded with it (ADR-1165). The entry gains a date and loses a digest. It holds no path of a generated file.

## Alternatives

- **Hash the inventory and the impacts too.** It would read 3.5 MB here at every look, more with every document, and miss a lost concept.
- **Compare against the outputs that the manifest lists.** It proves every file and reads all of them, which is what an inspection does.
- **End every entry after a day.** It would need no date, and inspect every idle repository on days when nothing is due.

## Verification

- `apps/cli/test/recorded-lifecycle-moment.test.ts`: with an unchanged revision, an entry answers neither a report, an exact read, nor the end of a declared turn after the inventory, the impacts, the source units, or the manifest went or changed, after the bundles went or were written in place, after a concept went, and after a concept was replaced. A knowledge write during a recording discards it. A closed folder matches no entry. After a review date only the gates are still taken.
- `packages/repository-knowledge/test/generated-knowledge-stamps.test.ts`: the digest holds while nothing changes, also without generated knowledge, a bundle written in place changes it, and a concept shard is not listed.
- `packages/repository-knowledge/test/kept-staleness-judgments.test.ts`: the next date is the earliest review still ahead among documents verified on two dates, or the end of what a review answered, and none once all have passed. It is the same from kept judgments as from judging every document.
- Faults planted one at a time, among them a digest that skips the bundles or lists the concept shards, one taken from the asking checkout, a date that is not stored or not compared, and the latest date in place of the earliest, each failed one of these tests.
