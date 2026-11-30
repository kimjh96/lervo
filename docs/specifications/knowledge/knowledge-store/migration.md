# Knowledge store migration

Status: `proposed`
As of: 2026-11-30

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

- Before planning, each host with a Hub connection reports its `state.generated` records for the repository to the Hub. The plan gathers them from every host, plus the planning host's own.
- A skill moves only when some host records it as generated with a matching content hash. Otherwise it is user-owned and stays.
- After apply, practice refuses to create or update a store skill whose name matches a skill in the repository, and records `knowledge.write.failed` with `failureCode: skill_name_taken`. The provider therefore never discovers one skill while the index shows another under the same name.

## Phases

1. **Plan**, read only. Inventory every item under a "Moves" root by its Lervo ownership record. Also list knowledge that is not yet on the base branch:
   - every open `lervo/knowledge-outputs` pull request and the items its head changes;
   - rule candidates held by the Hub (regression item 29) or locally, and parked rules.

   List every repository document that links to a planned item, including under `docs/specifications/` subfolders. Record `knowledge.migration.recorded` with `phase: planned`. Sena posts the plan in the main room, then applies, and reports after.

2. **Apply.**
   - Write a backup archive of every planned file, with its bytes and hash, under the project's store directory as `backups/<planId>/`.
   - Import each item into the store from its source: the base tree, the open publication pull request's head, or the candidate store. A candidate imports in its current state, so an accepted rule is a rule and a pending candidate stays pending.
   - Import each base-tree item's Git history (`git log --follow` over the file) as store history: one entry per commit with SHA, time, and author identity hash ([privacy](events.md#imported-git-history)).
   - Set the repository's authority to `store` and record `phase: applied`.
   - Close each open publication pull request with a comment that names the plan, because its items are now in the store.
   - Open the cleanup pull request (phase 4). Until it merges, attention reports `knowledge_cleanup_pending` with its age.
   - Import is keyed by item ID and content hash, so applying the same plan again changes nothing.
3. **Verify.** Every planned item's store bytes equal its source bytes, and the store's item count equals the plan's, including items from publication pull requests and candidates. Every inbound link resolves through the alias table. Then the six checks in [the baseline](../../../evidence/quality/knowledge-store-baseline.md#verification). Record `phase: verified` with each check's result. A failed check leaves the authority at `store` and is reported. Restore is the way back.
4. **Cleanup pull request**, one per repository, opened at apply. It deletes the moved files, sets `knowledge.authority: store` in `.lervo/knowledge/policy.yaml` for CI and fresh clones, writes the Prettier frozen list, and rewrites each inbound link as `` `lervo:<kind>/<item-id>` `` with the item's title. In lervo it also makes the AGENTS.md changes below. A link inside user-owned content is rewritten only in this reviewed pull request, never by a background writer, so invariant 5 holds.

## Migration window

Until apply sets a repository's authority to `store`, every writer, including publication, keeps writing that repository as it does today, and every reader reads the repository. After apply, writers write only the store and readers read only the store. Files still in the repository before the cleanup pull request merges are ignored by readers. A repository therefore never has a mix of two sources, and no repository loses rules while others wait.

## Authority precedence

Two flags name a repository's authority. The store-side authority decides what readers and writers use on every host. `knowledge.authority` in `.lervo/knowledge/policy.yaml` is for readers without a store: CI and a fresh clone.

They disagree in two windows: after apply until the cleanup pull request merges, and during a restore until its revert merges. In those windows `lervo knowledge lint` reports `knowledge_authority_pending` with the open pull request and its age. Outside them, a disagreement fails `lervo knowledge lint` with `knowledge_authority_mismatch`.

## Repository checks

- **B1:** `check-generated-instructions.mjs` treats a missing folder as zero rules. PR 1 makes it fail on a missing folder in repository mode. In store mode it fails when a file appears under `docs/instructions/generated/`.
- **B2:** `format-ownership.mjs` treats a missing normalization folder as no records. PR 1 makes it fail on a missing folder in repository mode. Store mode is defined under [Prettier](#prettier).
- **B3:** the 64-item limit that counts the `AGENTS.md` chain together with the rules goes away with the folder bound. PR 2 replaces it with `contextCharacterLimit` and tests that every rule over the limit is named.
- **B4:** `docs:check` does not read `docs/specifications/` subfolders. PR 5 extends it to them before any cleanup pull request, so a rewritten or broken link there fails.
- **B5:** PR 2 adds a test for the omission list that replaces `instruction_catalog_overflow`. PR 1 adds an end-to-end Lervo find test over the store. PR 4 removes `instructionCapacityParking` and tests that nothing parks.
- The CI step `lervo knowledge lint --json` runs in store mode without a store. It checks repository policy, layout, links, the frozen list, and that no moved item reappears.
- In store mode, CI lint does not read `history-acceptance.json`. Only background baseline assessment reads it (`baseline.ts`, `historical-obligations.ts`), and after apply it reads the store's copy.
- Old events and epochs name rules by repository path. The store keeps an alias from each moved item's former path to its item ID.

## Prettier

The cleanup pull request changes no document bytes, because invariant 5 and the owner's decision leave user-owned content untouched in every repository.

- It writes a Lervo-managed block in `.prettierignore` listing every path Prettier skips today. The exact list comes from `lervoLifecycleOwnedFormatPaths`; a rough count in lervo is 1,610.
- A pull request that changes a listed path must delete that path's entry in the same pull request. Prettier then formats the file like any other.
- In store mode, `format-ownership.mjs` reads that block and `.lervo/documents/`. It fails when a changed path is still listed, or when a listed path no longer exists. "Changed" means changed since the merge base with `main` in CI, and staged locally.

The list only shrinks.

## Rollback

`lervo knowledge store restore --plan <planId>` records `phase: restored` with the store version it rolls back from. What else it does depends on the cleanup pull request:

- **Not yet merged:** restore closes it, restores every backed-up file byte for byte in the checkout, and sets the store-side authority back to `repository`. The files never left the base branch.
- **Already merged:** restore opens a pull request that reverts it, built from the backup. The store-side authority stays `store` until that revert reaches the base branch; only then is `phase: restored` recorded and the authority becomes `repository`. Readers never face a base branch without the files while the authority says `repository`. The store keeps its history, so a later apply starts from the same versions.

Inside the store, history is never rewritten. Restoring an old version writes its manifest again as a new version.

## Implementation order and documents

[The rollout](rollout.md) lists the six implementation pull requests and the documents each one updates.
