# Knowledge store migration

Status: `active`
As of: 2026-12-01

This page defines how each registered repository moves to [the knowledge store](../knowledge-store.md) under [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), and how the move is undone.

## Inventory

Every tracked `.lervo/**` root found in lervo, axli, and argo on 2026-11-30, plus `docs/knowledge/`, has one decision. The plan phase fails on a tracked root missing from this table instead of guessing.

| Root                                                                    | Decision                            | Reason                                                                                                                                                                                      |
| ----------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/instructions/generated/`                                          | Moves                               | Owner rules                                                                                                                                                                                 |
| `.lervo/knowledge/concepts/`                                            | Moves                               | Knowledge catalog (one tracked file in lervo)                                                                                                                                               |
| `.lervo/knowledge/document-normalizations/`                             | Moves                               | Normalization results (1,247 in lervo, 36 in argo)                                                                                                                                          |
| `.lervo/knowledge/source-lineage/`                                      | Moves                               | Citations and relations (256 in lervo)                                                                                                                                                      |
| `.lervo/knowledge/history-acceptance.json`                              | Moves                               | The owner-accepted lifecycle baseline is knowledge lifecycle state; the store keeps it as an owner decision item                                                                            |
| `docs/knowledge/`                                                       | Moves where Lervo generated it      | A generated publication root ([ADR-0524](../../../decisions/knowledge/repository/source-intake/0524-keep-user-documents-out-of-the-generated-publication-root.md)); a user file there stays |
| Learned skills under `.agents/skills/` or `.claude/skills/`             | Moves only with an ownership record | See [Learned skills](#learned-skills)                                                                                                                                                       |
| `.lervo/knowledge/policy.yaml`, `.lervo/knowledge/document-layout.yaml` | Stays                               | `docs:check` and CI read them without a store                                                                                                                                               |
| `.lervo/knowledge/instruction-bridges/`                                 | Stays                               | Records the `CLAUDE.md` bridge a provider reads by path                                                                                                                                     |
| `.lervo/generated/terminal-hooks/`                                      | Stays                               | The hook launcher a provider runs by path                                                                                                                                                   |
| `.lervo/project.yaml`, `.lervo/.gitignore`                              | Stays                               | Repository identity and ignore rules                                                                                                                                                        |
| `.lervo/roles/`                                                         | Stays                               | Reviewed role definitions that AGENTS.md tells agents to author and `lervo role validate` checks                                                                                            |
| `.lervo/verifications/`                                                 | Stays                               | Verification definitions, canonical under invariant 4                                                                                                                                       |
| `.lervo/environment-sources/`, `.lervo/environment-targets/`            | Stays                               | Environment manifests AGENTS.md tells agents to read                                                                                                                                        |
| `.lervo/search-retrieval-plan-bundles/`                                 | Stays                               | Reviewed search plans an operator activates                                                                                                                                                 |
| `.lervo/deliberations/`, `.lervo/research/`                             | Stays                               | Reviewed deliberation and research policy                                                                                                                                                   |
| `.lervo/documents/`                                                     | Stays where present                 | The ownership registry of repository bytes (`user`, `managed_blocks`, `lervo_generated`) that invariant 5 and `format-ownership.mjs` depend on; untracked in lervo today                    |

### Learned skills

The record that marks a skill as Lervo-generated is `state.generated` in the practice state under `.lervo/state`, which Git does not track, so it may live on a host other than the one running the upgrade.

- [ADR-0694](../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub, so the plan reads the planning host's own `state.generated` records, which on one Mac are all of them.
- A skill moves only when a record names its `.agents/skills/<name>/SKILL.md` path with a matching content hash, and its directory holds only that file. Otherwise it is user-owned and stays. Its `.claude/skills/<name>` link leaves with it.
- After apply, practice refuses to create or update a store skill whose name matches a skill in the repository, and records `knowledge.write.failed` with `failureCode: skill_name_taken`. The provider therefore never discovers one skill while the index shows another under the same name.

## Phases

1. **Plan**, read only for the repository. Inventory every item under a "Moves" root of the base branch by its Lervo ownership record. Also list knowledge that is not yet on the base branch:
   - every open `lervo/knowledge-outputs` pull request and the items its head adds, changes, or deletes;
   - owner-rule candidates in this host's capture queue. They stay queued; once apply sets `store`, intake writes them to the store in their current state. Capacity parking no longer exists (rollout step 4).

   List every repository document on the base branch that links to a planned item, including under `docs/specifications/` subfolders. The plan is a document in the store's CAS, named by its digest (`planDigest`); it holds each item's former path, which is the alias table, and each item's Git history. Record `knowledge.migration.recorded` with `phase: planned`. Sena posts the plan in the main room, then applies, and reports after.

2. **Apply.**
   - Write a backup archive of every planned file, with its bytes and hash, under the project's store directory as `backups/<planId>/`.
   - Import each item into the store from its source: the base tree or the open publication pull request's head, at most 256 item changes per version. An owner rule keeps its rule ID and a learned skill its name's item; any other item is `<kind>_<digest of its former path>`. An owner rule arrives with its lifecycle profile and `knowledge.rule.state_changed` (`by: lervo`, `reason: imported`, the plan digest as evidence) in the same version, unless the store already keeps a profile for it.
   - Import each base-tree item's Git history (`git log --follow` over the file) as store history: one entry per commit with SHA, time, and author identity hash ([privacy](events.md#imported-git-history)).
   - Set the repository's authority to `store` and record `phase: applied`.
   - Close each open publication pull request with a comment that names the plan, because its items are now in the store, but only while its head is still the commit the plan imported. A pull request whose head moved, such as one another host pushed to, is left open and reported.
   - Open the cleanup pull request (phase 4). Until it merges, attention reports `knowledge_cleanup_pending` with its age.
   - Import is keyed by item ID and content hash, and each version's request ID comes from the plan, so applying the same plan again changes nothing. The plan names no store version, so planning again after an interrupted import gives the same plan and apply resumes it. Interrupted after `applied`, apply run again closes the publication pull requests and opens the cleanup pull request it has not yet; `lervo upgrade --apply --knowledge-store` does the same for a plan with no verify in its current cycle.
   - A plan can be applied again after a restore. Each apply after a restore starts a new cycle: its phase events are its own (their identity includes the number of restores before), and its cleanup and restore branches end in `-r<n>`, so a reapply never reads an earlier cycle's events or pull requests as its own.
   - Apply refuses with `knowledge_store_convergence_pending` until canonicalization and normalization store their results as proposals (plan item `pli_cd614736`, [rollout](rollout.md)); that follow-up sets `KNOWLEDGE_STORE_CONVERGENCE_PROPOSALS_STORED`. Apply also refuses when planning again gives another plan than the one posted (`knowledge_store_migration_plan_stale`) or the plan has a blocker.
3. **Verify.** Apply verifies at once. `store_authority` fails unless the repository's store authority came from this plan, because a cleanup merged without it would delete what readers still read. The other checks compare the store as this cycle's apply left it, so a rule edited or retired since then fails nothing: `store_bytes` (every planned item's store bytes equal its source bytes), `item_count` (the store holds as many of the plan's items as it planned, including items from publication pull requests), and `inbound_links` (every inbound link resolves through the alias table to a stored item). The six checks in [the baseline](../../../evidence/quality/knowledge-store-baseline.md#verification) measure agents over days; Sena records each measured result with `lervo knowledge store verify --plan <planId> --check <check-id>=passed|failed`, using `change_to_delivery`, `hit_rate_per_turn`, `same_version_everywhere`, `hub_or_network_down`, `freshness_throughput`, and `regression_list`. A check not yet measured is reported as pending, never as passed. Each verify records `phase: verified` with every result so far. A failed check leaves the authority at `store` and is reported; `lervo upgrade` shows it as Lervo debt. Restore is the way back.
4. **Cleanup pull request**, one per repository, opened at apply from branch `lervo/knowledge-store-cleanup-<planId>`, built from the plan's base revision in a temporary worktree. It deletes the moved files, sets `knowledge.authority: store` in `.lervo/knowledge/policy.yaml` for CI and fresh clones, writes the Prettier frozen list, and rewrites each inbound Markdown link as its text followed by ``(`lervo:<kind>/<item-id>`, "<title>")``. In lervo, Sena adds the AGENTS.md changes of [the rollout](rollout.md#documents-to-update) to that branch before it merges; Lervo does not rewrite AGENTS.md text itself. A link inside user-owned content is rewritten only in this reviewed pull request, never by a background writer, so invariant 5 holds.

## Running it

`lervo upgrade --apply --knowledge-store` runs plan, apply, and verify as its `knowledge_store` stage, after the event writer stage, because the store writes schema 20. Without `--knowledge-store` the stage only reports the repository's authority, so a host follower's routine upgrade never moves a repository; Sena migrates one repository at a time in the order of ADR-0687. Each step also runs alone: `lervo knowledge store plan`, `apply --plan <planId>`, `verify`, `restore`, and `status`.

## Migration window

Until apply sets a repository's authority to `store`, every writer, including publication, keeps writing that repository as it does today, and every reader reads the repository. After apply, writers write only the store and readers read only the store. Files still in the repository before the cleanup pull request merges are ignored by readers. A repository therefore never has a mix of two sources, and no repository loses rules while others wait.

## Authority precedence

Two flags name a repository's authority. The store-side authority decides what readers and writers use on every host. `knowledge.authority` in `.lervo/knowledge/policy.yaml` is for readers without a store: CI and a fresh clone.

They disagree in two windows: after apply until the cleanup pull request merges, and during a restore until its revert merges. In those windows `lervo knowledge lint` reports `knowledge_authority_pending` with the cleanup branch and the age since apply. Outside them, a disagreement fails `lervo knowledge lint` with `knowledge_authority_mismatch`. A host whose store never recorded a migration for a repository whose policy says `store` is a fresh host: lint warns `knowledge_store_empty_host`, and delivery, session start, and `lervo knowledge rules` say the host has no Lervo knowledge yet ([the store contract](../knowledge-store.md#a-host-without-a-store)).

## Repository checks

- **B1:** `check-generated-instructions.mjs` treated a missing folder as zero rules. PR 5 makes it fail on a missing folder in repository mode; in store mode it fails when a file appears under `docs/instructions/generated/`.
- **B2:** `format-ownership.mjs` treated a missing normalization folder as no records. PR 5 makes it fail on a missing folder in repository mode. Store mode is defined under [Prettier](#prettier).
- **B3:** the 64-item limit that counts the `AGENTS.md` chain together with the rules goes away with the folder bound. PR 2 replaces it with `contextCharacterLimit` and tests that every rule over the limit is named.
- **B4:** `docs:check` did not read `docs/specifications/` subfolders. PR 5 checks the links of every specification there, so a rewritten or broken link fails; the size bounds stay on entrypoints and lifecycle documents.
- **B5:** PR 2 adds a test for the omission list that replaces `instruction_catalog_overflow`. PR 1 adds an end-to-end Lervo find test over the store. PR 4 removes `instructionCapacityParking` and tests that nothing parks.
- The CI step `lervo knowledge lint --json` runs in store mode without a store. It checks repository policy, layout, links, the frozen list (`knowledge_frozen_list_missing`, `knowledge_frozen_list_stale`), and that no file appears under a moved root (`knowledge_moved_item_reappeared`). On a host that has the project's store, lint also compares the two authorities.
- In store mode, CI lint does not read `history-acceptance.json`. Only background baseline assessment reads it (`baseline.ts`, `historical-obligations.ts`), and after apply it reads the store's copy.
- Old events and epochs name rules by repository path. The applied plan keeps an alias from each moved item's former path, and each companion such as a skill link, to its item ID.

## Prettier

The cleanup pull request changes no document bytes, because invariant 5 and the owner's decision leave user-owned content untouched in every repository.

- It writes a Lervo-managed block in `.prettierignore`, between `# lervo:begin knowledge-format-frozen schema=1` and `# lervo:end knowledge-format-frozen`, listing every path Prettier skips today. The list is what `lervoLifecycleOwnedFormatPaths` derives, less the moved files: every path the document ownership registry does not mark `user`, and every normalization record's output. A rough count in lervo is 1,610.
- A pull request that changes a listed path must delete that path's entry in the same pull request. Prettier then formats the file like any other.
- In store mode, `format-ownership.mjs` reads that block and `.lervo/documents/`. `format:check` fails when a changed path is still listed, or when a listed path no longer exists. "Changed" means changed since the merge base with `origin/main` when `CI` is set, and staged otherwise.

