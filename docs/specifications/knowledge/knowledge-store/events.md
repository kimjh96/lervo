# Knowledge store events

Status: `active`
As of: 2026-12-02

These are the events of [the knowledge store](../knowledge-store.md) for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md).

Schema 19 is frozen as shipped in 0.76.0; knowledge store changes after it are schema 20. The store writes only at schema 20, which adds no event type, so a reader that announces 20 admits every field below and a 0.76.0 reader blocks activating that writer. A 0.76.0 record of schema 19 still reads: it lacks the fields marked "from schema 20". Envelope conditions keep those fields and the `rule_profile` item kind out of 19 and require `adapter` and `decision` from 20, so 19 accepts exactly what 0.76.0 writes.

Schema 20 is frozen as shipped in 0.77.0; agent memory ([ADR-0693](../../../decisions/knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md)) is schema 21, which adds no event type either. It adds the `agent_memory` item kind, the memory fields marked "from schema 21", and the `recall` trigger. From 21 an item kind is read by pattern (`^[a-z][a-z0-9_]{0,47}$`), not from a closed set: an item of a kind a later release adds folds as an opaque item, kept in the manifest digest and never delivered or listed. A writer publishes only the kinds its release knows and refuses any other as `request_invalid`. Envelope conditions keep the memory fields and any kind outside schema 20's set out of 19 and 20.

Privacy for every event: events carry IDs, hashes, counts, and enumerated reasons only. A provider session, a turn, a checkout, and a document path appear only as their sha256 (`sessionDigest`, `turnDigest`, `checkoutDigest`, `documentPathDigest`). Rule text, skill text, prompt text, command text, and author names or emails never enter an event. Content stays in CAS.

## Writes

### `knowledge.version.published`

- **Required fields:** `projectId`, `version`, `manifestDigest`, `baseVersion`, `requestId`, `writer` (`local` or `hub`), `ruleSetDigest`, and `itemChanges`, each with item ID, kind (`rule_profile`, a rule's lifecycle profile, from schema 20; `agent_memory`, an agent's memory entry, from schema 21; any kind of the pattern is read from schema 21), `added`, `changed`, or `removed`, and the new `contentHash` (`null` for a removal).
- **Failure meaning:** none. A write request without a matching version did not happen.

### `knowledge.write.held`

- **Required fields:** `projectId`, `requestId`, `capturedAt`, `reason` (`hub_unreachable`, `writer_busy`, or `budget_exceeded`).
- **Failure meaning:** the write is waiting, not lost. It is sent in local order when the reason clears.

### `knowledge.write.failed`

- **Required fields:** `projectId`, `requestId`, `origin` (`owner` or `lervo`), `failureCode` (`base_superseded` for a Lervo-derived write whose owner text changed, or any write whose rule profile changed since its base; `request_invalid`; `skill_name_taken`; or `content_invalid`), `retryable`.
- **Failure meaning:** the write did not apply. A retryable failure retries with backoff; any other failure becomes attention that needs no owner action.

## Conflicts and merges

### `knowledge.store.conflict.recorded`

- **Required fields:** `projectId`, `itemId`, `publishedVersion`, `requestId`, `baseVersion`, `afterRequestIds`. Both sides are owner requests; a Lervo-derived write never conflicts.
- **Failure meaning:** none. The writer resolves it at once with `knowledge.store.conflict.resolved`; the later owner statement is in effect.

### `knowledge.store.conflict.resolved`

- **Required fields:** `projectId`, `itemId`, `chosenContentHash`, `discardedContentHash`, `version`.
- **Failure meaning:** none. The chosen text is the later owner statement in the writer's receipt order; the discarded text stays in history and can be restored.

### `knowledge.store.merged`

- **Required fields:** `projectId`, `fromHistories`, `resolvedItems`, `conflictItems`.
- **Failure meaning:** none. Each conflict item also gets `knowledge.store.conflict.recorded`.

## Rule lifecycle

