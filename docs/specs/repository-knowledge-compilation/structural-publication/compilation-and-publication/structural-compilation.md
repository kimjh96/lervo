# Structural Compilation

`lervo.structural@2` is deterministic, bounded, read-only, and tool-free. It produces generated indexes and pages; two-hex-sharded structural bundles and concepts; a compact current inventory; a source-unit summary; an impact projection; and one manifest binding generated paths and hashes. Every structural plan is built in `packages/repository-knowledge/src/compiler.ts` from the repository's own sources; execution events and verification results given to its scan are left out first by `packages/repository-knowledge/src/scan-without-evidence.ts` ([ADR-0934](../../../../decisions/knowledge/maintenance/preparation/0934-plan-structural-knowledge-from-the-repository-alone.md)).

Rebuildable outputs live below ignored `.lervo/state/knowledge/current/` or the ignored configured publication root. Reviewed claims, relations, concepts, lineage, bridges, normalization records, and semantic manifests remain tracked canonical records. The compiler retains no historical full source-unit projections and claims only organization and provenance with `unreviewed` assurance.

A bounded read-only lifecycle inspection may share one prepared scan with instruction, layout, structural, bridge, normalization, and lint consumers. Each validates project and policy coordinates; the scan cannot survive repository mutation.

The direct-terminal host may cache the resulting knowledge-only issue projection in `.lervo/state`, keyed by exact CLI version, repository snapshot revision, and supplemental-source digest. This disposable derived state is neither a canonical knowledge record nor a completion event.
