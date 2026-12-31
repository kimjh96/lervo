# Search and context

Search recommends but does not prove use.

## Engine selection

- The product-qualified Lexical v2 engine and projected retrieval plan are the product defaults.
- Lexical v1 remains the built-in baseline.
- ADR-0560 removed the repository-specific engine-selection chain with its evaluation and rollout tooling.
- A different composed local or external retrieval uses a separate content-bound complete-plan selection above the same provider-neutral ports.
- Explicit local selections retain reviewed activation, current runtime validation, and fail-closed stage behavior.
- Ordinary managed runs do not add linked-only context after search.

## Shared repository-knowledge projection

- Long-lived conversation runtimes may share one query-neutral repository-knowledge projection across named agents only when keyed by an exact managed repository revision.
- A revision change replaces the projection.
- Every selected source is content-hash revalidated before injection.
- The cached `sourceSnapshotId` names its original bounded observation; it does not imply that later supplemental events were observed.
- Agent-scoped context and conversation history never enter this shared cache.

## References

See the [reference links](../knowledge-and-context.md#references) for engine ownership, extension steps, evidence states, and failure behavior.
