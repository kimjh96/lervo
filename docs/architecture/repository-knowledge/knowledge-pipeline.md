# Knowledge pipeline

A bounded scanner discovers sources without assuming folder structure. Adapters extract stable file, section, key, symbol, revision, verification, event, and skill-contract units. A deterministic structural compiler builds a bounded knowledge map and sidecars. Isolated, capability-free Codex or Claude compilers may produce source-cited semantic or normalization candidates.

## Routing and storage

Human documentation stays under `docs/`; `.lervo` holds policy, provenance, manifests, and rebuildable state. `.lervo/knowledge/document-layout.yaml` routes decisions, documents, and canonical instructions through explicit metadata or recorded semantic classification, never title keywords. Unclassified documents defer to the background resident instead of blocking. Markdown consumed by its own workspace package is never moved.

Provider-neutral behavior belongs in `docs/instructions/<route>` and portable Agent Skills in `.agents/skills`. Machine registries use deterministic two-hex fan-out while retaining legacy flat-path reads. `foundation` is never an implicit fallback.

## Normalization and currency

Normalization produces bounded English Markdown for an audience profile with complete source-section coverage. Every applied plan passes an independent review first: the background normalization reviewer, or a foreground cross-check of the exact plan. Content-bound shard caches and a three-process ceiling keep runs bounded and resumable without weakening compiler-build or source binding. Planning revalidates inner bindings and the complete current source set.

Lifecycle sidecars bind output hashes, format and language versions, compiler build, and skill-resource hashes. Changed documents or skills become stale without automatic rewriting.

## Publication

Markdown and repository state are canonical; graphs, lexical indexes, and embeddings are rebuildable. Generated indexes use a reduced structural snapshot excluding runtime evidence, revision metadata, verification results, and local-only agent surfaces. Full query snapshots may differ without implying staleness; the current migration plan and manifest determine currency.

Tracked policy selects language (`en` in v1), entry bounds, and byte bounds. Large categories become short page trees; obsolete recorded pages are safely deleted.

## Store transition

[ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (accepted) moves Lervo knowledge out of the repository and into the Lervo store, where one writer versions it. Lervo knowledge covers owner rules, learned skills, the knowledge catalog, normalization and canonicalization results, claims, relations, and citations. Reviewed repository documents, skills people wrote, and repository policy stay in the repository. ADR-0687's migration contract decides what happens to `docs/knowledge/`. Each repository moves when its migration sets `store` authority. Until then, the repository locations above stay authoritative.

Each writer of Lervo knowledge asks `knowledgeOwnerWriteRoute` where to write. Under `store`, captured owner rules and learned skills become store versions, and a verified freshness change becomes a stored document proposal, so none of these writers changes a checkout. Other background work does: it rebuilds the generated knowledge that Git ignores ([ADR-1139](../../decisions/knowledge/maintenance/preparation/1139-rebuild-a-checkouts-generated-knowledge-where-its-health-is-refreshed.md)), and it moves the checkout's base branch, with its tracked files, to the remote copy ([ADR-0704](../../decisions/operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md)). Canonicalization and normalization run in the checkout's convergence view, and harvest stores their results as items and proposals. A checkout whose event writer is older than schema 20 writes nothing and waits for its upgrade. [The store contract](../../specifications/knowledge/knowledge-store.md#stores-and-writers) lists each writer's routes.
