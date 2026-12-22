# Ordered stage convergence

## Validation and completion

Each apply stage records pre-materialization lint, validates every error within its responsibility, and rejects transaction-introduced errors. Unrelated pre-existing errors remain visible as stage warnings so the next ordered stage can run. A warning leaves an issue for an ordered later stage; it does not mean the repository is current. Final completion requires global lint with zero errors.

A stage error means the transaction introduced an issue or failed its owned contract and rolled back. If a post-materialization gate fails, output names bounded `code:path` findings observed while staged artifacts existed and states that rollback removed the staged bytes. A later `publication_missing` result cannot be presented as the rollback cause.

## A concept whose document is gone

A user-owned concept publishes the document it was compiled from. Lint reads its absence from the generation (`concept-publication-lint.ts`):

- **A generation materializes the current snapshot, or a cited unit is still in it:** the publication was lost. `publication_missing` is an error.
- **Neither holds:** the document was deleted after the concept was compiled. `publication_missing` is a warning beside `materialization_stale`, and the next `lervo knowledge refresh` drops the concept.
- **A generated page is absent:** always an error.

A stage or a document structure operation that removes a document while its concept still names it is refused in both cases. Between generations a deletion is ordinary work for the document's author, never for a transaction.

## Migration order

Migration materializes structural prerequisites before dependent bridge and normalization work, repeating until final structural refresh and lint are current. Exact source-snapshot and approval bindings remain unchanged.

## Integration-head behavior

`--integration-head` compares the current scan with prior local inventory and reports changed, reused, and removed source counts. Without local state, it performs one full rebuild. `lervo upgrade` plans and reapplies the same integration-head mode. Deferred state cannot claim a newer snapshot.