The list only shrinks.

## Rollback

`lervo knowledge store restore --plan <planId>` records `phase: restored` with the store version it rolls back from. What else it does depends on the cleanup pull request:

- **Not yet merged, and nothing the repository gets back changed in the store since apply:** restore closes it, puts each backed-up file of the base branch back where the checkout lacks it, and sets the store-side authority back to `repository`. The files never left the base branch. A file the checkout holds with other bytes may be someone's work and is kept and reported, never overwritten.
- **Already merged, or the store changed an owner rule or learned skill since apply:** restore closes an open cleanup and opens one pull request from `lervo/knowledge-store-restore-<planId>`. It reverts a merged cleanup's merge commit with every backed-up file of the base branch written over the revert byte for byte. It writes back, or deletes, each owner rule whose text or lifecycle the store changed since apply, and each learned skill the store wrote or removed, so nothing stated or learned after the move is lost. The store-side authority stays `store` until the base branch holds everything the store changed since apply, so owner rules can still be stated in the store meanwhile. Each run compares the state the store expects with what the repository holds, at every path of a rule or skill the store touched since apply. That state includes what a later change undid: a rule added and removed again expects no file, and a lifecycle changed and changed back expects the applied bytes. While the restore pull request is open, restore adds one commit with what its branch lacks on top of the branch's head, pushed only while that head is unchanged. It never rewrites the branch, so a commit someone else pushed, such as a conflict resolution, stays. Once the restore pull request has merged, what the base branch lacks goes in a follow-up pull request from `lervo/knowledge-store-restore-<planId>-carry`, built from the base branch and extended the same way. A restore pull request closed without merging is not a refusal: running restore again is asking for it again, so that run opens a new one from the base branch. A follow-up closed without merging is a reviewer's refusal: restore reports `restore_declined`, exits non-zero, and opens no other follow-up until that one is reopened or the base branch matches the store. Restore records `phase: restored`, and the authority becomes `repository`, only once the base branch holds all of it. If the store changes between that comparison and the record, restore compares again, up to three times, and otherwise refuses with `knowledge_store_migration_restore_raced` and records nothing. Readers never face a base branch without the files while the authority says `repository`. The store keeps its history, so a later apply starts from the same versions.

