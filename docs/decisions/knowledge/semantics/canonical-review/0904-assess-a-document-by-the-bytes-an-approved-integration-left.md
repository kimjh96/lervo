# ADR-0904: Assess a document by the bytes an approved integration left

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0436](../../repository/canonicalization/0436-reviewed-source-capture-and-bounded-canonical-worksets.md) (which bytes a later workset binds), [ADR-0858](0858-integrate-an-approved-batch-and-judge-its-undecided-sources-alone.md) (which bytes a held source is held by)
Related: [ADR-0667](../../../operations/storage/0667-store-convergence-baselines-and-stage-data-once-by-digest.md), [ADR-0847](0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md), pli_0ba0279a3bd25d3645087cdb

## Context

A canonical pass walks one list of sources in batches. An approved batch may write a draft over a document that stands later in the same list. That write is the obligation's own approved effect, so the obligation's source capture and snapshot move with it, and discovery sees nothing new.

The list did not move. `packages/repository-knowledge-runtime/src/assessment-scope.ts` still named the document by its bytes from before the write. When the cursor reached it, `packages/repository-knowledge-runtime/src/canonical-assessment-workset.ts` compared that hash with the file and failed with `source_bytes_changed`. Every retry failed the same way, because nothing had changed since. Discovery kept the same obligation, because the snapshot was current.

In `flemo` this held one obligation from 2026-12-20T12:22Z to 2026-12-22T11:16Z: 30 stale assessments and 2 `knowledge_retry_exhausted`. The list had 399 sources and the document stood at index 120, so the 278 sources after it were not assessed until another change superseded the obligation.

## Decision

When an integration writes its approved drafts, the obligation records the written bytes of each document that is still to be assessed. Its assessment binds those bytes.

- **Which documents.** A document at or after the new cursor that no decision of this obligation has settled. A settled document, and one behind the cursor, keeps the bytes it was judged by, because its recorded decision proves something about those bytes only.
- **Which bytes.** The hash of the approved draft, not a new read of the file. A change from outside therefore still fails with `source_bytes_changed`.
- **Order.** The list keeps its order and length, so the cursor keeps its meaning.
- **Held sources.** A source held for its own assessment (ADR-0858) stays held by its new bytes.
- **Release manifest facts and parking.** Facts about release manifests read the obligation's current capture. At final verification, a parked canonical source is compared with the bytes its assessment bound, and a parked normalization source with the current capture.

`packages/repository-knowledge-runtime/src/assessment-scope.ts` owns the rule. The integration stage only supplies what it wrote.

Two alternatives were rejected. Skipping the comparison for documents Lervo wrote would also accept an outside edit. Treating the write as the document's decision would settle a document no assessment has read.

## State, events, privacy, and failure meaning

- `assessmentRebound` is stage data: an array of `{path, contentHash}`, or null when a new pass starts. It holds repository paths and hashes, never source bytes.
- No event type or failure code is added. `source_bytes_changed` now means only that bytes changed outside the obligation's own approved writes.
- A release from before this decision ignores the field and fails as it did before.

## Consequences

- A canonical pass continues past a document that it rewrote itself.
- The rewritten document gets one assessment, of its new bytes.
- An obligation that is already stuck when this is installed is not repaired. It moves on when another change supersedes it, as before.

## Verification

- `packages/repository-knowledge-runtime/test/canonical-own-writes.test.ts` and `canonical-own-writes-parking.test.ts` run the stages on a repository whose first batch rewrites a later document. Before this change both tests failed with 15 stale assessments and then `knowledge_retry_exhausted`. With it, one reaches currency and the other parks the document by the bytes that were rejected.
- `packages/repository-knowledge-runtime/test/assessment-scope.test.ts` covers the rule without a repository: documents ahead, behind, settled, held, and written more than once, a new pass, and an outside change that still fails.
- Not verified here: the effect on the installed build. The repeated stale assessments in `flemo` are counted again after a release, under pli_0ba0279a3bd25d3645087cdb.
