# ADR-0667: Store convergence baselines and stage data once by digest

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0586](0586-release-superseded-stage-records.md) (the stage result shape that retention classifies)
Related: [ADR-0534](0534-bound-installed-runtimes-and-convergence-artifacts.md), [ADR-0658](0658-name-what-stops-cas-retention-and-tombstone-what-it-prunes.md), [ADR-0660](0660-keep-cas-retention-due-until-the-store-settles.md), [ADR-0650](../../distribution/0650-raise-the-event-writer-target-to-schema-16-after-its-readers.md), [project CAS retention](../../../specs/background-knowledge-convergence/recovery-and-retention/project-cas.md)

## Context

Retention runs since CLI 0.69.0, but project stores still grow. On 2026-11-29 the WSL host ran CLI 0.70.0. A read-only scan of its stores found:

- The lervo store holds 20,363 objects and 20.6 GB. It grew by 383 MB in the last 24 hours, in two bursts of about 200 MB an hour.
- The axli store grew from 537 MB to 970 MB in a day: 443 MB in the last 24 hours.

Stage inputs and stage results hold 84% of the lervo bytes, and nearly all of the new bytes in both stores:

| Record                                                            | Writer                                                         | lervo objects | lervo bytes |
| ----------------------------------------------------------------- | -------------------------------------------------------------- | ------------- | ----------- |
| Stage result (`assignmentId`, `dependencyHash`, `failureCode`, …) | `workforce.ts` `withConvergenceAssignment`                     | 1,942         | 8.6 GB      |
| Stage input (`baseline`, `obligationId`, `receipts`, …)           | `knowledge-convergence-owner.ts` `processKnowledgeConvergence` | 1,973         | 8.7 GB      |
| Stage input from a release before `assessmentPaths`               | earlier releases                                               | 640           | 2.2 GB      |
| Assignment failure proof (`assignmentHash`, `assignmentId`, …)    | `assignment-failure.ts` `failConvergenceAssignment`            | 267           | 1.1 GB      |

Each stage input embeds the whole private baseline: about 2.9 MB in lervo, mostly `sources` and `sourceDispositions`. Each one also embeds `stageData.sourceCapture`, another copy of the source list. Each stage result embeds its whole result input a second time, and each assignment failure embeds the failed input. One obligation's baseline never changes. In the last two days, lervo wrote 69 large records that held three distinct baselines and one distinct capture. Axli wrote 1,031 that held one baseline. Retention's `no_observation_prefix` class (12,593 lervo records) is not a writer. It is the classifier's memo for each small object whose first bytes do not start a provider observation.

## Decision

1. **A capture equal to the baseline's is left out now.** `completeConvergenceStage` drops `stageData.sourceCapture` when the capture has the baseline's snapshot hash, snapshot ID, commit and exact sources. Every reader of `sourceCapture` in this release and in earlier ones already falls back to the baseline's sources and commit, so the meaning does not change and no gate is needed. It also drops an earlier stage's capture that no longer applies.
2. **An obligation is opened in one of two forms, and keeps it.** Discovery chooses the form once, when it opens the obligation:
   - The embedded form is today's form. Its inputs hash exactly as they always have.
   - In the referenced form, the input carries `baselineArtifactHash`, the content hash of its baseline. Its stored bytes omit `baseline`. Each stage data entry whose canonical JSON reaches 16 KiB is also stored as its own object, named in `stageDataArtifactHashes`. Every input of the obligation keeps the form, and the input check refuses a stage result that changes it. A part is a private CAS body like the input it came from; no event, status or report names it.
3. **Identity follows the stored bytes.** `convergenceInputArtifactHash` hashes the stored form. Assignment lookups, provider observations, integration recovery and normalization batches use it in place of `sha256(canonicalJson(state))`. For an embedded input both are equal, so assignments and observations already recorded keep their meaning.
4. **Records name an input instead of copying it.** In the referenced form, the workforce stage result stores `obligationId` and `inputReference` in place of `input`. That input is the one the owner stores next, so the two writes share one object. An assignment failure stores `inputReference` in place of `input`. Each writer stores the parts before the record that names them.
5. **Readers accept both forms.** The owner's input loader, `readConvergenceStageArtifact`, `readConvergenceAssignmentResult` and `historicalObligations` restore the embedded fields from the parts. They check each part's digest. An absent part reads as an absent body, and a part with a wrong digest or shape reads as invalid. A record without references reads as before.
6. **Retention keeps every part.** A part is named by no convergence event field, so it is never a candidate, and rule 1 of the project CAS policy always retains it. The conservative reference walk also sees each `sha256:` reference, so an input that a retained record names stays retained. The ADR-0586 classifier accepts a stage result that has `obligationId` and `inputReference` in place of `input`.
7. **The referenced form is written from the next release.** `CONVERGENCE_DIGEST_REFERENCES_WRITABLE` is false in this release. A host that has run this release and rolls back lands on a reader of both forms. An older CLI cannot read a referenced input: its loader requires an embedded `baseline`. So the next release sets the constant to true once this one is on every host, the same readers-first order as [ADR-0650](../../distribution/0650-raise-the-event-writer-target-to-schema-16-after-its-readers.md).

## Measurements

The 24-hour sample used the same read-only scan with each rule applied:

| Store  | Written in 24 h | Decision 1 only | Referenced form |
| ------ | --------------- | --------------- | --------------- |
| lervo  | 376 MB          | 270 MB (−28%)   | 13 MB (−96.5%)  |
| axli   | 453 MB          | 453 MB (0%)     | 49 MB (−89%)    |
| shiflo | 68 MB           | 57 MB (−17%)    | 12 MB (−82%)    |

Axli's own stages commit, so its captures differ from its baseline and decision 1 saves nothing there. Most of what remains in the referenced form is new parts: 203 distinct canonical batches a day in axli, which share only 140 contexts.

`knowledge-convergence-digest-references.test.ts` runs 24 owner cycles over an unchanged repository with 8,000 sources. The obligation takes 12 stages. The embedded form writes 8.0 MB per stage. The referenced form writes 1.8 KB per stage, plus about 0.2 MB once for each new review batch's context. Its first cycle writes 4.0 MB, against 10.7 MB embedded. After settlement, both write nothing per cycle.

## Consequences

- The release that sets the constant cuts growth by 82% to 97% on the measured stores. This release cuts lervo-like stores by up to 28%.
- An obligation that is open when the constant changes stays embedded until it settles. No recorded assignment, observation or receipt changes meaning.
- Parts are never collected. Unique parts are about 13 MB a day in lervo and 44 MB in axli. A follow-up can make them collectable. It needs a grace that runs from the latest input naming a part, because a repeated `put` does not refresh an existing object's modification time.
- A part is about one batch, so a repeated batch context inside a changed batch is stored again. Splitting a large entry's large members is a follow-up for the remaining axli bytes.
- The 16 KiB bound is part of the referenced form's identity. A different bound needs a new marker.