A rule goes back as the store delivers it: its text, with the state, weight, and dormancy reason of its current `rule_profile` written into its `lervo.durableInstruction` frontmatter, where the repository's delivery reads them. A rule retired, superseded, or made dormant in the store therefore does not come back active. A rule whose lifecycle changed and changed back writes nothing. A moved skill goes back to the path it moved from, even if the store renamed it, so the repository never holds two copies. A skill new since apply goes to `.agents/skills/<name>/SKILL.md`, with a `.claude/skills/<name>` link when the moved skills had one.

Restore writes only paths the plan read from the base branch. An item that a publication pull request added or changed stays in that pull request: restore reopens each one apply closed, while its head is still the one it imported. For one GitHub will not reopen, restore reports the pull request and the files only it held; their bytes stay in the store's history and on the closed pull request's branch.

Restore reports every other item the store changed since apply, by kind and reason, and does not write it: a kind the repository regenerates or never held as a file, such as a document proposal or normalization result; a rule whose frontmatter cannot hold its lifecycle or whose profile cannot be read, whose text goes back unchanged; a skill without a readable name; and a removed item with no base-branch path. An item the store removed that came from a publication pull request is still in that pull request, and merging it after restore reopens it brings the item back; the report and the restore pull request say so. A host without the plan's backup, such as one that imported the store, restores from the store's own bytes and the plan's base revision.

Inside the store, history is never rewritten. Restoring an old version writes its manifest again as a new version.

## Implementation order and documents

[The rollout](rollout.md) lists the six implementation pull requests and the documents each one updates.
