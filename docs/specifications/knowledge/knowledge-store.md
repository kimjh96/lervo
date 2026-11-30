# Knowledge store contract

Status: `proposed`
As of: 2026-11-30

This specification holds the events, repository checks, migration, rollback, and delivery order for [ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), which moves Lervo knowledge out of the repository into the Lervo store. [The baseline](../../evidence/quality/knowledge-store-baseline.md) holds the numbers before the change and the checks that end it.

## Events

Every event carries IDs and hashes only. Rule text, prompt text, and command text never enter an event; rule text stays in CAS.

### `knowledge.version.published`

- **Required fields:** `projectId`, `version`, `manifestDigest`, `baseVersion`, `writer` (`local` or `hub`), and `itemChanges`, each with item ID, kind, and `added`, `changed`, or `removed`.
- **Failure meaning:** none. If a write request has no matching version, the write did not happen.

### `knowledge.write.held`

- **Required fields:** `projectId`, `requestId`, `capturedAt`, `reason` (`hub_unreachable`, `writer_busy`, or `budget_exceeded`).
- **Failure meaning:** the write is waiting, not lost. It is sent again in capture order when the reason clears.

### `knowledge.write.failed`

- **Required fields:** `projectId`, `requestId`, `failureCode`, `retryable`.
- **Failure meaning:** the write did not apply. A retryable failure retries with backoff; any other failure becomes attention without owner action.

### `knowledge.delivery.recorded`

- **Required fields:** `sessionId`, `agentId`, `turnId`, `version`, `trigger` (`session_start`, `prompt`, `tool_call`, or `gate`), the rule IDs in each of `selected`, `loaded`, and `injected`, and `omittedRuleIds`, each with its reason.
- **Failure meaning:** a turn without this record has an unknown delivery, never a delivered one.

### `knowledge.delivery.acknowledged`

- **Required fields:** `sessionId`, `agentId`, `version`, `appliedRuleIds`.
- **Failure meaning:** none. An acknowledgement proves the agent saw the change. A rule counts as `used` only when this record or an action rationale names it.

### `knowledge.action.held`

- **Required fields:** `sessionId`, `action` (`commit`, `push`, `merge`, or `claim`), `acknowledgedVersion`, `latestVersion`.
- **Failure meaning:** the action did not run. The agent acknowledges and runs it again.

### `knowledge.intake.turn.dropped`

- **Required fields:** `projectId`, `turnRef`, `reason` (`queue_full`, `budget_exceeded`, or `expired`), `queueDepth`.
- **Failure meaning:** the turn was never evaluated for owner rules. Today this happens without a record.

### `knowledge.store.merged`

- **Required fields:** `projectId`, `fromHistories`, `resolvedItems` (rebuildable items settled by later capture), `conflictItems` (owner rules and corrections changed differently on both sides).
- **Failure meaning:** none. It records how two histories became one when a standalone project joined a Hub that already had a history for it. Each conflict item stays open as `knowledge_store_conflict` attention, and both texts are delivered marked as conflicting, until the owner picks one.

### `knowledge.store.conflict.resolved`

- **Required fields:** `projectId`, `itemId`, `chosenVersion`, `discardedVersion`, `resolvedBy` (`owner`).
- **Failure meaning:** none. Only an owner statement resolves a conflict; the discarded text stays in history.

## Repository checks

