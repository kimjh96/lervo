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

The record that marks a skill as Lervo-generated is `state.generated` in the practice state under `.lervo/state`, which Git does not track. A plan includes a skill only on a host whose practice state records it as generated with a matching content hash. On any other host, or when the hash differs, the skill is user-owned and stays.

## Phases

1. **Plan**, read only. Inventory every item under a "Moves" root by its Lervo ownership record. List every repository document that links to a planned item, including under `docs/specifications/` subfolders. Record `knowledge.migration.recorded` with `phase: planned`. Sena posts the plan in the main room, then applies, and reports after.
2. **Apply.**
   - Write a backup archive of every planned file, with its bytes and hash, under the project's store directory as `backups/<planId>/`.
   - Import each item into the store, and its Git history (`git log --follow` over the file) as store history: one entry per commit with SHA, time, and author identity hash ([privacy](events.md#imported-git-history)).
   - Set the repository's authority to `store` and record `phase: applied`.
   - Import is keyed by item ID and content hash, so applying the same plan again changes nothing.
3. **Verify.** Every planned item's store bytes equal its repository blob, and item counts match. Every inbound link resolves through the alias table. Then the six checks in [the baseline](../../../evidence/quality/knowledge-store-baseline.md#verification). Record `phase: verified` with each check's result. A failed check leaves the authority at `store` and is reported. Restore is the way back.
4. **Cleanup pull request**, one per repository. It deletes the moved files, sets `knowledge.authority: store` in `.lervo/knowledge/policy.yaml` for CI and fresh clones, writes the Prettier frozen list, and rewrites each inbound link as `` `lervo:<kind>/<item-id>` `` with the item's title. In lervo it also makes the AGENTS.md changes below. A link inside user-owned content is rewritten only in this reviewed pull request, never by a background writer, so invariant 5 holds.

## Migration window

Until apply sets a repository's authority to `store`, every writer, including publication, keeps writing that repository as it does today, and every reader reads the repository. After apply, writers write only the store and readers read only the store. Files still in the repository before the cleanup pull request merges are ignored by readers. A repository therefore never has a mix of two sources, and no repository loses rules while others wait.

## Repository checks

- **B1:** `check-generated-instructions.mjs` treats a missing folder as zero rules. PR 1 makes it fail on a missing folder in repository mode. In store mode it fails when a file appears under `docs/instructions/generated/`.
- **B2:** `format-ownership.mjs` treats a missing normalization folder as no records. PR 1 makes it fail on a missing folder in repository mode. Store mode is defined under [Prettier](#prettier).
- **B3:** the 64-item limit that counts the `AGENTS.md` chain together with the rules goes away with the folder bound. PR 2 replaces it with `contextCharacterLimit` and tests that every rule over the limit is named.
- **B4:** `docs:check` does not read `docs/specifications/` subfolders. PR 5 extends it to them before any cleanup pull request, so a rewritten or broken link there fails.
- **B5:** PR 2 adds a test for the omission list that replaces `instruction_catalog_overflow`. PR 1 adds an end-to-end Lervo find test over the store. PR 4 removes `instructionCapacityParking` and tests that nothing parks.
- The CI step `lervo knowledge lint --json` runs in store mode without a store. It checks repository policy, layout, links, the frozen list, and that no moved item reappears.
- Old events and epochs name rules by repository path. The store keeps an alias from each moved item's former path to its item ID.

## Prettier

The cleanup pull request changes no document bytes, because invariant 5 and the owner's decision leave user-owned content untouched in every repository.

- It writes a Lervo-managed block in `.prettierignore` listing every path Prettier skips today. The exact list comes from `lervoLifecycleOwnedFormatPaths`; a rough count in lervo is 1,610.
- A pull request that changes a listed path must delete that path's entry in the same pull request. Prettier then formats the file like any other.
- In store mode, `format-ownership.mjs` reads that block and `.lervo/documents/`. It fails when a changed path is still listed, or when a listed path no longer exists.

The list only shrinks.

## Rollback

`lervo knowledge store restore --plan <planId>` restores every backed-up file byte for byte, sets the repository's authority back to `repository`, and records `phase: restored` with the store version it rolled back from. Reverting the cleanup pull request restores the files in Git as well. The store keeps its history, so a later apply starts from the same versions.

Inside the store, history is never rewritten. Restoring an old version writes its manifest again as a new version.

## Implementation order

Each step is its own pull request, reviewed by Orin, with CLI release intent.

1. The store, versions, single writer, conflict rule, events, `lervo knowledge rules`, `skills`, and `ack`, the authority flag, and the B1, B2, and B5 find fixes.
2. Delivery and enforcement (with Juno): adapter capabilities, the session-start set, change delivery at the next tool call with its latency measurement, the Git hooks, `PreToolUse` deny, and the B3 and B5 omission tests.
3. The Hub writer, read-only replicas, heartbeat-based reachability, provisional versions, the write outbox, and history merging.
4. Writers made authority-aware: intake, canonicalization, normalization, freshness proposals, and practice. Capacity parking removed.
5. The `lervo upgrade` knowledge-store step: plan, apply, verify, restore, history import, the alias table, store export and import, the empty-store notice in the CLI and the ADE, store-mode CI lint, the frozen list, and B4.
6. Publication, its release holds, and base catch-up removed, after all seven repositories are at `store` authority.

Then the release (Sena) and one cleanup pull request per repository, lervo first.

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
  - "Follow every applied rule under `docs/instructions/generated/`" becomes "Follow every owner rule Lervo delivers; read the current set with `lervo knowledge rules`."
