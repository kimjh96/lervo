# ADR-1172: Ask a kept scan about units without making them

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1163](../1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (what the normalization check and the lint ask of a followed scan)
Related: [ADR-1042](../1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md), [ADR-0840](../0840-read-the-evidence-window-apart-from-a-querys-scan.md), [ADR-1169](1169-follow-the-files-that-came-and-went-since-a-kept-scan.md)
Work record: `pli_30ef44ee8023d90b1ca36469`

## Context

A followed scan (ADR-1163) keeps the units of the repository as columns of bytes and makes them objects only when a caller asks for `units`. The first two callers after it always asked:

- the normalization check, to learn whether each document has a unit;
- the lint, to learn which of the unit versions that stored concepts, claims, and relations cite are still there.

So one edited file still made every unit of the repository, sorted them, and put them in an index: 229,492 units in a clone of this repository. Neither question needs that.

## Decision

`packages/repository-knowledge/src/scan-unit-lookup.ts` owns the two questions:

- `heldScanUnits` gives, of the unit versions and units that are asked for, those a scan holds.
- `scanHasUnitOf` says whether a scan has a unit of one of its sources.

A followed scan names what answers them. `packages/repository-knowledge/src/kept-scan-index.ts` looks for the asked IDs in the columns, where a row becomes text only if its first four bytes are those of an asked ID. Whether a source has a unit follows from the source: a scan makes at least one unit of each text it holds, and none of anything else.

Any other scan answers from its units, as before. A copy of a scan with other units is another object, so it answers from its own.

`packages/repository-knowledge/src/stored-knowledge-lint.ts`, `packages/repository-knowledge/src/impact.ts`, and `packages/repository-knowledge/src/document-normalization.ts` ask these questions. The patch of a query (ADR-0990) uses the same search for the versions of concepts that were not current.

No event, state, stored form, or failure code is added.

## Measurements

The two clones of ADR-1163. Each run was a new process that edited one TypeScript file, followed the kept scan, and then ran the check and the lint. CPU time in ms, medians and ranges of four runs of each build, source bundles, load 41 to 47:

| Step                |  Files | Before                 | After                  |
| ------------------- | -----: | ---------------------- | ---------------------- |
| Normalization check | 12,454 | 418 (371 to 431)       | 98 (94 to 111)         |
| Normalization check | 24,792 | 920 (877 to 1,004)     | 170 (146 to 253)       |
| Lint                | 12,454 | 765 (745 to 773)       | 566 (544 to 577)       |
| Lint                | 24,792 | 1,442 (1,368 to 1,584) | 1,071 (1,001 to 1,262) |

The four runs of one build came one after the other, not in turns with the other build. The time in an installed release is unknown.

## Limits

- The search still passes over every row of the columns, though it makes nothing of them, and both steps still look at every document. The lint therefore still grows with the repository, as the table shows. `pli_60cdaa13866bfbabaf4ad207` holds what remains.
- A query that is prepared in full still reads every unit, and so does a query's impact analysis when a claim or a relation cites one.
- A plan that publishes structural knowledge, moves, splits, or merges documents, or applies a normalization reads the units it names.

## Alternatives

- **Keep the versions of file units in a column of their own.** It would answer for concepts, which cite whole files, but not for claims, which may cite a section. It would also change the stored form.
- **Make the file unit's version from the source again.** It would need two hashes for each source and a second place that knows how a version is made.

## Verification

- `packages/repository-knowledge/test/scan-unit-lookup.test.ts` asks a followed scan and a full one of the same files for every ID, for each ID with its last digit moved, for each with another prefix, and for text that is no ID, and compares which sources have a unit. It then compares the whole answers of the normalization check and the lint after an edit, a changed citation, and a removed one, and checks that `units` was not read.
- Eight planted faults each fail that test. The first run missed two: an ID that shares its first digits with a held one, and a lint that asks for nothing, which was wrong in both answers alike. A question and a count were added for them.
