# Replica receipt input to operating attention

This document describes the source-observed CLI inspection and projection boundary in `apps/cli/src/operating-attention-inspection.ts`, `operating-attention-projection.ts`, and `repository-replica-divergence-source.ts`. It supplements [Operating attention](../operating-attention.md) and [Divergence and merge](../../coordination/node-change-driven-work/repository-replicas/divergence-and-merge.md).

## Receipt reading and failure meaning

The reader loads `.lervo/state/repository-replica.json` as UTF-8 and passes parsed JSON to `readRepositoryReplicaOpenDivergence` from `@lervo/sync`. The imported decoder's validation is outside these source files.

A missing file (`ENOENT`) returns `status: observed` with null divergence: no receipt-backed open divergence is available to project. This does not prove replica parity or whether replication is configured.

Other filesystem read failures, empty text, JavaScript string length above 65,536, JSON parse failures, and decoder exceptions return `status: invalid` with lifecycle issue code `repository_replica_receipt_invalid` and this instruction:

```text
inspect .lervo/state/repository-replica.json; the next replica coordinator cycle rewrites it
```

Despite the constant name `MAXIMUM_RECEIPT_BYTES`, the check measures decoded string length after reading the entire file. It is neither a pre-read allocation bound nor an exact UTF-8 byte limit. The invalid result contains the bounded issue code and instruction, without receipt contents or filesystem error text.

## Explicit inspection composition

After opening project storage, the explicit inspector concurrently retrieves the verified current workstream, canonicalization candidates, terminal lifecycle inspection, and replica divergence. Candidate-list and lifecycle-inspection failures become their respective unavailable coverage results. A workstream that cannot be verified becomes unavailable workstream coverage, and one that does not exist becomes missing coverage.

An invalid replica receipt is appended to lifecycle issues only when lifecycle coverage is available. If lifecycle inspection is unavailable, coverage remains unavailable and the replica issue is not separately included. Observed open divergence is passed independently to projection, including when lifecycle coverage is unavailable.

The inspector adds no replica coverage field and does not convert a project-storage failure into an empty successful report. Once storage opens, its close operation is awaited in `finally`.

## Divergence item

An open divergence produces one `repository_replica_divergence` item before global deduplication and truncation. It exposes `replicaId`, `divergenceId`, `reason`, `conflictPathCount`, `conflictPaths`, and `openedAt`, with schema version 1 and state `lervo_debt`. Its ID combines `repository_replica_divergence_` with the first 24 characters after the divergence hash's `sha256:` prefix.

As amended by [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), the item has `actionOwner: agent`, `requiresUserAction: false`, and `blocking: false`. Attribution names the replica coordinator as the actor and shows the item's age from `openedAt`. The recorded instruction says that the coordinator saves the losing side to a `lervo/replica-backup` branch on that side's host, records the notice, and applies the configured side on its next cycle, and that `lervo-node repository-replica restore` puts the saved side back and holds the repository. A repository the owner holds stays divergent until `lervo repository release`. No owner command resolves it.

The local report copies conflicting paths from the decoded receipt. Canonical replica events have a separate privacy contract using path digests.

## Aggregate semantics

Replica items join workstream, canonicalization, and lifecycle items in existing item-ID deduplication and ordering. Ordering prioritizes user action, then blocking state, then kind and item ID. At most 256 items are returned; summary counts include all deduplicated items before truncation.

The digest binds project identity, workstream coordinates, existing coverage fields, and returned items. It excludes observation time, summary counts, and omitted item bodies. Returned divergence participates in the digest; the digest must not be treated as an exhaustive fingerprint of omitted items.

Under current lifecycle classification, an invalid receipt represented as a lifecycle issue is agent-owned, requires no user action, and is nonblocking. It still makes aggregate status `action_required`. Unavailable lifecycle coverage also prevents empty-success status when the invalid-receipt issue cannot be included.

These sources establish explicit CLI inspection and pure projection behavior, but not direct-terminal receipt wiring, installed fleet acceptance, event publication, or successful test execution. Existing attention authority and acknowledgment limitations continue to apply.
