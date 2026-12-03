# Pre-store knowledge code removal

Status: `active`
As of: 2026-12-04

This page is the removal map of [ADR-0708](../../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md): each pre-store path, its callers, whether [the migration](migration.md) uses it, and how each removal step is verified. Paths are under `packages/repository-knowledge-runtime/src` unless named otherwise.

## What is removed

### 1. Knowledge publication

About 6,100 lines in `packages/repository-knowledge-runtime/src`, plus wiring:

- The publisher: `knowledge-publication.ts` (`publishKnowledgeOutputs`) and its `-head`, `-tip`, `-body`, `-standing`, `-pull-patches`, `-history`, `-tracking`, `-state`, `-wait`, `-failure`, `-conflict`, `-checks`, `-scope`, `-supersession`, `-unpublished`, `-git` (with base catch-up, `syncLocalBaseAfterPublication`), `-policy`, `-forge`, and `-readiness` modules. Code that stays imports four of them, so step 1 moves what it uses first:
  - `git` (`-git.ts`) and `retainKnowledgeSupersededHead` (`-supersession.ts`) move into knowledge supersession, their only remaining caller.
  - `ghRunner` and `Runner` (`-github-cli.ts`) and the error type they throw move into a neutral `github-cli-runner.ts`. The migration forge, `agent-memory-evidence.ts`, and `anchor-probes.ts` use it.
  - `readKnowledgePublicationState` (`-state.ts`) is read by continuity and by the practice funnel. Continuity reports publication as `not_applicable`. The practice funnel's `published` step read the publication head. Under `store` authority a materialized skill is already in the store, so the funnel stops at materialization.
- `knowledge-publication-settings.ts` stays until the Hub removal deletes continuity and the convergence owner host, which still read it. The `publication` key in today's `convergence-owner-host.json` records keeps parsing, and nothing acts on it.
- The GitHub forge: `knowledge-publication-github*.ts`.
- The merge and release holds of ADR-0686: `knowledge-publication-merge.ts`, `knowledge-publication-release-hold.ts`, the CLI `releaseTrainHold`, and `apps/cli/src/host-follow-release-wake.ts` with its call in the host-follow cycle.
- Publication repair: `knowledge-publication-repair*.ts`.
- The wiring: `createKnowledgePublisher` in `apps/cli` and `apps/node-runtime` (`knowledge-convergence-ownership.ts`), the loop's `publish` option, the `publish` action of `lervo knowledge convergence owner`, `unpublishedKnowledgeCommits` in `workspace-base.ts`, the `knowledge_publication` attention kind and its producers, and `knowledge-publication-step.ts`.

Callers: the host resident, `lervo knowledge worker`, the node-runtime knowledge loop, `lervo knowledge convergence owner publish`, attention, and workspace base reads. The migration calls none of these entry points.

### 2. Owner rules read from rule files, and the gates built on them

- The repository branch of the readers in `knowledge-store-reads.ts` (`repositoryRuleNames`, and the file branches of `listKnowledgeRules`, `readKnowledgeRule`, and `readDeliverableKnowledgeRules`; `listKnowledgeSkills` already returns nothing under `repository` authority), and the folder fallback after `store-owner-rules.ts` returns `null`.
- The folder readers in context: `generatedInstructionPaths` (`packages/context/src/instruction-sources.ts`), the file branch of `applied-instruction-context.ts` (`packages/repository-context`), `listGeneratedDurableInstructions`, and the folder text in `instruction-routes.ts` and `knowledge-query-command.ts`.
- `retainDeliveredRuleTexts` (repository mode only) in `terminal-knowledge-enforcement.ts`.
- The file writers: the `authority === "repository"` branch of `knowledgeOwnerWriteRoute`, the file apply and commit in `durable-instruction-apply.ts`, the base-branch wait in `durable-instruction-auto-apply.ts`, and the file retire in `apps/cli/src/durable-instruction-retire.ts`.
- The gates: the rule-deletion commit gate (`knowledge-rule-deletion-gate.ts`), acknowledgement against `checkoutRuleSetDigest`, the folder capacity hold (`instruction-capacity-hold.ts`), the 64-file limit (`generated-instruction-capacity.ts` and its layout callers), and `instruction_catalog_overflow`.
- The repository-mode branches of `scripts/quality/check-generated-instructions.mjs` and `scripts/quality/lib/format-ownership.mjs`.

`knowledgeOwnerWriteRoute` also returns `repository` for a store opened inside a convergence view. In lervo, argo, and axli, that is how a writer in the view writes view bytes for harvest to carry, as `freshness-store-proposal.ts` does. That branch stays and is renamed `view`, so the name no longer means "not moved yet".

Callers: session start and the pre-tool hook, memory delivery, `lervo knowledge rules`, `ack`, `query`, `instruction intake` and `retire`, the Git commit gate, the background auto-apply in the host resident and the worker, layout checks, and CI scripts. The migration calls none of these. It reads the base tree's rule files through `git` with its own parsers.

### 3. The owner-rule restore watch

`owner-rule-restore.ts`. Step 1 deletes `restoreOwnerRulesChangedWithoutWords`, its notices `owner_rule_changed_without_words` and `owner_rule_restored`, and its commit trailer. It runs only inside publication repair. Step 2 deletes the rest, `withOwnerRuleWatchLock` and `noteOwnerRuleWrites`, together with the file apply and file retire that hold the lock and note their writes. Once the store holds owner rules, the watch returns `store_authority` and watches nothing.

