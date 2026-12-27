# Branch repair and layout migration

## Structural repair

An unrecorded structural bundle or concept blocks ordinary refresh with a merge-repair diagnostic, preserves unrecorded bytes, and recommends the exact rebuild plan.

`knowledge refresh --rebuild` creates a separate exact plan permitting replacement only of Lervo-owned structural bundle and concept paths. The plan exposes current and desired hashes, which apply rechecks, and authorizes only listed structural record hashes. Publications, instructions, normalized documents, reviewed claims and relations, and arbitrary user paths remain protected.

## Publication ownership

A structural publication page under the configured publication root is Lervo's while its first line is the Lervo generated header. The write plan and the repository scan use this one test, whether or not a generation recorded the page, because a clone can hold committed pages without their record ([ADR-1014](../../../decisions/knowledge/repository/source-intake/1014-a-page-that-carries-the-lervo-header-is-no-document.md)). Such a page is never read as a document. Ordinary refresh regenerates it when it was edited and records the update with reason `regenerate_edited_generated_publication`. Git cannot restore the page because the publication root is ignored. The root holds only recorded generation outputs and its own ignore file: layout migration blocks a destination there with `destination_in_publication_root`, document structure operations reject it, and lint warns with `publication_root_unmanaged_file` for any unrecorded file ([ADR-0524](../../../decisions/knowledge/repository/source-intake/0524-keep-user-documents-out-of-the-generated-publication-root.md)).

A page without that header is user-owned, and the scan reads it as a document. Refresh and `--rebuild` preserve it as a conflict; neither may infer overwrite authority from the path. The plan names `rm '<path>' && lervo knowledge refresh` as the explicit restore path. That removal is a separate user action, not permission for refresh or rebuild to delete protected bytes.

## Layout migration and branch integration

Layout migration deletes recorded legacy structural bundle, concept, and manifest paths only after exact hash checks. When legacy and schema-2 projections coexist, schema-2 state takes precedence; regeneration converges the repository.

Existing root `.gitignore` bytes remain user-owned, and migration never changes them. Each structural generation writes `<publication root>/.gitignore` with its pages. It lists the exact paths of the pages and itself, so Git carries neither, and a person's documents under any other name stay visible. A listed page that a person replaced is taken off the list at the next background discovery, even while it blocks the plan; until then Git does not show it. A person's ignore file in that place is kept instead ([ADR-0927](../../../decisions/knowledge/repository/source-intake/0927-keep-the-publication-ignore-rule-in-its-own-folder.md), `packages/repository-knowledge/src/projection-ignore.ts`). Initialization creates a root `.gitignore` with the bounded publication block only when the repository has none.

Independently refreshed branches merge only canonical source changes. An integration head or clean clone rebuilds current navigation without a Hub. In a clean clone, the first terminal prompt reports the unbuilt state and starts one background build that applies only Git-ignored, Lervo-generated outputs ([ADR-0525](../../../decisions/knowledge/maintenance/0525-bootstrap-knowledge-in-a-fresh-clone.md)). The build changes nothing when it would replace bytes Lervo does not know as its own, such as a page that a person edited; the prompt then names the command that keeps a copy ([ADR-0937](../../../decisions/knowledge/maintenance/preparation/0937-build-knowledge-on-its-own-only-over-bytes-lervo-knows.md)).

## Deferred migration documents

[ADR-0540](../../../decisions/knowledge/documents/routing/0540-account-for-every-document-a-migration-defers.md) requires one stated outcome per legacy candidate: moved, retained with evidence, or deferred with a resolution. Any deferral makes migration coverage incomplete. It does not prevent other migration stages from proceeding.

`lervo migrate knowledge --provider <codex|claude>` classifies one bounded pending batch before planning moves. Classification writes host-private evidence. Moves use the same exact plan; `--apply` runs an independent cross-check before it applies them ([ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)). Without an admitted provider, a root document such as `TRACE.md` remains visible as `provider_unavailable`. Text output leads with the deferred count. JSON retains all deferred paths and resolutions through subsequent stages.

Background classification includes paths outside the delegation roots. Under ADR-0561, the independent lifecycle reviewer's approval lets the background apply byte-preserving moves whatever the delegation's roots, because the reviewed plan carries its exact path set; no owner scope-change decision is asked. A plan that rewrites a user file outside the delegated roots is parked as `user_owned_content` debt (AGENTS.md invariant 5). Each applied plan is its own `Lervo Knowledge` commit that `lervo knowledge revert <commit>` undoes. Retained application content never moves. The [layout and routing contract](../../repository-knowledge-compilation/structural-publication/policy/layout-and-routing.md) defines compatibility, the revert hold, privacy, and the ADR-0535 deferral-health integration surface.
