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

Remove the knowledge code that predates the store. Keep `lervo upgrade`'s move of a pre-store repository into the store, and make that move one-way. Lervo commits nothing to a repository on its own: what it would have committed becomes a store proposal.

### What is removed

[The removal map](../../../specifications/knowledge/knowledge-store/pre-store-removal.md) names every module, its callers, and what kept code needs from it.

1. **Knowledge publication:** the publisher, its GitHub forge, the merge and release holds of ADR-0686, publication repair, base catch-up, and their wiring, about 6,100 lines. The migration calls none of its entry points. The helpers kept code still imports move first: the Git runner and supersession head into supersession, and `ghRunner` into a neutral module.
2. **Owner rules read from rule files, and the gates built on them:** the file branches of the rule readers and of context, the file writers, the rule-deletion commit gate, acknowledgement against the checkout's rule files, the folder capacity hold and 64-file limit, and the repository-mode branches of the CI scripts. The migration reads the base tree's rule files with its own parsers and calls none of these. The convergence-view branch of the write route stays, renamed `view`.
3. **The owner-rule restore watch** (`owner-rule-restore.ts`). It runs only inside publication repair.
4. **Lervo's own commits to the repository** (product owner, 2026-12-04). Publication carried more than knowledge to `origin`. After lervo moved to the store on 2026-12-03, Lervo still made 9 commits there by 2026-12-04 in the background: hook launcher refreshes from the host follower's `lervo upgrade --apply`, and canonical knowledge applications from convergence. Three reached `origin/main`. The other six are on no branch. Without publication none would arrive. Lervo therefore stops committing to a repository on its own. A change to a reviewed document becomes a document proposal (`knowledge-store-document-proposal.ts`) that the commit gate offers when an agent's staged change includes the document. The terminal hook refresh commits nothing. Today it rewrites the tracked launcher, `.lervo/generated/terminal-hooks/runtime-v2.mjs` and its `.json`, whose bytes change with each CLI release (axli and argo), and the provider hook entries in the partly user-owned `.claude/settings.json` (invariant 5). Step 2 makes the tracked launcher a stub whose bytes change only with the hook contract and that loads its code from the installed Lervo, as the host-local runtime of [ADR-0539](../../execution/providers/hooks/0539-keep-the-terminal-hook-runtime-host-local-behind-a-tracked-launcher.md) already does. A change the contract does need stays in the working tree for whoever ran the upgrade. A change a command makes, such as `lervo upgrade --apply` or `lervo knowledge instruction bridge`, stays in the working tree for whoever ran it to commit. The only Lervo commit left is the cleanup commit of a move that an owner or agent runs on purpose. [The removal map](../../../specifications/knowledge/knowledge-store/pre-store-removal.md#4-lervos-own-commits-to-the-repository) gives every commit producer its new path.
5. **The way back from the store:** `lervo knowledge store restore` and its restore-only code. Restore returns a repository to `repository` authority, and after items 1 to 4 nothing reads or writes that authority. It also writes owner-rule bytes into a repository. The move is therefore one-way. `lervo knowledge rules restore <rule-id>` is a different command and stays.

### What stays

- **The move:** `lervo upgrade --apply --knowledge-store` and `lervo knowledge store plan|apply|verify|status|export|import`, with the inventory, history import, the alias table, verify's four checks, and the cleanup pull request.
- **Reading a pre-store repository and its open publication pull requests at plan time**, through the migration's own parsers and forge. Apply still closes those pull requests; nothing reopens them.
- **Shared code:** the effect guard, the commit helper for a move's local cleanup commit, the base-branch helper, and, until the Hub removal, supersession, continuity, the convergence owner host, and the publication settings they read.
- **Authority:** the store-side value, where `repository` now only means "not moved yet", the empty-host notice, and the authority agreement lint.
- **Events:** the schemas of `knowledge.publication.repaired` and of `knowledge.migration.recorded` with `phase: restored` stay registered, so old events still parse. Nothing writes them.

### A repository that has not moved

flemo, shiflo, and plen move to the store before step 4. Their plans import no owner rule, so each move is the authority change and a cleanup pull request. After that, no repository on this Mac is pre-store. A repository found later without a move, such as a new clone of digimon, is pre-store until apply sets `store`:

- Delivery, session start, and `lervo knowledge rules` deliver no owner rules from its files. They say: "This repository's Lervo knowledge has not moved to the Lervo store yet. `lervo upgrade --apply --knowledge-store` moves it." Attention reports `knowledge_store_migration_pending`.
- The capture queue works as it does today. An owner turn captured there gets one visible attention item per session: the turn is not kept as a rule until the repository moves. Nothing is written to the repository or the store.
- Convergence runs no stage that writes knowledge there. Canonicalization, normalization, freshness, and back links wait, and their status names `knowledge_store_migration_pending`. Nothing is lost: each result is derived again after the move.

Step 2 ships the attention item and the waiting stages, because they stop Lervo's commits there. The attention item shows where the repository delegated background knowledge work. The delivery notice and the capture rule wait for step 4, since rule files are read and written until then.

### Reversibility

ADR-0561 asks for a reversible effect. The move stays reversible where the knowledge now lives:

