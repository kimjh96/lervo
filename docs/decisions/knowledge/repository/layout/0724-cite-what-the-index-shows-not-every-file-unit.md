# ADR-0724: Cite what the index shows, not every file unit

Status: `accepted`
Decision date: 2026-12-05
Amends: [ADR-0713](0713-hold-only-the-registry-file-lervo-cannot-read.md) (its follow-up `pli_f40f2e2c`, holding a concept past 1 MiB, is not needed)

## Context

The structural concept of the generated index, `docs/knowledge/index.md`, listed every file unit of the publication in `sourceUnitVersionIds` (`compiler.ts`). On the owner's Mac that list held 8,266 units and made the concept 264,856 bytes, while the index page itself shows only counts, total bytes, category links, and the publication snapshot. The list grew with every file, so a large enough repository pushed the concept past the 1 MiB concept registry bound (#1095), and the compile refused it. #1157 proposed to hold that concept and compile the rest, which left the index unchanged from then on.

Readers of a concept's `sourceUnitVersionIds`:

- `query.ts` reads a concept as `current` when every cited unit is current, `stale` otherwise, and `unknown` when it cites none.
- `lint-query.ts` warns `source_unit_stale` for cited units that differ from the current snapshot.
- The concept loader, its cache, and the store reader only validate or carry the list.

Impact analysis judges concept freshness from claims, not from this list.

## Decision

- **The index concept cites no file unit.** What the index shows is an aggregate of the publication, named by its publication snapshot. The bundle already records that snapshot as `sourceSnapshotId`, and lint already reports `materialization_stale` when no stored manifest matches the current snapshot.
- **Its freshness is its bundle's snapshot.** In `query.ts`, a `lervo_generated` concept that cites no unit is `current` when the bundle whose entry it is was compiled from the current publication snapshot, and `stale` otherwise. A concept that cites no unit and has no such bundle stays `unknown`.
- **No hold is needed.** The index concept no longer grows with the repository, so #1157 is closed without merging.

Category concepts keep citing their documents' file units, because each category page lists those documents.

## Verification

- `packages/repository-knowledge/test/structural-concept-bound.test.ts`: with 4,000 and with 40,000 extra file units, the plan is written, nothing is held, and the index concept is 347 bytes in both. Before this decision, 4,000 units made it 128,408 bytes and 40,000 units refused the compile at 1,280,408 bytes.
- `packages/repository-knowledge/test/repository-knowledge.test.ts`: the index reads `current` right after a compile and `stale` once a document is added.
- Measured on the same fixture, median of three plans: 7.4 ms and 10,277 output bytes at 4,000 units; 39.4 ms and 10,279 output bytes at 40,000 units.

## Consequences

- The index concept stays the same size however large the repository grows.
- A category with very many documents still lists each of them. `structural_concept_near_bound` names such a concept before it reaches the bound.
- The index page still shows the publication snapshot and totals, so it is rewritten whenever the publication changes, as before.
