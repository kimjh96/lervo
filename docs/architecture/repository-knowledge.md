# Repository knowledge and document ownership

Status: `active`
As of: 2026-12-03

Repository knowledge is compiled from source-bound evidence. Documents retain explicit ownership and approval requirements.

- [Knowledge pipeline](repository-knowledge/knowledge-pipeline.md): discovery, compilation, routing, normalization, publication, and the transition of Lervo knowledge to the Lervo store.
- [Document ownership](repository-knowledge/document-ownership.md): write models and repository entrypoints.

## Decisions

- [Knowledge compilation](../decisions/knowledge/repository/0170-evidence-bound-repository-knowledge-compilation.md)
- [Git reproduction](../decisions/knowledge/repository/0171-content-addressed-okf-exchange-and-git-reproduction.md); its OKF exchange part is superseded by ADR-0560
- [Agent surface inventory](../decisions/knowledge/repository/0189-typed-repository-agent-surface-inventory.md)
- [Bounded publication](../decisions/knowledge/repository/0190-language-aware-bounded-repository-publication.md)
- [Decision taxonomy](../decisions/knowledge/repository/0192-repository-scoped-decision-taxonomy.md)
- [Semantic document routing](../decisions/knowledge/documents/0476-route-legacy-documents-semantically-and-never-migrate-application-content.md)
- [Document normalization](../decisions/knowledge/repository/0195-reviewed-document-content-normalization.md)
- [Sharded documents](../decisions/knowledge/documents/0017-sharded-document-manifests.md)
- [Existing document adoption](../decisions/knowledge/documents/0018-existing-document-adoption.md)
- [CommonMark blocks](../decisions/knowledge/documents/0021-commonmark-managed-block-parser.md)
- [Instruction bridges](../decisions/knowledge/repository/0185-profiled-provider-instruction-bridge.md)
- [Knowledge store](../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md): Lervo knowledge moves to the Lervo store once a repository's migration sets `store` authority
