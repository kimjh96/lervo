# ADR-0720: Hold a structural concept past the bound and compile the rest

Status: `accepted`
Decision date: 2026-12-05
Amends: [ADR-0713](0713-hold-only-the-registry-file-lervo-cannot-read.md) (the compiler holds a concept it would write past the bound)

## Context

[ADR-0713](0713-hold-only-the-registry-file-lervo-cannot-read.md) made every reader of the concept registry hold one file it cannot read safely, so one oversized or linked concept no longer stops a plan. The compiler kept one whole-compile stop. It refused to write a concept that would pass the 1 MiB concept registry bound. It named the concept and its document with `knowledge_source_limit_exceeded`, and it wrote nothing else.

Lervo's own index concept lists every file unit of the publication, so it grows with the repository. On 2026-12-04, the index concept of `docs/knowledge/index.md` in this repository was 272,440 bytes. When it passes 1 MiB, every structural compile, and so every knowledge refresh, would stop until someone reworked the publication. The `structural_concept_near_bound` attention item warns at 75% of the bound but does not prevent the stop.

## Decision

The compiler holds a concept it would write past the bound, and every other output compiles.

- **Not written.** The held concept's new version is not written. Its file keeps the bytes Lervo last generated, or stays absent if no compile wrote it.
- **Manifest and cleanup.** The compile treats the held concept's path like a held registry file under ADR-0713. The generation manifest keeps the hash it last recorded for that path, and the path is never a delete candidate.
- **Bundle.** The bundle keeps naming the held concept while an earlier compile's file exists. Otherwise it leaves the concept out, so it never names a missing concept file.
- **Named.** The structural plan lists each held concept in `heldConcepts`, with its repository-relative `path`, `conceptId`, `documentPath`, the `bytes` it would have had, and `reason: "over the 1 MiB concept bound"`. The plan ID binds the list only when it is not empty, so a plan that holds nothing keeps its ID.
- **Reported.** A layout plan whose structural refresh holds a concept lists it in `heldRegistryItems` with `holds: "concept_output"`. `lervo migrate knowledge` prints it. The terminal lifecycle inspection reports it as the non-gating advisory `knowledge_registry_item_held`, which tells the reader to rework the document or what its concept lists.

Only Lervo's generated index and category concepts can reach the bound, because they list the units of many documents. A user document's concept cannot. Move, split, and merge refuse a document past 16,384 units, which keeps its concept near 0.5 MiB. So no structure operation needs to check its own document's concept against the bound.

## States, privacy, and failure meaning

- New optional plan field `heldConcepts` on the structural knowledge plan, and new `holds` value `concept_output` on a layout plan's held registry item. Paths are repository-relative, and the reason is a fixed phrase. No content or hash enters them.
- No event type or payload field is added.
- A held concept means that the publication's structural record of that one concept is the last version Lervo wrote. Reads of the registry, queries, and the rest of the publication go on. The hold lasts until the concept fits under the bound again.

## Consequences

- A growing index no longer stops the structural compile or the knowledge refresh at 1 MiB.
- While a concept is held, its registry record can lag its document. The advisory and `structural_concept_near_bound` keep that visible until the document, or what its concept lists, is reworked.

## Verification

- `packages/repository-knowledge/test/structural-concept-bound.test.ts` covers two cases. First, an index concept past 1 MiB is held by name while the publication and the other concepts compile, the bundle and manifest leave out a concept no compile wrote, and the repository as it is still writes that concept. Second, for a concept an earlier compile wrote, the plan leaves its file unchanged, keeps it in the bundle, and keeps its manifest record. On the compiler before this decision, both fail with `knowledge_source_limit_exceeded`.
- `apps/cli/test/registry-hold-report.test.ts` covers the text line and the advisory for a held concept output.