### 4. The way back from the store

`lervo knowledge store restore` and its modules, `knowledge-store-migration-restore.ts`, `-restore-pull.ts`, `-restore-carry.ts`, `-restore-files.ts`, and `-revert.ts` (about 1,070 lines). Restore-only code in kept modules goes too: the `revert` option of `pushCleanupBranch` in `-git.ts`, `knowledgeRestoreBranch` in `-cleanup-pull.ts`, `recordKnowledgeStoreMigrationRestored` in `-records.ts`, reopening publication pull requests, and `KNOWLEDGE_STORE_RESTORE_READY`. `lervo knowledge rules restore <rule-id>`, which undoes one rule's lifecycle change in the store, is a different command and stays. Restore returns a repository to `repository` authority, and after items 1 to 3 nothing reads or writes that authority. It also writes owner-rule bytes into a repository. The move is therefore one-way. See [ADR-0708](../../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md#reversibility).

## What stays

- **The move:** `lervo upgrade --apply --knowledge-store` and `lervo knowledge store plan|apply|verify|status|export|import`. This covers the inventory and its decisions, history import, the alias table, verify's four checks, and the cleanup pull request with the frozen list.
- **Reading a pre-store repository:** the plan reads `docs/instructions/generated/` and the other moved roots from the base tree. It parses each rule with `knowledgeRuleProfile` and lists queued owner-rule candidates with `listDurableInstructionCandidates`. The path constant `GENERATED_DURABLE_INSTRUCTION_DIRECTORY` stays as the alias path and the former path of each moved rule.
- **Open publication pull requests at plan time:** the migration's own forge (`knowledge-store-migration-forge.ts`) still lists `lervo/knowledge-outputs` pull requests, imports what their heads hold, and closes them at apply. Before publication is deleted, `ghRunner`, `Runner`, and the error type they throw move into a module the migration owns. The branch name becomes a migration constant for the old branch it reads. No pull request is reopened.
- **Shared code outside publication:** `knowledge-effect-guard.ts`, `knowledge-effect-commit.ts`, and `checkout-base-branch.ts` serve the cleanup pull request's local commit and other Lervo effects. They stay. Knowledge supersession (`knowledge-supersession*.ts`) also serves the repository replica. It leaves with the Hub removal, not here.
- **Authority:** `knowledgeAuthority` keeps the store-side value. `repository` now only means "not moved yet". The empty-host notice and the authority agreement lint (`knowledge_authority_pending`, `knowledge_authority_mismatch`) stay.
- **Events:** the schemas of `knowledge.publication.repaired` and of `knowledge.migration.recorded` with `phase: restored` stay registered, so old events still parse. Nothing writes them.

## Verification

1. Every package and the CLI build, typecheck, and pass their scoped tests. No test is run as a full suite on the owner's Mac. After step 1, no source outside tests imports a `knowledge-publication*` module except the settings module that continuity reads, and a host record that carries today's `publication` object still parses.
2. lervo, argo, and axli: `lervo knowledge rules` lists the same rule-set digest before and after, and the pre-tool hook delivers the same rules for the same path.
3. After step 2, on a store-authority fixture, a freshness candidate made inside a convergence view becomes the same harvested document proposal as before the step.
4. After step 2, on a pre-store fixture: a queued owner-rule capture is still kept after 2 days and after 31 days, with `knowledge_store_migration_pending`; after apply, intake writes it to the store; a capture past the bound is refused with a visible attention item.
5. Before step 3, the store-side undo on a copy of a repository that still holds owner-rule files, with an isolated store. `knowledge-store-migration-backup-check.test.ts` covers it in a fixture. On 2026-12-04 it ran on a copy of argo, whose checkout holds 4 rule files because its cleanup has not merged, with the CLI from source, an isolated home and user state directory, a bare remote beside the copy, Git hooks off, and a `gh` shim:
   - `lervo knowledge rules` listed 4 rules before the move. Plan `kmp_cdc4b995bea8bf1ca0d4f02f` held 40 items, 4 of them owner rules. Apply passed `store_authority`, `store_bytes`, `item_count`, and `inbound_links`, and `lervo knowledge rules` listed 4 after it.
   - `status --backup` found 40 of 40 files whole and 4 of 4 rules unchanged and active. After the owner retired one rule and restated another in the store, it named both.
   - `lervo knowledge rules restore` with the plan digest as evidence, and the backed-up text stated again, brought both back. `status --backup` then found 4 of 4 unchanged and active. Each rule's sha256 in the store equals its backed-up file and its file at the copy's `HEAD`.
   - With one backed-up file changed on purpose, `status --backup` exited 1 and named it.
6. flemo and shiflo, on copies only, with an isolated `LERVO_USER_STATE_DIRECTORY` and `HOME`, a remote that points nowhere, Git hooks disabled, and a `gh` shim first on `PATH` that answers `[]`: `lervo upgrade --knowledge-store` plans the move. The rules counted before (rule files at the base, items in open publication pull requests, and queued owner-rule candidates and captures) equal the rules the plan imports plus those still queued. The shim means this run does not exercise importing an open publication pull request; neither repository has one, and the migration tests cover that import.