- `check-generated-instructions.mjs` and `format-ownership.mjs` treat a missing folder as zero today (Orin's regression list B1 and B2). Before migration, both fail when the folder is missing in repository mode. In store mode, `check-generated-instructions.mjs` fails when a generated rule file appears in the repository.
- Prettier skips normalized documents by reading `.lervo/knowledge/document-normalizations/`. The cleanup pull request writes the skipped paths into `.prettierignore`, so no document byte changes. Later edits to those documents are ordinary agent changes that Prettier formats.
- The CI step `lervo knowledge lint --json` runs in store mode. It checks repository policy, layout, links, and that no moved item reappears, and it needs no store.
- `knowledge.authority: store` in `.lervo/knowledge/policy.yaml` tells the CLI, CI, and a fresh clone which mode the repository is in. The cleanup pull request sets it.
- Old events and epochs name rules by repository path and byte hash. The store keeps an alias from each moved item's former path to its item ID, so `docs/instructions/generated/rule_<id>.md` in an old event resolves to the store item as it was at that time.

## Migration

`lervo upgrade` gains a knowledge-store step, run per registered repository in this order: lervo, axli, argo, plen, flemo, digimon, shiflo. Each repository goes through four phases.

1. **Plan**, read only. Inventory every Lervo-managed item by its ownership record: generated rule frontmatter with `lervo.durableInstruction`, normalization and lineage sidecars, and catalog files. Anything without a Lervo ownership record is user-owned and stays out of the plan. List every repository document that links to a planned item. Sena shows the plan in the main room before apply.
2. **Apply.** Write a backup archive of every planned file, with its bytes and hash, under the project's store directory as `backups/<planId>/`. Import each item into the store. Import each item's Git history (`git log --follow` over the file) as store history: one entry per commit, keeping commit SHA, time, and author. Import is keyed by item ID and content hash, so applying the same plan again changes nothing.
3. **Verify.** Every planned item's store bytes equal its repository blob. Item counts match. Every inbound link resolves through the alias table. Then the five checks in [the baseline](../../evidence/quality/knowledge-store-baseline.md#verification).
4. **Cleanup pull request**, one per repository. It deletes the moved files, sets `knowledge.authority: store`, writes the `.prettierignore` entries, and rewrites each inbound link to a moved item as `` `lervo:<kind>/<item-id>` `` with the item's title. In lervo it also changes AGENTS.md invariant 4 as ADR-0687 states.

Until the cleanup pull request merges, readers prefer the store and fall back to repository files; writers already write only to the store. A link inside user-owned content is rewritten only in that reviewed pull request, never by a background writer, so AGENTS.md invariant 5 holds.

## Rollback

`lervo knowledge store restore --plan <planId>` restores every backed-up file byte for byte, sets `knowledge.authority: repository`, and records the store version it rolled back from. Reverting the cleanup pull request restores the files in Git as well. The store keeps its history, so a later apply starts from the same versions.

Inside the store, history is never rewritten. Restoring an old version writes its manifest again as a new version.

## Implementation order

Each step is its own pull request, reviewed by Orin, with CLI release intent.

1. The store, versions, the single writer in standalone mode, the events above, `lervo knowledge rules` and `lervo knowledge ack`, dual read, and the B1 and B2 check fixes.
2. Delivery: the version on every delivery, the full set at session start, change injection at the next tool call, the consequential-action gate, and the adapter capability (with Juno).
3. The Hub writer, read-only replicas, the write outbox, and the unreachable behavior.
4. Writers redirected to the store: intake, canonicalization, normalization, freshness, and practice. Publication, its holds, and base catch-up removed.
5. The `lervo upgrade` knowledge-store step, `lervo knowledge store export` and `import` for moving a store between hosts without a Hub, and the empty-store notice in the CLI and the ADE: plan, apply, verify, restore, history import, the alias table, and store-mode CI lint.

Then the release (Sena) and one cleanup pull request per repository, lervo first.

## Documents to update

Each pull request updates what it makes true:

- [Repository knowledge compilation](../../specs/repository-knowledge-compilation.md) and its [exchange section](../../specs/repository-knowledge-compilation/validation-and-exchange.md#exchange), including completion criterion 10.
- [Cross-host ownership](../../specs/background-knowledge-convergence/runtime/ownership-and-activation/cross-host-ownership.md).
- [The knowledge pipeline](../../architecture/repository-knowledge/knowledge-pipeline.md).
- [Storage authority](../../architecture/system/project-and-storage/storage-authority.md).
- AGENTS.md invariant 4 and its bootstrap line, in the lervo cleanup pull request.
