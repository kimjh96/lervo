# Knowledge store rollout

Status: `active`
As of: 2026-12-01

This page lists the implementation pull requests for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) and the documents each one updates. [Migration](migration.md) defines what the last steps do.

## Implementation order

Each step is its own pull request, reviewed by Orin, with CLI release intent.

1. The store, versions, single writer, conflict rule, events, `lervo knowledge rules`, `skills`, and `ack`, the authority flag, and the B1, B2, and B5 find fixes.
2. Delivery and enforcement (with Juno), in two pull requests:
   - 2a, delivery: adapter capabilities, the session-start set, the per-session delivered set and its reset on compaction, selection by scope, weight, and relevance within the budgets, `omittedRules`, the pre-tool hook on the first read and before a commit, push, merge, or claim, the once-per-scope deny, the same selection over a repository's rule files while its authority is `repository`, the used share per rule, repository, and adapter, and the B3 and B5 omission tests.
   - Between 2a and 2b, the writer target moves to schema 20 ([ADR-0692](../../../decisions/distribution/0692-raise-the-event-writer-target-to-schema-20-for-the-knowledge-store.md)), so the store records 2a's deliveries once `lervo upgrade` runs.
   - 2b, enforcement: change delivery at the next tool call with its latency measurement, the acknowledgement gate, the Git hooks, and the Codex `.codex/hooks.json` entry.
3. Removed by [ADR-0694](../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md): the Hub is retired, and the store writer is the Mac's host store.
4. Writers made authority-aware: intake, canonicalization, normalization, freshness proposals, and practice (removed by [ADR-1144](../../../decisions/knowledge/repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md)), each routed by `knowledgeOwnerWriteRoute`, which PR 1 adds; a held route queues the rule with `knowledge_writer_upgrade_pending` attention. Capacity parking removed. The owner writer publishes a rewritten rule with its profile and its `state_changed` event in one version, and a byte change no owner wrote moves only `basedOn` and scope. This step lands before step 5, or a migrated rewrite would reactivate a rule with no event. Under `store`, canonicalization and normalization run in the checkout's convergence view, and harvest stores their results as store items and document proposals (follow-up `pli_cd614736`; [the store contract](../knowledge-store.md#convergence-under-store-authority)).
5. The `lervo upgrade` knowledge-store step: plan, apply, verify, restore, history import, the alias table, store export and import, the empty-store notice in the CLI and the ADE, store-mode CI lint, and B4. [Migration](migration.md#running-it) says how each runs. Apply refuses until the follow-up to step 4 below lands, so this step can merge first. The ADE draws its notice in its own pull request from the same check (`knowledgeStoreEmptyHost`, which sets `DeliverableKnowledgeRules.emptyHost`), carried as `repository.list`'s `knowledgeEmptyHost` ([Lervo ADE projects](../../execution/product-surfaces/ade-projects.md), "Core link").
6. Publication, its release holds, and base catch-up removed. [ADR-0708](../../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) removes them before every repository has moved, after Lervo stops committing to repositories on its own; [the removal map](pre-store-removal.md) lists its steps.

They ship in the CLI release after 0.75.3, not in 0.75.2. Then Sena runs the migration and one cleanup pull request per repository, lervo first. Since [ADR-0935](../../../decisions/knowledge/store/move/0935-keep-a-projects-knowledge-in-the-store-from-its-start.md), Lervo moves every other repository's knowledge by itself, and only the cleanup is run on request.

Before Sena migrates the first repository, these must be in place, and apply checks each one ([migration](migration.md#phases)):

- The follow-up to step 4 (plan item `pli_cd614736`). It stores canonicalization and normalization results as proposals, and convergence reads its pending documents from the store. Without it, a repository at `store` authority would stop all convergence, from assessment through lifecycle verification. A stop of unknown length would leave that repository's documents unassessed and stale with no end date, so it is not accepted even as a temporary state.
- The restore follow-ups `pli_55497a33`, `pli_e8734011`, and `pli_8017f5db`. The last of them set `KNOWLEDGE_STORE_RESTORE_READY`. Releases are batched, so this gate lives in code. Merge order alone is not enough.
- The commit-gate offer of stored proposals (plan item `pli_17d6f7f9`). It set `KNOWLEDGE_STORE_PROPOSAL_OFFERING_READY`, because proposals nobody is offered would stop document updates with no end date ([delivery](delivery.md#proposals-for-repository-documents)).
- Event writer schema 21 active on the checkout.

## Documents to update

Each pull request updates what it makes true:

- [Repository knowledge compilation](../../../specs/repository-knowledge-compilation.md) and its [exchange section](../../../specs/repository-knowledge-compilation/validation-and-exchange.md#exchange), including completion criterion 10.
- [Cross-host ownership](../../../specs/background-knowledge-convergence/runtime/ownership-and-activation/cross-host-ownership.md).
- [The knowledge pipeline](../../../architecture/repository-knowledge/knowledge-pipeline.md).
- [Storage authority](../../../architecture/system/project-and-storage/storage-authority.md).
- AGENTS.md, in the lervo cleanup pull request:
  - Invariant 4, with the text in ADR-0687.
  - The change-contract line "run `lervo migrate knowledge`, then `lervo knowledge lint`": `lervo knowledge lint` keeps working in store mode; `migrate knowledge` stops writing repository knowledge files.
  - The bootstrap line on `lervo knowledge instruction intake`: intake writes to the store.
  - "Follow every applied rule under `docs/instructions/generated/`" becomes "Follow every owner rule Lervo delivers; read the current set with `lervo knowledge rules`." A knowledge view writes the line of the checkout it belongs to ([ADR-1213](../../../decisions/knowledge/maintenance/admission/slot/1213-finish-a-convergence-round-after-its-layout-plan-and-write-no-plan-an-agent-declined.md)).

## Review conditions

Orin approved ADR-0687 on 2026-11-30 with four conditions that the implementation pull requests must meet and test:

1. **PR 2 and PR 3:** while the Hub is unreachable, the gate still compares the session's acknowledgement with the replica's last rule-set digest and holds a session that has not acknowledged it; only the Hub's newer state is `unverified`.
2. **PR 2:** a Codex worktree whose hook trust would need the owner's approval per path stays `consequential_action_only`; Lervo does not ask.
3. **PR 1 and PR 3:** a request whose predecessor in `afterRequestIds` was not applied is compared without that predecessor.
4. **PR 2:** a failed-open hook that cannot write its event leaves a marker under the Git directory, and the next Lervo call records it.
