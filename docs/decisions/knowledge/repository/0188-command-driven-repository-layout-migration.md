# ADR-0188: Command-Driven Repository Layout Migration

- Status: accepted
- Decision date: 2026-08-23
- Amended by: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (independent cross-check replaces item approvals), [ADR-0476](../documents/0476-route-legacy-documents-semantically-and-never-migrate-application-content.md) (root documents move by role metadata, a declared legacy alias, or a recorded semantic role, not by filename and H1)

> **Amended (2026-11-02).** Under [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), layout items are no longer approved one by one. The background lifecycle reviewer applies a reviewed plan whatever the delegation's roots, and a foreground `--apply` runs an independent cross-check first. Each applied plan lands as its own `Lervo Knowledge` commit; `lervo knowledge revert <commit>` undoes it and keeps the reverted documents in place until their bytes change.

Extended by [ADR-0193](0193-semantic-repository-and-agent-surface-migration.md), which adds repository-wide semantic document routing and provider-surface normalization.

## Context

General migration preserved existing paths, while individual structure commands required users to assemble repository-wide cleanup manually. Lervo self-migration needs one read-only, item-approved, identity-preserving, reference-updating, and recoverable command.

## Decision

`lervo migrate knowledge` first evaluates a layout profile. V1 recognizes root Markdown files whose filename role and H1 jointly identify product vision, architecture, execution specification, or a versioned roadmap. Standard root entrypoints—`README.md`, `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, and `CODE_OF_CONDUCT.md`—are never moved automatically.

Targets are `docs/product/vision.md`, `docs/architecture/system.md`, `docs/specifications/execution.md`, and `docs/roadmap/vN.md`. Existing, ambiguous, or out-of-policy targets block migration. CommonMark links within moved documents and exact repository-relative or source-relative path tokens in included text sources are parser-bound and updated to preserve their targets. Plans store only before/after hashes and counts, never bodies.

Each move requires its own approval hash binding the source bytes, destination, preserved lineage, and reference updates. A plan ID alone never changes user bytes. Apply places native moves and `move_update`, reference updates, lineage, and generated outputs in one durable journal. Failure before the event rolls back all changes; interruption uses existing recovery.

Success reuses `knowledge.materialization.applied` with `operation=migrate`, compiler `lervo.repository-layout@1`, and a digest of sorted approvals. Events omit paths, bodies, and reviewers; receipts use from/to path digests. Re-running must report the current layout and zero ordinary knowledge changes.

V1 performs exact moves only when the filename and H1 prove the role. Semantic splitting or merging, duplicate resolution, and ADR rewriting require separate candidates and review.

## Consequences

Fixtures verify grouped root classification, exact README and code-link updates, mandatory approvals, interruption rollback, CLI-only plan/apply/lint and no-op reruns, and Lervo's actual self-migration of four root design documents.