These events implement the rule lifecycle in [the rule lifecycle contract](rule-lifecycle.md) under [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md#rule-lifecycle). Each transition is also a `knowledge.version.published` write.

### `knowledge.rule.state_changed`

- **Required fields:** `projectId`, `ruleId`, `version`, `fromState` (`null` for a new rule), `toState` (`active`, `dormant`, `superseded`, or `retired`), `by` (`owner` or `lervo`), `reason` (`stated`, `used_again`, `unused`, `scope_unmatched`, `imported`, `newer_statement`, `conflict_check`, `merged`, `owner_said`, `scope_gone`, or `restored`), `supersededBy` (a rule ID or `null`), and `evidenceRefs` (event IDs, the conflict check's version, or the sha256 digests of the sentences it matched; at least one when `by` is `lervo`).
- **Failure meaning:** a rule whose state changed without this event did not change. A rule never leaves `active` without it. Lervo makes every transition on evidence (`by: lervo`), and the schema refuses one with no `evidenceRefs`; it tells the owner after the fact; `by: owner` marks a transition the owner stated. `merged` is the reason of a source rule that a merge supersedes.

### `knowledge.rule.weight_changed`

- **Required fields:** `projectId`, `ruleId`, `version`, `fromWeight`, `toWeight` (`required`, `normal`, or `reference`), `by` (`owner` or `lervo`), `reason` (`stated`, `violations`, `violations_stopped`, or `unused`), and `evidenceRefs` (the violation events, or the event of the owner statement; at least one when `by` is `lervo`).
- **Failure meaning:** none. Each change is told to the owner after the fact with its undo. A Lervo change without evidence is refused by the schema. `unused` is reserved until use is measurable ([rule lifecycle](rule-lifecycle.md#measurement)).

### `knowledge.notice.recorded`

- **Required fields:** `projectId`, `noticeId`, `eventRefs` (the lifecycle events the line reports), `channel` (`learned_notice`, `ade_notice`, `lead_delivery`, or `none`), `state` (`shown` or `unseen`; always `unseen` when `channel` is `none`).
- **Failure meaning:** absence means it is unknown whether the owner saw the line. `unseen` means no channel showed it within 24 hours after the lead's delivery was tried.

### `knowledge.rule.violation_observed`

- **Required fields:** `projectId`, `ruleId`, `source` (`check_failed`, `review_finding`, or `owner_restated`), and `evidenceRef` (the check result ID, the review finding ID, or the owner turn's `turnDigest`).
- **Where:** the host knowledge store, through `recordKnowledgeRuleViolation`, which refuses a rule the store does not hold. A `required` raise checks its evidence only there, so a violation written to a repository's event store never counts. One observation is one event: its ID comes from the rule, source, and evidence, not its time, and a raise counts distinct observations only, so seeing the same check result or finding again adds nothing.
- **Failure meaning:** absence is no evidence that the rule was kept. Lervo counts only violations that it observed.

## Delivery

### `knowledge.delivery.recorded`

- **Required fields:** `sessionDigest`, `agentId` (`null` from schema 20 for a session no Lervo agent identity names, such as the owner's own terminal), `adapter` (from schema 20: the adapter whose hook delivered, such as `claude`; a record without it counts under `unknown`), `turnDigest`, `version`, `trigger` (`session_start`, `prompt`, `tool_call`, `gate`, or, from schema 21, `recall`, a delivery an agent asked for), `decision` (from schema 20: `context`, or `deny` when the call was refused with the loaded rules as its reason), `selectedRuleIds`, `loadedRuleIds`, `omittedRules` each with its item ID and reason (`character_limit` or `not_applicable`), and `outputCharacters`. From schema 21, optional: `selectedMemoryIds`; `loadedMemory`, each with its item ID, `form` (`subject` for its subject line, `text` for its text), and `anchors` (`none`, `current`, `stale`, or `unknown` when the check could not finish); and `omittedMemory`, each with its item ID and reason (`character_limit`, `not_applicable`, or `against_canon` for an entry an owner rule or an accepted decision overrides). Memory IDs and states only, never memory text.
- **Failure meaning:** a turn without this record has an unknown delivery, never a delivered one. A delivery that selected no rule and no memory entry writes no record.

### `knowledge.delivery.observed`

- **Required fields:** `sessionDigest`, `turnDigest`, `version`, `observedRuleIds`, `unknownRuleIds`, and `evidence` (`provider_transcript_match`). From schema 21, optional: `observedMemoryIds` and `unknownMemoryIds`, the same for loaded memory entries.
- **Failure meaning:** absence means injection is unknown. An adapter that cannot observe injection never writes `observed`.

### `knowledge.delivery.acknowledged`

- **Required fields:** `sessionDigest`, `agentId`, `version`, `ruleSetDigest`, `appliedRuleIds`. From schema 21, optional: `appliedMemoryIds`, the memory entries the agent says it applied.
- **Failure meaning:** none. It proves the agent saw the change; a rule is `used` only when this list or an action rationale names it.

### `knowledge.action.checked`

- **Required fields:** `actor` (`agent` or `unmanaged`), `sessionDigest` when the actor is an agent, `checkoutDigest`, `action` (`commit`, `push`, `merge`, or `claim`), `enforcementPoint` (`provider_hook`, `git_hook`, or `lervo_cli`), `acknowledgedRuleSetDigest`, `currentRuleSetDigest`, `outcome` (`allowed`, `held`, or `failed_open`), and `versionVerification` (`verified` or `unverified`).
- **Failure meaning:** `held` means the action did not run. `failed_open` means the gate could not reach Lervo within its timeout and let the action run. `unverified` means the Hub was unreachable and the action ran against the last replicated version. A failed-open hook that cannot write this event leaves no record; the next Lervo call on that checkout reports the gap.

### `knowledge.proposal.recorded`

- **Required fields:** `projectId`, `proposalId`, `documentPathDigest`, `kind` (`freshness`, `normalization`, or `canonicalization`, which needs schema 21; the writer that last contributed to the proposal), `state` (`stored`, `offered`, `applied`, `declined`, or `aged`), `sessionDigest` for `offered` and `declined`, and for `applied` when a session was offered or applied the proposal, `commitSha` for `applied`, and `reasonCode` for `declined` (`out_of_scope`, `incorrect`, or `superseded`).
- **When:** each state is defined in [delivery](delivery.md#proposals-for-repository-documents).
  - `stored` is written by harvest in the version that stores the proposal.
  - `offered` is written once per session and version of the proposal's content, after the hook holds the offer.
  - `applied` is written in the version that removes the proposal. `commitSha` is the commit that last changed the document in the convergence checkout. A commit that applied it by hand has no session.
  - `declined` with `out_of_scope` is written alone. With `incorrect` or `superseded`, it is written in the version that removes the proposal.
  - `aged` is written once per lifetime of the proposal item, 7 days after the first version that stored it after its last removal.
  - Pruning a proposal past the per-document cap writes no proposal event; its version's `itemChanges` records the removal.
- **Privacy:** the path appears only as `documentPathDigest` and the session only as `sessionDigest`. No document text, merge result, or command enters the event.
- **Failure meaning:** none for the event itself. `aged` also raises `knowledge_proposal_aged` attention. A missing `offered` means the offer is unknown, not that none was made: a hook that could not record it still gave the text. A missing `applied` for a commit that holds the proposal means settlement has not run in the convergence checkout yet; the next worker turn records it.

The offer record beside these events is host-private state, not an event: [delivery](delivery.md#offer-record) defines its fields, privacy, and failure meaning. This step adds no event type and no schema version.

## Intake

### `knowledge.intake.turn.dropped`

- **Required fields:** `projectId`, `turnRef`, `reason` (`queue_full`, `budget_exceeded`, or `expired`), `queueDepth`.
- **Failure meaning:** the turn was never evaluated for owner rules. Before ADR-0687 this happened without a record.

## Migration

### `knowledge.migration.recorded`

- **Required fields:** `projectId`, `repositoryId`, `planId`, `phase` (`planned`, `applied`, `verified`, or `restored`), `itemCount`, `planDigest`, and `storeVersion`. A `restored` record also has `restoredFromVersion`. A `verified` record also has `checks`, each with its ID and `passed` or `failed`.
- **Failure meaning:** a phase without its record did not complete. A failed check leaves the repository at its current authority.

## Imported Git history

Each imported commit keeps its SHA, commit time, `authorIdentityHash`, and `identityKeyId`. The hash is an HMAC-SHA256 of the author email under the store's identity key, which is never written to an event. Each history creates its key once, beside the store with owner-only permissions. An export does not carry it: with one host ([ADR-0694](../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md)) there is no host key to encrypt it to, so the importing host keeps its own key for new entries. When two histories merge, the writer's key is used for new entries, and old entries keep their hash and `identityKeyId`. Hashes are comparable only under the same key. Author names and emails are not stored, so they never reach the Hub.
