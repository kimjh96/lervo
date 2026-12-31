# Budgets

Execution bounds:

- 1,024 active obligations.
- Eight stages per cycle.
- 16 attempts with backoff.
- Eight documents and 1 MiB of source per delegated batch.
- Eight provider calls.
- Three convergence calls per resident turn, whatever the delegation allows, and none once earlier work of the turn spent the call they share. `packages/repository-knowledge-runtime/src/convergence-turn-calls.ts` holds the bound ([ADR-0978](../../../../../decisions/knowledge/maintenance/admission/0978-let-convergence-finish-one-batch-in-a-turn.md)).
- Eight calls per resident turn for the reserved freshness preparation, on the same terms. They settle one finding after another, and none starts with fewer than two calls left ([ADR-1184](../../../../../decisions/knowledge/documents/freshness/answers/1184-settle-stale-documents-one-after-another-while-a-turn-has-calls.md)). `packages/repository-knowledge-runtime/src/freshness-preparation.ts` holds the bound ([ADR-1025](../../../../../decisions/knowledge/documents/freshness/1025-settle-a-stale-document-finding-in-one-reserved-turn.md)).
- 30 seconds of stage work per worker turn, counted from its first stage. Clearing the delivery of an ended obligation is not a stage ([ADR-0893](../../../../../decisions/knowledge/maintenance/admission/0893-spend-a-convergence-turn-only-on-stages-that-run.md)). The turn finishes its round: a spent budget or another waiting repository ends it only before a stage it already ran, so a turn can pass 30 seconds by the rest of one round. A waiting upgrade ends it between any two stages, and so does a hold past its 20-minute bound while another repository waits ([ADR-0982](../../../../../decisions/knowledge/maintenance/admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md)). A spent 10-minute share does not ([ADR-1028](../../../../../decisions/knowledge/maintenance/admission/1028-let-a-convergence-round-finish-past-the-share-of-the-slot.md)). `packages/repository-knowledge-runtime/src/convergence-turn.ts` hands the owner loop both questions ([ADR-0901](../../../../../decisions/knowledge/maintenance/admission/0901-give-way-before-a-convergence-turn-repeats-a-stage.md)).

Before assigning normalization generation, read-only preflight narrows a miss-heavy ordered batch to the largest prefix whose worst-case calls fit the reviewed ceiling, reserving one call for independent review. A single document that cannot fit reports budget failure.

If independent review of a batch of two or more documents exceeds the provider runner timeout, the review stage records proof `review_timed_out` and returns to generation with private `normalizationDocumentLimit` halved, down to one document. This limit lasts for the obligation; a new baseline starts from the delegated ceiling. A single-document timeout remains a bounded transient retry ([ADR-0465](../../../../../decisions/knowledge/documents/0465-commit-settled-knowledge-documents-at-batch-boundaries.md)).

Durable call reservations precede invocation and survive crashes within one evaluation logic. Deploying new logic gives each batch one fresh budget ([ADR-0520](../../../../../decisions/knowledge/semantics/0520-scope-provider-batch-budgets-to-the-evaluation-logic.md)). Private budget projections retain at most 8,192 batches and prune only canonically terminal obligations.

Generation selects only pending documents inside the delegated normalization roots. When every pending document lies outside them, the stage records `waiting_authority/knowledge_normalization_outside_delegation` without a provider call. Its private dependency lists the pending paths and the narrowest roots the delegation would need. A source or delegation change reevaluates it ([ADR-0474](../../../../../decisions/knowledge/documents/0474-name-normalization-documents-outside-the-delegation.md)).
