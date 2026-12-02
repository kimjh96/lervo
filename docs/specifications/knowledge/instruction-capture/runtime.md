# Instruction-capture runtime

## Entry points

| Surface            | Module                                         | Owner turn                | Preceding agent turn                       |
| ------------------ | ---------------------------------------------- | ------------------------- | ------------------------------------------ |
| Claude Code, Codex | `apps/cli/src/terminal-instruction-capture.ts` | `UserPromptSubmit` prompt | Session's last `Stop` reply, at most 2 KiB |

Sessions bound to an assignment workspace are not captured, and neither is a message another agent or Lervo delivered to a conversation: every such message starts with `[Lervo room] `. Only what the owner wrote can become an owner rule, a plan item, or a correction. A cycle also removes such a message an earlier release queued, unassessed. The hook measures enqueue under `event_commit`, calls no provider, and classifies nothing. `Stop` starts a detached `knowledge-worker` cycle when turns are queued. The queue listing also wakes the resident through the ADR-0461 fingerprint.

## Queue and state

All paths below are under `.lervo/state/knowledge/instruction-capture/`.

| Path                               | Content                                                                                                                                                                                                                                                                                                                                                                                     | Bound                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `queue/kcap_<24 hex>.json`         | Owner turn, preceding agent turn, `promptDigest`, source, conversation event ID; `addressedAgentId` when the owner typed the turn into a session that runs as an agent, by its launch record ([owner feedback to one agent](../knowledge-store/agent-memory-entries.md#owner-feedback-to-one-agent)); `retained` and `nextAttemptAt` for an explicit owner rule that intake could not store | 32 ordinary records for 24 hours, plus 32 retained records that never expire; deleted when settled |
| `agent-turns/<24 hex>.json`        | Last agent reply for one terminal session                                                                                                                                                                                                                                                                                                                                                   | 16 sessions; 2 KiB each; 6 hours                                                                   |
| `owner-turns/<time>-<24 hex>.json` | The owner's recent turns, each with the end of the agent reply before it. Intake checks an agent's quotes against them; events never carry them                                                                                                                                                                                                                                             | 256 turns for 7 days; 0600                                                                         |
| `state.json`                       | Budget windows, assessed tombstones, held decisions and rejected rules (Lervo debt) with normalized text                                                                                                                                                                                                                                                                                    | 256 tombstones for 7 days; 16 held items for 30 days                                               |

Files are 0600 in 0700 directories and Git-ignored. The capture ID binds the source, owner-turn digest, preceding-turn digest, and conversation event ID: multiple agents queueing the same message produce one record. A full queue evicts its oldest ordinary record; retained records are never evicted. A retained record carries `ownerVerified` when its text was checked to be the owner's. One without it, which an agent submitted to an earlier release, waits unassessed and is shown as a held item. A retained record also keeps the rule the agent asked for (`proposedRule`). When the owner's words alone state no rule, that rule becomes a held `owner_words_unmatched` item with `owner_words_state_no_rule`.

## Assessment

`runInstructionCaptureCycle` in `packages/repository-knowledge-runtime/src/instruction-capture-stage.ts` runs first in `runAutonomousKnowledgeWorker`. Failure leaves the queue for the next cycle and blocks no other stage.

For each turn, it sends `instructionCaptureRequest` (`@lervo/repository-knowledge`) through the no-capability JSON runner, using `instructionCaptureAssessmentInstruction` as the system prompt, a 120-second bound, and the bounded canonical-instruction catalog. The provider response contains `{schemaVersion, captureClass, durableInstruction, decision, reasonIds, practice}`. The rule fields retain their exact `parseInstructionCaptureAssessment` contract; `practice` is a nullable, independently assessed procedure under the [practice learning contract](../practice-learning.md). Invalid practice leaves the rule result intact. The instruction forbids keyword, phrase, substring, regular-expression, alias, and synonym-list classification.

Practice extraction uses a separate completed-work record under `.lervo/state/knowledge/practice/`; it does not enlarge the legacy capture queue or its 2 KiB preceding-reply bound. The legacy queue has no session field. The resident attaches preceding work only when the prompt digest, provider and capture time identify one prepared context. Ambiguous matches remain eligible for the 30-minute local practice assessment. Added capture work is charged to the separate skill-learning budget, and practice extraction failure does not fail rule capture. The practice learning contract owns work-record bounds, evidence retention, review and implementation status.

| Class                          | Outcome                                                                                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `durable_instruction`          | Durable-instruction plan, then the ADR-0561 cross-check: candidate, `covered`, one regeneration and then held `cross_check_disagreement`, or a retry when the rule text is missing |
| `correction_of_agent_behavior` | Same as `durable_instruction`                                                                                                                                                      |
| `decision`                     | Normalized as a repository-wide canonical rule with the decision's title and statement, then the same path; held `decision` only when it cannot be grounded as a rule              |
| `preference_personal`          | Counted; nothing stored                                                                                                                                                            |
| `none`                         | Counted; nothing stored                                                                                                                                                            |

The first cross-check disagreement records `crossCheckDisagreement.reasonIds` on the queued turn. It is not a failed attempt, and the next cycle reassesses the turn with those reasons as `priorCrossCheckDisagreement`.

A candidate carries `captureSource`, `captureId`, and the instruction-catalog digest used for assessment. An existing candidate for the same words counts as `covered`.

The resident applies every stored candidate on each cycle and records each apply failure. A candidate the document layout refuses on capacity is parked under [ADR-0683](../../../decisions/knowledge/documents/capture/0683-park-an-owner-rule-the-document-layout-refuses.md). It is retried only when its layout capacity key changes, or after an hour. The layout bounds `docs/instructions/generated/` at 64 rule files, the most context delivers, rather than the 32-document limit for authored folders ([ADR-0684](../../../decisions/knowledge/documents/capture/0684-bound-the-owner-rule-folder-by-what-context-delivers.md)).

Budgets are 4 assessments per cycle, 12 per hour, 60 per day, and 200,000 tokens per day. Spend requires reviewed convergence delegation, host admission, and an unpaused provider. Otherwise, the cycle reports `deferred` with `knowledge_authority_unavailable`, `knowledge_capacity_unavailable`, `knowledge_foreground_yield` ([ADR-0675](../../../decisions/knowledge/maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)), or `knowledge_provider_paused`, and turns remain queued.

A failed call or invalid assessment counts as one attempt; the third failure drops an ordinary turn. A retained turn is never dropped; after each failure it waits `2^attempts` minutes, at most one day. Each assessment records ADR-0459 usage with `channel: knowledge_worker` and `stage: instruction_capture`; each cross-check records `stage: instruction_cross_check`. A cross-check that cannot run defers the cycle and keeps the turn queued. A rejected rule counts toward `assessedCount` only.

## Events

Events contain identifiers, digests, classes, and counts. Turn text, provider output, rule text, and decision summaries never enter an event.

- `knowledge.instruction_candidate.captured`: `candidateId`, `captureId`, `source`, `captureClass`, `turnDigest`, `occurredAt`.
- `conversation.knowledge_candidate.recorded`: `conversationEventId`, `agentId`, `kind`, `subjectKeyDigest`, `summaryHash`, `candidateId`, `occurredAt`; recorded only for conversation captures.
- `knowledge.instruction_candidate.exchanged`: `candidateId`, `proposedContentHash`, `ruleId`, `direction` (`published | imported | resolved`), `resolution`, `sourceHostHash`, `occurredAt`.
- `knowledge.instruction_capture.cycle.completed`: `cycleId`, counts `assessedCount`, `instructionCandidateCount`, `decisionCount`, `ignoredCount`, `personalPreferenceCount`, `coveredCount`, `failedCount`, `expiredCount`, `skippedForBudget`, `usageObserved`, and `occurredAt`.
