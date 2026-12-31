# Knowledge store events

Status: `active`
As of: 2026-12-06

These are the events of [the knowledge store](../knowledge-store.md) for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md).

Schema 19 is frozen as shipped in 0.76.0; knowledge store changes after it are schema 20. The store writes only at schema 20, which adds no event type, so a reader that announces 20 admits every field below and a 0.76.0 reader blocks activating that writer. A 0.76.0 record of schema 19 still reads: it lacks the fields marked "from schema 20". Envelope conditions keep those fields and the `rule_profile` item kind out of 19 and require `adapter` and `decision` from 20, so 19 accepts exactly what 0.76.0 writes.

Schema 20 is frozen as shipped in 0.77.0; agent memory ([ADR-0693](../../../decisions/knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md)) is schema 21. It adds one knowledge store event type, `knowledge.memory.effect_recorded`, and the `agent_memory` item kind, the memory fields marked "from schema 21", and the `recall` trigger. From 21 an item kind is read by pattern (`^[a-z][a-z0-9_]{0,47}$`), not from a closed set: an item of a kind a later release adds folds as an opaque item, kept in the manifest digest and never delivered or listed. A writer publishes only the kinds its release knows and refuses any other as `request_invalid`. Envelope conditions keep the memory fields and any kind outside schema 20's set out of 19 and 20. The event types schema 21 does add, for [ADR-0696](https://github.com/kimjh96/lervo/pull/886), are [commitment events](commitment-events.md).

