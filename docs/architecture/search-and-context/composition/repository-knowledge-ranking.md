# Repository-knowledge ranking

## Purpose

Repository-knowledge ranking uses a separate provider-neutral prepare-once/query-many port because the knowledge compiler cannot depend on a concrete search adapter.

## Composition

These compositions install the qualified Lexical v2 adapter:

- Product CLI
- Managed local execution
- Supervision planning
- Direct-terminal fallback
- Long-running conversation composition

Managed secondary knowledge ranking uses the same product-default engine as its operational search.

Compatibility callers that deliberately omit the port retain the legacy exact-term ranker.

## Caching and results

- Long-running hosts cache the prepared projection only for the exact repository source revision and share concurrent preparation.
- Source-revision changes invalidate the cache.
- Results expose engine and adapter-build coordinates.

## References

- ADR-0413