- Apply still writes the byte-exact backup under `backups/<planId>/` in the project's store directory, and keeps it. `lervo knowledge store status --plan <planId> --backup` reads it and the store and changes neither. It checks every file's sha256 against the plan's `contentHash`, names each missing or changed file, and exits 1 when one is. It also lists each moved owner rule whose text or lifecycle state differs from what the move brought.
- Store history is never rewritten. A rule the store retired, superseded, or made dormant after the move comes back with `lervo knowledge rules restore <rule-id>`. A rule whose text a later statement changed gets its backed-up bytes back with `lervo knowledge rules restore <rule-id> --text-from-backup <planId>`, which runs only on a backup the check finds whole and writes through the owner writer. The agent who ran the move, or the product owner, runs these steps after the backup check passes.
- No command writes a whole earlier version again. It would also remove rules the owner stated after the move, and a rule's state may change only with its reason and event, so a whole-version write is not an undo that loses nothing.
- A failed verify keeps `store` authority, and `lervo upgrade` reports it as Lervo debt with the failed checks. Apply is idempotent, so applying the plan again imports what is missing. It repeats the move and does not undo it. A wrong item is corrected by a new write, not by returning to files.
- The cleanup pull request is reviewed. Until it merges, the moved files stay on the base branch.

The product owner accepted this decision on one condition: before restore is deleted, a test proves the store-side undo on a copy. The test moves a repository that holds owner rules, retires one and restates another in the store, undoes both with the steps above, and shows that every owner rule's bytes equal its backed-up file and its pre-move file, with the same count. The backup check and that test land before step 5 ([the removal map](../../../specifications/knowledge/knowledge-store/pre-store-removal.md#verification) records the run on a copy of argo), and step 5 deletes restore only after they pass.

What is not reversible any more is the return to `repository` authority. That return would need the file readers that this decision removes, and it would write rule bytes into a repository.

## Alternatives considered

- **Wait until all seven repositories move, as ADR-0687 said.** flemo, shiflo, and plen have no owner-rule files, and digimon is not on this Mac. Waiting keeps two branches in every rule path for no rule. Rejected.
- **Keep `lervo knowledge store restore`.** It would need the file readers, the file writers, and the gates to stay, so it would keep everything this decision removes. Rejected.
- **Keep a pre-store route that holds owner captures until the move.** The queue captures every owner turn, not only rules, and evicts its oldest when full. A route that holds 32 captures would fill within an hour of work and then refuse ordinary messages. It would be new machinery for three repositories that hold no owner rule. Moving them first costs one policy change and one cleanup pull request each. Rejected.

## Implementation order

Each step is its own pull request with CLI release intent and Bora's review. They ship in batched releases (`rule_4506ba89`).

1. #1053 lands first. It keeps local `main` at `origin/main` and holds Lervo's effects on a base with commits of other origin.
2. Lervo stops committing to the repository on its own (item 4). Background effects become store proposals, the tracked launcher becomes a contract-stable stub, and a hook refresh leaves any change in the working tree.
   - **No commit and no proposal for the delegation** (2026-12-24). The resident no longer untracks `.lervo/knowledge/convergence-delegation.json`, and no proposal replaces that commit. `lervo init` already ignores the file, so only plen and axli-lab-1 still track it. A tracked delegation works as an ignored one does, and anyone may run `git rm --cached` on it. A proposal would ask people to act on a file that harms nothing. The loader still restores the file where an older Lervo's untracking commit is pulled.
3. Publication removed, with `restoreOwnerRulesChangedWithoutWords` and its notices; #1053's local-base alignment moves to the resident cycle. It landed before step 2 at the owner's priority (2026-12-04); the last publications and what they carried are in [the removal map](../../../specifications/knowledge/knowledge-store/pre-store-removal.md). Meanwhile, Sena moves flemo, shiflo, and plen (#1089 lets their plans run).
4. Rule-file reading, the file writers, and the gates removed, and the pre-store notice added, once flemo, shiflo, and plen are at `store` authority.
5. `lervo knowledge store restore` removed, after the backup check and the undo test on a copy have landed (#1088).

The paused Hub removal (`lervo/hub-removal-paused-556d2a88c`) touches many of the same files: the publication wiring in `knowledge-convergence-ownership.ts`, `loop.ts`, and `loop-options.ts`, continuity, and four owner-rule files (`instruction-capture-attention.ts`, `knowledge-instruction-capture-command.ts`, `durable-instruction-apply.ts`, and `durable-instruction-resolution.ts`). Whichever lands second rebases. Supersession, continuity, the convergence owner host, and the publication settings they read stay for that removal.

[The removal map](../../../specifications/knowledge/knowledge-store/pre-store-removal.md#documents) lists the documents each step updates.

## Verification

[The removal map](../../../specifications/knowledge/knowledge-store/pre-store-removal.md#verification) lists the checks for each step. In short: every package and the CLI build, typecheck, and pass scoped tests; lervo, argo, and axli keep the same rule-set digest and delivery; Lervo makes no background commit; flemo, shiflo, and plen are at `store` before step 4; the store-side undo is proven on a copy before restore goes; and on copies of flemo and shiflo, `lervo upgrade --knowledge-store` plans the move with the rule count unchanged.

## Consequences

- One path reads and writes owner rules: the store.
- Lervo opens no knowledge pull request and makes no commit of its own in any repository, except the cleanup commit of a move someone runs.
- Lervo's document changes reach a repository only when an agent applies a proposal in its own commit. A document nobody touches keeps its proposal, and `knowledge_proposal_aged` reports it after 7 days (ADR-0687).
- A pre-store repository gets no owner rules or convergence until it moves, and says so.
- A moved repository cannot be returned to rule files. Its undo is in the store.
- `lervo knowledge convergence owner publish` and `lervo knowledge store restore` no longer exist. This is a breaking CLI change.