Schema 23 adds two things: one knowledge store event type, `knowledge.turn.rules_checked` ([pli_c15a8772](#knowledgeturnrules_checked)), and the `launch` trigger of `knowledge.delivery.recorded`, the owner rules a hosted launch put in the session's system prompt ([ADR-0728](../../../decisions/knowledge/store/0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md)). Schemas 1 through 22 reject both. Only those two are written at 23; every other store event keeps the version it was written at. Readers shipped first, in 0.87.0: a store writes either only once its repository's writer selects 23, which `lervo upgrade` activates ([ADR-0759](../../../decisions/distribution/0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md)). Below 23 it writes no `knowledge.turn.rules_checked` in its place, and a launch's delivery keeps `session_start`.

Schema 24 adds two optional fields to `knowledge.delivery.recorded`, `memoryCharacters` and `memorySelection`: how much memory a delivery gave and how long a tool hook took to choose it ([agent memory performance](agent-memory-performance.md)). It adds no event type. Schemas 1 through 23 reject both fields. Only a delivery that carries one is written at 24; every other delivery keeps the version it was written at. Readers shipped first, in 0.93.0: a store writes them once its repository's writer selects 24, which `lervo upgrade` activates ([ADR-0759](../../../decisions/distribution/0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md)), and below 24 a delivery is recorded without the two fields.

Schema 31 adds three optional fields to `knowledge.delivery.recorded`, `ruleForms`, `callKinds`, and `contextStartedAt` ([ADR-0853](../../../decisions/knowledge/store/0853-record-what-each-rule-delivery-carried-and-for-which-call.md)). It adds no event type. Schemas 1 through 30 reject them. A store writes them once its repository's writer selects 31, and below 31 a delivery is recorded without them.

Schema 34 adds one optional field to `knowledge.delivery.recorded`, `subagentDigest` ([ADR-1021](../../../decisions/knowledge/store/delivery-evidence/1021-say-which-context-of-a-session-a-delivery-went-to.md)). It adds no event type. Schemas 1 through 33 reject it. A store writes it once its repository's writer selects 34, and below 34 a delivery is recorded without it.

Schema 35 lets `knowledge.proposal.recorded` say how a proposal ended that no commit applied and no session declined ([ADR-1181](../../../decisions/knowledge/store/delivery-evidence/1181-end-an-overtaken-document-proposal-with-a-recorded-reason-and-carry-what-still-merges.md)): the state `ended`, its six reasons, and `baseHash`, `contentHash`, and `nextProposalId`. It adds no event type. Schemas 1 through 34 reject all of them. Such an event is written only once its repository's writer selects 35.

Privacy for every event: events carry IDs, hashes, counts, and enumerated reasons only. A provider session, a turn, a checkout, and a document path appear only as their sha256 (`sessionDigest`, `turnDigest`, `checkoutDigest`, `documentPathDigest`). Rule text, skill text, prompt text, command text, and author names or emails never enter an event. Content stays in CAS.

## Writes

### `knowledge.version.published`

- **Required fields:** `projectId`, `version`, `manifestDigest`, `baseVersion`, `requestId`, `writer` (`local` or `hub`), `ruleSetDigest`, and `itemChanges`, each with item ID, kind (`rule_profile`, a rule's lifecycle profile, from schema 20; `agent_memory`, an agent's memory entry, from schema 21; any kind of the pattern is read from schema 21), `added`, `changed`, or `removed`, and the new `contentHash` (`null` for a removal). `packages/repository-knowledge/src/knowledge-request-identity.ts` makes a request ID from the digest of what the request says.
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

- **Required fields:** `projectId`, `ruleId`, `version`, `fromState` (`null` for a new rule and for one whose stored profile was gone, damaged, or no rule profile), `toState` (`active`, `dormant`, `superseded`, or `retired`), `by` (`owner` or `lervo`), `reason` (`stated`, `used_again`, `unused`, `scope_unmatched`, `imported`, `newer_statement`, `conflict_check`, `merged`, `owner_said`, `ended`, `scope_gone`, or `restored`), `supersededBy` (a rule ID or `null`), and `evidenceRefs` (event IDs, the conflict check's version, or the sha256 digests of the sentences it matched; for `ended`, the digests of the ending check's answer and of each fact it cited; at least one when `by` is `lervo`). `ended` means that the [rule review](rule-lifecycle.md#the-rule-review) found the whole rule over ([ADR-1068](../../../decisions/knowledge/documents/capture/1068-review-the-rules-in-force-and-end-what-is-over.md)); a binary older than the reason refuses the event. No current code writes `scope_unmatched` or `scope_gone`. `fromState` and `toState` are both `active` only with `reason: restored`, when a restore dropped the marks on sentences that later rules had replaced or that had ended ([ADR-1063](../../../decisions/knowledge/documents/capture/1063-replace-only-the-sentences-a-later-rule-takes-the-place-of.md)).
- **Failure meaning:** a rule whose state changed without this event did not change. A rule never leaves `active` without it. Lervo makes every transition on evidence (`by: lervo`), and the schema refuses one with no `evidenceRefs`; it tells the owner after the fact; `by: owner` marks a transition the owner stated. `merged` is the reason of a source rule that a merge supersedes.

### `knowledge.rule.weight_changed`

- **Required fields:** `projectId`, `ruleId`, `version`, `fromWeight`, `toWeight` (`required`, `normal`, or `reference`), `by` (`owner` or `lervo`), `reason` (`stated`, `violations`, `violations_stopped`, or `unused`), and `evidenceRefs` (the violation events, or the event of the owner statement; at least one when `by` is `lervo`).
- **Failure meaning:** none. Each change is told to the owner after the fact with its undo. A Lervo change without evidence is refused by the schema. `unused` is reserved until use is measurable ([rule lifecycle](rule-lifecycle.md#measurement)).

### `knowledge.notice.recorded`

- **Required fields:** `projectId`, `noticeId`, `eventRefs` (the lifecycle events the line reports), `channel` (`learned_notice`, `ade_notice`, `lead_delivery`, or `none`), `state` (`shown` or `unseen`; always `unseen` when `channel` is `none`).
- **Failure meaning:** absence means it is unknown whether the owner saw the line. `unseen` means no channel showed it within 24 hours after the lead's delivery was tried.

### `knowledge.rule.violation_observed`

- **Required fields:** `projectId`, `ruleId`, `source` (`check_failed`, `review_finding`, or `owner_restated`), and `evidenceRef` (the check result ID, the review finding ID, or the owner turn's `turnDigest`). For a turn the turn judge held, `source` is `check_failed` and `evidenceRef` is the SHA-256 of the turn key and that turn's first confirmed violation of the rule, so each turn is one observation ([ADR-0744](../../../decisions/knowledge/store/0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md)).
- **Where:** the host knowledge store, through `recordKnowledgeRuleViolation`, which refuses a rule the store does not hold. A `required` raise checks its evidence only there, so a violation written to a repository's event store never counts. One observation is one event: its ID comes from the rule, source, and evidence, not its time, and a raise counts distinct observations only, so seeing the same check result or finding again adds nothing.
- **Failure meaning:** absence is no evidence that the rule was kept. Lervo counts only violations that it observed.

## Delivery

### `knowledge.delivery.recorded`

- **Required fields:** `sessionDigest`, `agentId` (`null` from schema 20 for a session no Lervo agent identity names, such as the owner's own terminal), `adapter` (from schema 20: the adapter whose hook delivered, such as `claude`; a record without it counts under `unknown`), `turnDigest`, `version`, `trigger` (`session_start`, `prompt`, `tool_call`, `gate`, or, from schema 21, `recall`, a delivery an agent asked for, or, from schema 23, `launch`, the rules a hosted launch put in the session's system prompt, counted as loaded there; below 23 such a record keeps `session_start`), `decision` (from schema 20: `context`, or `deny` when the call was refused with the loaded rules as its reason), `selectedRuleIds`, `loadedRuleIds`, `omittedRules` each with its item ID and reason (`character_limit`, or `not_applicable`, which in a `launch` record names a rule the session's earlier launch carried and this one does not), and `outputCharacters`. From schema 21, optional: `selectedMemoryIds`; `loadedMemory`, each with its item ID, `form` (`subject` for its subject line, `text` for its text), and `anchors` (`none`, `current`, `stale`, or `unknown` when the check could not finish); and `omittedMemory`, each with its item ID and reason (`character_limit`, `not_applicable`, or `against_canon` for an entry an owner rule or an accepted decision overrides). Memory IDs and states only, never memory text. Each list names at most 256 items (`KNOWLEDGE_EVENT_ITEM_LIMIT`), so a memory delivery selects at most that many entries, in its own order, and names none of the rest. A session start ranks every awake entry, so an entry ranked below 256 is named at no start while the ranking holds; the start's share holds far fewer subject lines than that. A read, action, or prompt chooses only from the entries it matches, so it can still bring such an entry's text. From schema 24, optional: `memoryCharacters`, the characters of the memory block the delivery gave (a count, never the text); and `memorySelection`, with `wallMicroseconds` and `cpuMicroseconds`, the time a tool hook spent reading and choosing agent memory for all of its calls. The hook records its deliveries after every call has chosen, so the first delivery it records after that carries the whole time, and one it records before reading memory (a carried rule part, the launch's rules, an enforcement notice) carries none; a reader still sums the deliveries of one hook (one `sessionDigest` and `turnDigest`). CPU time is the hook process's on all its threads (`process.cpuUsage`), the V8 compiler and garbage collector threads and the file-read pool included, so it can exceed wall time; time a Git child process takes is in wall time only. Only a tool hook records it: a tool hook chooses memory alone in its process, while a session start and a prompt choose it beside other hook work that the process's clocks would count too. From schema 31, optional: `ruleForms`, every rule the answer carried, the rules for every reply included, each with its `ruleId` and `form` (`full`, `title`, `id` when it was named for space, or `counted` when it was only in a count line); `callKinds`, on a delivery for tool calls, each kind of call it answered, once (`read`, `write`, `possible_write`, the action it takes, or `unknown`); and `contextStartedAt`, when the session's context was last emptied, absent when that is not known. Rule IDs, kinds, and a time only, never the rule's text or the command. From schema 34, optional: `subagentDigest`, the sha256 of the provider's ID for the subagent whose context received the answer, or `null` for the session's own context; `contextStartedAt` is then that context's start. A digest only, never the ID.
- **Failure meaning:** a turn without this record has an unknown delivery, never a delivered one. A hook that found the store held by another writer gave its rules or memory without this record, and its answer said `knowledge_delivery_unrecorded` ([delivery](delivery.md#enforcement-points)). A delivery that selected no rule and no memory entry writes no record, except an ending of rules for every reply, as [delivery](delivery.md) says, and, from schema 31, the start of an emptied context. A record without `ruleForms` or `callKinds` has unknown forms or call kinds, never whole rules or a read. A record without `contextStartedAt` proves nothing about whether the context was emptied before it. A record without `subagentDigest` went to an unknown context of its session, never proven to be the session's own, except a `launch`, which is always the session's. A record without `memoryCharacters` gave no memory or was written below schema 24. A record without `memorySelection` is a session start or prompt delivery, a tool hook's delivery recorded before it read memory or after the one that carries the time, a delivery of a session with no agent, or a record below schema 24. A tool hook that read memory and then recorded no delivery leaves its time unrecorded.

### `knowledge.delivery.observed`

- **Required fields:** `sessionDigest`, `turnDigest`, `version`, `observedRuleIds`, `unknownRuleIds`, and `evidence` (`provider_transcript_match`). From schema 21, optional: `observedMemoryIds` and `unknownMemoryIds`, the same for loaded memory entries.
- **Failure meaning:** absence means injection is unknown: the delivery still waits, or it is one that is never observed ([delivery](delivery.md#observing-injection-and-use)). A delivery the transcript never passed for a day is recorded with its items in the unknown lists. An adapter that cannot observe injection never writes `observed`.

### `knowledge.delivery.acknowledged`

- **Required fields:** `sessionDigest`, `agentId`, `version`, `ruleSetDigest`, `appliedRuleIds`. From schema 21, optional: `appliedMemoryIds`, the memory entries the agent says it applied. While the repository holds its rules, `ruleSetDigest` is the digest of the rules the session's checkout delivers, and `version` is the store's version at the time.
- **Failure meaning:** none. It proves the agent saw the change; a rule is `used` only when this list or an action rationale names it.

### `knowledge.action.checked`

- **Required fields:** `actor` (`agent` or `unmanaged`), `sessionDigest` when the actor is an agent, `checkoutDigest`, `action` (`commit`, `push`, `merge`, or `claim`), `enforcementPoint` (`provider_hook`, `git_hook`, or `lervo_cli`), `acknowledgedRuleSetDigest`, `currentRuleSetDigest`, `outcome` (`allowed`, `held`, or `failed_open`), and `versionVerification` (`verified` or `unverified`). From event schema 29 ([ADR-0855](../../../decisions/knowledge/store/0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md)), optional: `checkId` (`^[A-Za-z0-9._-]{1,64}$`, the check's ID, shared by every record of one check), and, only with `failed_open`, `failedOpenCause` (`deadline`, `lervo_missing`, `gate_failed`, `check_failed`, or `session_unreadable`) and, only with cause `deadline`, `lateOutcome` (`allowed` or `held`).
- **Digests:** both digest fields hold rule-set digests, the hash of the rules' text, as released readers read them. The gate itself compares delivery-set digests ([rule lifecycle](rule-lifecycle.md#where-the-lifecycle-is-stored)). A `held` record therefore reads as follows:
  - `acknowledgedRuleSetDigest: null`: the session never acknowledged, and was compared from the delivery set it was first given, which is not an acknowledgement.
  - Equal digests: a rule's lifecycle profile changed, not its text.
  - Different digests: rule text changed.
  - An `unmanaged` actor records `acknowledgedRuleSetDigest: null` and no `sessionDigest`.
- **Failure meaning:** `held` means the action did not run. `failed_open` means the check did not finish; both digests are null. The action ran, with two exceptions: a claim at `lervo_cli`, and an action whose cause is `session_unreadable` with no `deadline` record under the same check ID, were refused ([delivery](delivery.md#enforcement-points) says which releases did not refuse them). `unverified` means the Hub was unreachable and the action ran against the last replicated version, or, with `failed_open`, that nothing was compared. A provider hook that runs out of time records `failed_open` at `provider_hook` for each consequential action of the call. A record without a cause, written below schema 29, reads as cause `unknown`. A reader counts one action per check ID: a check ID with a `lateOutcome` record finished late, and the action had already run, so a late `held` held nothing; one with only a `deadline` record never finished. A gate that cannot write this event appends a line, with its enforcement point, to the checkout's marker file. The next Lervo call on that checkout records the line at that point, as `actor: unmanaged`, since the gate could not tell whose session ran the action, with the time the gate wrote.

### `knowledge.proposal.recorded`

- **Required fields:** `projectId`, `proposalId`, `documentPathDigest`, `kind` (`freshness`, `normalization`, or `canonicalization`, which needs schema 21), `state` (`stored`, `offered`, `applied`, `declined`, `aged`, or, from schema 35, `ended`), `sessionDigest` for `offered`, `applied`, and `declined`, `commitSha` for `applied`, and `reasonCode` for `declined` (`out_of_scope`, `incorrect`, or `superseded`) and `ended` (`already_held`, `carried`, `conflicts`, `returned`, `declined_before`, or `split_undone`). `ended` also has `baseHash` and `contentHash`, the hashes of the base and the proposed bytes, each `null` for an absent file, and `nextProposalId` when it was carried.
- **Failure meaning:** none. `aged` also raises `knowledge_proposal_aged` attention.
- **Recording:** `kind` is the latest writer the proposal holds. `offered` is recorded once per session and proposal content, and `aged` once per proposal content. `applied`, `declined`, and `ended` are recorded in the version that removes the proposal item. A proposal that `packages/repository-knowledge-runtime/src/knowledge-proposal-end.ts` removes below schema 35 has no event, so its end is unknown ([ADR-1181](../../../decisions/knowledge/store/delivery-evidence/1181-end-an-overtaken-document-proposal-with-a-recorded-reason-and-carry-what-still-merges.md)). `declined` is identified by the proposal item and its proposed bytes' hash, without its time, so a writer asks whether those bytes were declined for that base before storing them again; one recorded before 2026-12-07 was identified by its payload and time, and no writer finds it. `sessionDigest` is the digest of the provider and its session ID: for `applied`, the session whose gate observed the commit. A proposal check that cannot finish records no event, because it may be the store that does not read. It raises `knowledge_proposal_unchecked` attention instead ([delivery](delivery.md#the-offer)).
- **Privacy:** the document path appears only as its digest, and the session only as its digest. No document text is in the event.

## Agent memory

### `knowledge.memory.effect_recorded`

- **Required fields:** `itemId` (a `memory_` item), `agentId`, `sessionDigest` (sha256 of the provider session ID, as deliveries name it), `workDigest` (the turn's work digest), `checks` (`passed`, `failed`, `none`, or `unknown`: the turn's verification steps), `corrected` (whether the entry's agent holds `feedback` on the work the entry names, recorded after the entry and before the turn ended), `reverted` (whether the turn reverted a commit the entry rests on). From schema 21 only.
- **Where:** the host knowledge store. Releases before [ADR-1149](../../../decisions/knowledge/store/agent-memory/1149-stop-recording-what-followed-a-lesson-until-something-reads-it.md) wrote one per entry whose text a delivery gave the turn's session, and per turn. None is written now; the ones a store holds stay readable. `checks` is `none` also where the reader could not tell that a check ran.
- **Failure meaning:** absence means the effect is unknown, never that nothing followed. No state changes on it.

## Turns

### `knowledge.turn.rules_checked`

- **Required fields:** `sessionDigest` (sha256 of the provider session ID, as deliveries name it), `agentId` (`null` for a session no Lervo agent identity names), `adapter`, `turnDigest` (sha256 of the provider session ID and the time the turn's first write was checked), `endedBy` (`stop`; `next_prompt` for a turn whose `Stop` never ran or could not end it in time; or `abandoned` for a turn whose session sent neither, ended when newer turns needed the room), `version` (the store version at the turn's last checked write), `writtenPaths` (how many distinct paths the turn's checked writes wrote), `uncheckedWrites` (writes whose pre-tool hook did not finish, so they ran without a check, and looks at the checkout for what shell commands wrote that did not finish, one each; [ADR-0886](../../../decisions/knowledge/store/call-acts/0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md)), `heldRuleIds`, `missingRules` (each with its item ID and reason: `not_received`, `older_text` when the session held an earlier text, or `title_only` when it held only a title line or the rule's ID), and `uncountedRules` (how many distinct rules beyond the 64 one record names, counted and never named). From schema 23 only.
- **What it counts:** the owner rules whose scope selects a path the turn wrote, the rules for every action left out. A rule is held when, before the answer that let the write run, the session held the rule's current full text. Text in that same answer reached the model after the call was written, so it does not count. For a file only that look found, a rule is held when the session holds it at the look. A rule missing at any write of the turn is missing for the turn, with the first reason found. A denied write did not run and counts nothing. [Delivery](delivery.md#rules-a-turns-writes-were-checked-against) says where the counts are kept.
- **Where:** the host knowledge store. The observer that runs after a `Stop` writes one per ended turn. Its ID comes from the session and the turn, so recording the same turn again is the same event.
- **Privacy:** rule IDs, counts, digests, and enumerated reasons only. The written paths stay in the host-private turn files, because no existing delivery event records a path. No rule text and no provider session ID enter the event.
- **Failure meaning:** absence means the turn's checks are unknown, never that its writes held every rule. Writes the provider's knowledge reading classifies count, and files a look at the checkout found after a command that may write, whether still changed or committed since; ignored files do not, and a file such a command deleted counts only once committed. A turn writes no record when it wrote nothing; when its session's pre-tool hook never ran, so its writes were not observed (`unmanaged`); when the writer is below 23; when its turn file could not be written or read, or a line in it does not read; when the turn wrote more than 1 MiB of lines, past which writes count nothing; or when more than 64 ended turns waited for the observer, which keeps the newest 64. `uncheckedWrites` counts a write that ran unchecked only when the count was written within one more second; otherwise the record shows fewer than ran.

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
