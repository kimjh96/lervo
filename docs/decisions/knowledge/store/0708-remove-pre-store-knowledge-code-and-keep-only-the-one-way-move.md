# ADR-0708: Remove pre-store knowledge code and keep only the one-way move into the store

Status: `accepted` (by the product owner on 2026-12-04, with the condition under [Reversibility](#reversibility))
Decision date: 2026-12-04
Amends: [ADR-0687](0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (the migration window, the rollback, and the condition on its last implementation step)
Completes the supersession by ADR-0687 of: [ADR-0594](../maintenance/0594-keep-knowledge-publication-moving-and-apply-owner-rules-on-every-host.md), [ADR-0596](../maintenance/0596-recover-knowledge-publication-from-failed-checks.md), [ADR-0603](../maintenance/0603-derive-knowledge-publication-from-repository-policy-and-judge-it-by-content.md), [ADR-0607](../maintenance/0607-read-what-is-published-from-github-pull-request-heads.md), [ADR-0684](../documents/capture/0684-bound-the-owner-rule-folder-by-what-context-delivers.md), [ADR-0686](../maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md), and the publication part of [ADR-0610](../maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md)
Applies: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice), [ADR-0694](../../coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) (one Mac, no Hub)

## Context

ADR-0687 moved Lervo knowledge out of the repository into the Lervo store. The owner rule `rule_73ebb907` places that store under the Lervo home, one store per project. ADR-0687 kept the old code for the migration window: knowledge publication, owner rules read from `docs/instructions/generated/`, and the gates built on those files. Its last step removes publication "after all seven repositories are at `store` authority".

On 2026-12-04, this Mac's state was:

| Repository | Authority               | Rule files at `HEAD`                        | Open `lervo/knowledge-outputs` pull request | Captures in the checkout's queue |
| ---------- | ----------------------- | ------------------------------------------- | ------------------------------------------- | -------------------------------- |
| lervo      | `store`, plan verified  | 0                                           | none                                        | 32                               |
| argo       | `store`, plan verified  | 4 (cleanup not merged; readers ignore them) | none                                        | 0                                |
| axli       | `store`, plan applied   | 0                                           | none                                        | 8                                |
| flemo      | `repository`, no store  | 0                                           | none                                        | 0                                |
| shiflo     | `repository`, no store  | 0                                           | none (#112 merged)                          | 0; 1 held decision               |
| plen       | `repository`, no store  | 0                                           | none                                        | 0                                |
| digimon    | no checkout on this Mac | —                                           | —                                           | —                                |

The host knowledge worker serves only lervo, argo, and axli ([ADR-0706](../repository/source-intake/0706-share-one-repository-scan-across-a-knowledge-worker-cycle.md)). The pre-store code therefore serves three repositories that hold no owner-rule files. It still costs maintenance and risk:

- Publication does not check authority. It runs wherever publication settings are configured, store-mode repositories included.
- Every reader and writer of owner rules has two branches, one for files and one for the store. Each change to delivery, intake, or the gates is made and tested twice.
- `lervo knowledge store restore` puts a repository back under `repository` authority and writes owner-rule bytes into it. That contradicts ADR-0687's rule that owner rules live only in the store.

We mapped each pre-store path, its callers, and whether the migration uses it. The map is below.

## Decision

Remove the knowledge code that predates the store. Keep `lervo upgrade`'s move of a pre-store repository into the store, and make that move one-way.

### What is removed

**1. Knowledge publication** (about 6,100 lines in `packages/repository-knowledge-runtime/src`, plus wiring):

- The publisher: `knowledge-publication.ts` (`publishKnowledgeOutputs`) and its `-head`, `-tip`, `-body`, `-standing`, `-pull-patches`, `-history`, `-tracking`, `-state`, `-wait`, `-failure`, `-conflict`, `-checks`, `-scope`, `-supersession`, `-unpublished`, `-git` (with base catch-up, `syncLocalBaseAfterPublication`), `-policy`, `-forge`, `-settings`, and `-readiness` modules.
- The GitHub forge: `knowledge-publication-github*.ts`.
- The merge and release holds of ADR-0686: `knowledge-publication-merge.ts`, `knowledge-publication-release-hold.ts`, the CLI `releaseTrainHold`, and `apps/cli/src/host-follow-release-wake.ts` with its call in the host-follow cycle.
- Publication repair: `knowledge-publication-repair*.ts`.
- The wiring: `createKnowledgePublisher` in `apps/cli` and `apps/node-runtime` (`knowledge-convergence-ownership.ts`), the loop's `publish` option, the `publish` action of `lervo knowledge convergence owner`, `unpublishedKnowledgeCommits` in `workspace-base.ts`, the `knowledge_publication` attention kind and its producers, and `knowledge-publication-step.ts`.

Callers: the host resident, `lervo knowledge worker`, the node-runtime knowledge loop, `lervo knowledge convergence owner publish`, attention, and workspace base reads. The migration calls none of these entry points.

**2. Owner rules read from rule files, and the gates built on them:**

- The repository branch of the readers in `knowledge-store-reads.ts` (`repositoryRuleNames`, and the file branches of `listKnowledgeRules`, `readKnowledgeRule`, `readDeliverableKnowledgeRules`, and `listKnowledgeSkills`), and the folder fallback after `store-owner-rules.ts` returns `null`.
- The folder readers in context: `generatedInstructionPaths` (`packages/context/src/instruction-sources.ts`), the file branch of `applied-instruction-context.ts`, `listGeneratedDurableInstructions`, and the folder text in `instruction-routes.ts` and `knowledge-query-command.ts`.
- `retainDeliveredRuleTexts` (repository mode only) in `terminal-knowledge-enforcement.ts`.
- The file writers: the `repository` route of `knowledgeOwnerWriteRoute`, the file apply and commit in `durable-instruction-apply.ts`, the base-branch wait in `durable-instruction-auto-apply.ts`, and the file retire in `apps/cli/src/durable-instruction-retire.ts`.
- The gates: the rule-deletion commit gate (`knowledge-rule-deletion-gate.ts`), acknowledgement against `checkoutRuleSetDigest`, the folder capacity hold (`instruction-capacity-hold.ts`), the 64-file limit (`generated-instruction-capacity.ts` and its layout callers), and `instruction_catalog_overflow`.
- The repository-mode branches of `scripts/quality/check-generated-instructions.mjs` and `scripts/quality/lib/format-ownership.mjs`.

Callers: session start and the pre-tool hook, memory delivery, `lervo knowledge rules`, `ack`, `query`, `instruction intake` and `retire`, the Git commit gate, the background auto-apply in the host resident and the worker, layout checks, and CI scripts. The migration calls none of these. It reads the base tree's rule files through `git` with its own parsers.

**3. The owner-rule restore watch:** `owner-rule-restore.ts` (`restoreOwnerRulesChangedWithoutWords`, `withOwnerRuleWatchLock`, `noteOwnerRuleWrites`), its notices `owner_rule_changed_without_words` and `owner_rule_restored`, and its commit trailer. It runs only inside publication repair. The file apply and file retire hold its lock and note their writes, and they go with item 2. Once the store holds owner rules, it returns `store_authority` and watches nothing.

**4. The way back from the store:** `lervo knowledge store restore` and its modules, `knowledge-store-migration-restore.ts`, `-restore-pull.ts`, `-restore-carry.ts`, `-restore-files.ts`, and `-revert.ts` (about 1,070 lines). This includes reopening publication pull requests and `KNOWLEDGE_STORE_RESTORE_READY`. Restore returns a repository to `repository` authority, and after items 1 to 3 nothing reads or writes that authority. It also writes owner-rule bytes into a repository. The move is therefore one-way. See [Reversibility](#reversibility).

### What stays

- **The move:** `lervo upgrade --apply --knowledge-store` and `lervo knowledge store plan|apply|verify|status|export|import`. This covers the inventory and its decisions, history import, the alias table, verify's four checks, and the cleanup pull request with the frozen list.
- **Reading a pre-store repository:** the plan reads `docs/instructions/generated/` and the other moved roots from the base tree. It parses each rule with `knowledgeRuleProfile` and lists queued owner-rule candidates with `listDurableInstructionCandidates`. The path constant `GENERATED_DURABLE_INSTRUCTION_DIRECTORY` stays as the alias path and the former path of each moved rule.
- **Open publication pull requests at plan time:** the migration's own forge (`knowledge-store-migration-forge.ts`) still lists `lervo/knowledge-outputs` pull requests, imports what their heads hold, and closes them at apply. Before publication is deleted, `ghRunner`, `Runner`, and the error type they throw move into a module the migration owns. The branch name becomes a migration constant for the old branch it reads. No pull request is reopened.
- **Shared code outside publication:** `knowledge-effect-guard.ts`, `knowledge-effect-commit.ts`, and `checkout-base-branch.ts` serve the cleanup pull request's local commit and other Lervo effects. They stay. Knowledge supersession (`knowledge-supersession*.ts`) also serves the repository replica. It leaves with the Hub removal, not here.
- **Authority:** `knowledgeAuthority` keeps the store-side value. `repository` now only means "not moved yet". The empty-host notice and the authority agreement lint (`knowledge_authority_pending`, `knowledge_authority_mismatch`) stay.
- **Events:** the schemas of `knowledge.publication.repaired` and of `knowledge.migration.recorded` with `phase: restored` stay registered, so old events still parse. Nothing writes them.

### A repository that has not moved

Until apply sets `store`, a repository is pre-store:

- Delivery, session start, and `lervo knowledge rules` deliver no owner rules from its files. They say: "This repository's Lervo knowledge has not moved to the Lervo store yet. `lervo upgrade --apply --knowledge-store` moves it." Attention reports `knowledge_store_migration_pending`.
- An owner-rule capture there takes the `held` route with reason `knowledge_store_migration_pending`. It stays in the capture queue, and apply writes it to the store, as the migration contract already does with queued candidates. Nothing is written to the repository, and nothing is dropped.
- Convergence runs no stage that writes knowledge there. It has nowhere to write until the store exists, and normalization results are derived again after the move.

No agent loses a rule it receives today: flemo, shiflo, and plen hold no rule files and no open publication pull request.

### Reversibility

ADR-0561 asks for a reversible effect. The move stays reversible where the knowledge now lives:

- Apply still writes the byte-exact backup under `backups/<planId>/` in the project's store directory, and keeps it.
- Store history is never rewritten. `lervo knowledge store revert --to <version>` writes the items of an earlier version again as a new version, so a rule changed or removed after the move comes back. It is an ordinary write, recorded like any other.
- The plan and apply are idempotent. A failed verify keeps `store` authority, and `lervo upgrade` reports it as Lervo debt with the failed checks. The fix is to apply the plan again, or to correct the store, not to return to files.
- The cleanup pull request is reviewed. Until it merges, the moved files stay on the base branch.

The product owner accepted this decision on one condition: before restore is deleted, a test proves the store-side undo on a copy. The test moves a repository that holds owner rules, changes and removes rules in the store, reverts the store to the applied version, and shows that every owner rule's bytes equal its backed-up file and its pre-move file, with the same count. Step 3 adds `revert` and that test first, and deletes restore only in the same pull request after they pass.

What is not reversible any more is the return to `repository` authority. That return would need the file readers that this decision removes, and it would write rule bytes into a repository.

## Alternatives considered

- **Wait until all seven repositories move, as ADR-0687 said.** flemo, shiflo, and plen have no owner-rule files, and digimon is not on this Mac. Waiting keeps two branches in every rule path for no rule. Rejected.
- **Keep `lervo knowledge store restore`.** It would need the file readers, the file writers, and the gates to stay, so it would keep everything this decision removes. Rejected.
- **Move flemo and shiflo first, then remove.** The removal does not depend on their move, and their move does not need anything removed. Sena moves them in their own order.

## Implementation order

Each step is its own pull request with CLI release intent and Bora's review. The three ship in one batched release (`rule_4506ba89`).

1. Publication and the owner-rule restore watch removed. `ghRunner` moves first.
2. Rule-file reading, the file writers, and the gates removed, and the pre-store route and notice added.
3. `lervo knowledge store revert` and the undo test on a copy added, then `lervo knowledge store restore` removed.

The paused Hub removal (`lervo/hub-removal-paused-556d2a88c`) touches six of the same files: `instruction-capture-attention.ts`, `knowledge-instruction-capture-command.ts`, `durable-instruction-apply.ts`, `durable-instruction-resolution.ts`, and two tests. Whichever lands second rebases. Supersession stays for that removal.

Documents updated with the code: [migration](../../../specifications/knowledge/knowledge-store/migration.md) (the migration window and rollback), [rollout](../../../specifications/knowledge/knowledge-store/rollout.md) (step 6), [delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (the rule-deletion gate and the restore watch), [durable-instruction intake](../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md), and the ADRs named above, each marked `superseded` with a link to this decision.

## Verification

1. Every package and the CLI build, typecheck, and pass their scoped tests. No test is run as a full suite on the owner's Mac.
2. lervo, argo, and axli: `lervo knowledge rules` lists the same rule-set digest before and after, and the pre-tool hook delivers the same rules for the same path.
3. flemo and shiflo, on copies only, with an isolated `LERVO_USER_STATE_DIRECTORY` and `HOME`, a remote that points nowhere, and Git hooks disabled: `lervo upgrade --knowledge-store` plans the move. The rules counted before (rule files at the base, items in open publication pull requests, and queued owner-rule candidates) equal the rules the plan imports plus those still queued.

## Consequences

- One path reads and writes owner rules: the store.
- Lervo opens no knowledge pull request and makes no Lervo commit for knowledge in any repository.
- A pre-store repository gets no owner rules or convergence until it moves, and says so.
- A moved repository cannot be returned to rule files. Its undo is in the store.
- `lervo knowledge convergence owner publish` and `lervo knowledge store restore` no longer exist. This is a breaking CLI change.
