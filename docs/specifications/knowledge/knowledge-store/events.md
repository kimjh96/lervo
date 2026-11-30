# Knowledge store events

Status: `proposed`
As of: 2026-11-30

These are the events of [the knowledge store](../knowledge-store.md) for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md).

Privacy for every event: events carry IDs, hashes, counts, and enumerated reasons only. Rule text, skill text, prompt text, command text, and author names or emails never enter an event. Content stays in CAS.

## Writes

### `knowledge.version.published`

- **Required fields:** `projectId`, `version`, `manifestDigest`, `baseVersion`, `writer` (`local` or `hub`), `provisional` (boolean), and `itemChanges`, each with item ID, kind, and `added`, `changed`, or `removed`.
- **Failure meaning:** none. A write request without a matching version did not happen.

### `knowledge.write.held`

- **Required fields:** `projectId`, `requestId`, `capturedAt`, `reason` (`hub_unreachable`, `writer_busy`, or `budget_exceeded`).
- **Failure meaning:** the write is waiting, not lost. It is sent in local order when the reason clears.

### `knowledge.write.failed`

- **Required fields:** `projectId`, `requestId`, `failureCode`, `retryable`.
- **Failure meaning:** the write did not apply. A retryable failure retries with backoff; any other failure becomes attention that needs no owner action.

## Conflicts and merges

### `knowledge.store.conflict.recorded`

- **Required fields:** `projectId`, `itemId`, `publishedVersion`, `requestId`, `baseVersion`.
- **Failure meaning:** none. The published text stays in effect until the owner chooses.

### `knowledge.store.conflict.resolved`

- **Required fields:** `projectId`, `itemId`, `chosenContentHash`, `discardedContentHash`, `version`.
- **Failure meaning:** none. Only an owner statement resolves a conflict; the discarded text stays in history.

### `knowledge.store.merged`

- **Required fields:** `projectId`, `fromHistories`, `resolvedItems`, `conflictItems`.
- **Failure meaning:** none. Each conflict item also gets `knowledge.store.conflict.recorded`.

## Delivery

### `knowledge.delivery.recorded`

- **Required fields:** `sessionId`, `agentId`, `turnId`, `version`, `trigger` (`session_start`, `prompt`, `tool_call`, or `gate`), `selectedRuleIds`, `loadedRuleIds`, `omittedRuleIds` each with a reason (`character_limit`, `not_applicable`), and `outputCharacters`.
- **Failure meaning:** a turn without this record has an unknown delivery, never a delivered one.

### `knowledge.delivery.observed`

- **Required fields:** `sessionId`, `turnId`, `version`, `injection` per loaded rule ID (`observed` or `unknown`), and `evidence` (an enumerated adapter evidence kind).
- **Failure meaning:** absence means injection is unknown. An adapter that cannot observe injection never writes `observed`.

### `knowledge.delivery.acknowledged`

- **Required fields:** `sessionId`, `agentId`, `version`, `appliedRuleIds`.
- **Failure meaning:** none. It proves the agent saw the change; a rule is `used` only when this list or an action rationale names it.

### `knowledge.action.checked`

- **Required fields:** `sessionId` or `checkoutId`, `action` (`commit`, `push`, `merge`, or `claim`), `enforcementPoint` (`provider_hook`, `git_hook`, or `lervo_cli`), `acknowledgedVersion`, `latestVersion`, `outcome` (`allowed` or `held`), and `versionVerification` (`verified`, `unverified`, or `provisional`).
- **Failure meaning:** `held` means the action did not run. `unverified` means the Hub was unreachable and the action ran against the last replicated version.

## Intake

### `knowledge.intake.turn.dropped`

- **Required fields:** `projectId`, `turnRef`, `reason` (`queue_full`, `budget_exceeded`, or `expired`), `queueDepth`.
- **Failure meaning:** the turn was never evaluated for owner rules. Before ADR-0687 this happened without a record.

## Migration

### `knowledge.migration.recorded`

- **Required fields:** `projectId`, `repositoryId`, `planId`, `phase` (`planned`, `applied`, `verified`, or `restored`), `itemCount`, `planDigest`, and `storeVersion`. A `restored` record also has `restoredFromVersion`. A `verified` record also has `checks`, each with its ID and `passed` or `failed`.
- **Failure meaning:** a phase without its record did not complete. A failed check leaves the repository at its current authority.

## Imported Git history

Each imported commit keeps its SHA, commit time, and `authorIdentityHash`, an HMAC-SHA256 of the author email under a per-project key that the store holds and never writes to an event or an export. Author names and emails are not stored, so they never reach the Hub.
