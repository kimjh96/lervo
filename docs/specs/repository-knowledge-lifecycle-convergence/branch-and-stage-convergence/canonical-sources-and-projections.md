# Canonical sources and projections

Reviewed user Markdown and semantic sidecars are canonical. Unreviewed structural bundles, concepts, navigation, inventory, impact, and generation manifests are deterministic projections.

Compiler schema 2 stores machine projections under `.lervo/state/knowledge/current/`. The configured publication root is a generated working-tree projection excluded from Git by one bounded managed ignore block.

Reviewed concepts, claims, relations, source lineage, normalization records, and semantic manifests are canonical in the Lervo store, where one writer versions them ([ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)). They were tracked under `.lervo/knowledge/` before that decision. An instruction bridge record stays there, because it binds repository files that a provider reads by path ([inventory](../../../specifications/knowledge/knowledge-store/migration.md)).
