// What one terminal knowledge delivery records (delivery, "Observing injection and use"): the
// `knowledge.delivery.recorded` event, the rule texts a later change shows, and the delivery the
// observer later checks against the transcript. A delivery the hook no longer answers with records
// nothing, since it never reaches the model.

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { isSqliteLockContention } from "@lervo/sqlite-connection";
import {
  selectKnowledgeDelivery,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  recordKnowledgeDelivery,
  ruleDeliveryFormWritable,
  type DeliverableKnowledgeRules,
  type KnowledgeDeliveryRecord,
} from "@lervo/repository-knowledge-runtime";

import { retainDeliveredRuleTexts } from "./terminal-knowledge-enforcement.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import {
  leaveForObservation,
  transcriptLengthBefore,
} from "./terminal-knowledge-observation-wait.js";
import type { PendingKnowledgeObservation } from "./terminal-knowledge-pending-observations.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import type { memoryForTrigger, readSessionMemory } from "./terminal-memory-delivery.js";
import type { MemorySelectionMeter } from "./terminal-memory-meter.js";

/** One delivery as `knowledge.delivery.recorded` keeps it, before its session digests are added. */
export type TerminalDeliveryRecord = Pick<
  KnowledgeDeliveryRecord,
  | "trigger"
  | "decision"
  | "selectedRuleIds"
  | "loadedRuleIds"
  | "omittedRules"
  | "outputCharacters"
  | "memory"
  | "memoryCharacters"
  | "ruleForms"
  | "callKinds"
> & {
  session: TerminalKnowledgeSession;
  /** Loaded memory with each entry's content hash, observed in the transcript as rules are. */
  observedMemory?: NonNullable<PendingKnowledgeObservation["memory"]>;
  /** The rules for every reply its answer ends with in full, which no rule list of it names. */
  endingRules?: NonNullable<PendingKnowledgeObservation["endingRules"]>;
  /** Where the transcript stood when the text was given, when an earlier hook gave it. */
  transcriptOffset?: number;
  /**
   * False for text no hook answer gave, such as the session block a launch put in the system
   * prompt (ADR-0728): the transcript reader looks only at hook answers, so nothing is observed.
   */
  observe?: false;
};

/** The call a hook answers: its ID, and the transcript that records it, a subagent's its own. */
export interface ObservedKnowledgeCall {
  toolUseId: string | null;
  transcriptPath: string;
}

/**
 * Records one delivery that selected rules or memory, or, where the forms can be recorded
 * (ADR-0853), one that carried the rules for every reply or answers the start of an emptied
 * context, so the emptying is on record even when nothing was given. Records only while the hook
 * still answers with it, names when the context was last emptied, keeps
 * each loaded rule file's text where a later change can show it, and keeps the delivery to observe,
 * a held call's as well, since the provider gives the model the reason (ADR-0900). It is left to
 * observe before the event is written, and a failure to leave it holds back neither the event nor
 * the answer. Text given for this call is looked for where the call is recorded; text an earlier
 * hook gave is looked for in the session's transcript. A recorded delivery carries the memory
 * selection time the meter holds since the hook's previous recorded delivery (ADR-0726).
 *
 * A store another writer holds refuses the event, not the answer (ADR-0855): `unrecorded` is told,
 * and the answer's later deliveries do not wait for that store again. Any other failure to record
 * fails the delivery.
 */
export function knowledgeDeliveryRecorder(
  storage: KnowledgeStoreStorage,
  rules: DeliverableKnowledgeRules,
  input: {
    evidenceRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    /** The subagent whose context the text goes to, when it is not the session's own. */
    subagentId?: string;
    occasion: string;
    agentId: string | null;
    now: Date;
    transcriptPath?: string;
    /** Absent when the hook answers no call, or its provider does not tell which call a result is. */
    observedCall?: ObservedKnowledgeCall;
  },
  /** Whether the hook still answers; a delivery it no longer gives never reaches the model. */
  answering: () => boolean,
  unrecorded: () => void,
  meter?: MemorySelectionMeter,
): (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession> {
  const turnDigest = sha256(`${input.providerSessionId}\0${input.occasion}`);
  // Where the text this hook gives is recorded, and how long that transcript is before it answers.
  const given: ObservedKnowledgeCall | null =
    input.transcriptPath === undefined
      ? null
      : (input.observedCall ?? { toolUseId: null, transcriptPath: input.transcriptPath });
  const givenOffset =
    given === null ? Promise.resolve(0) : transcriptLengthBefore(given.transcriptPath);
  let busy = false;
  return async (recorded) => {
    const { session, observedMemory = [], endingRules = [], ...rest } = recorded;
    const { transcriptOffset: at, observe, ...delivery } = rest;
    const { contextStartedAt } = session;
    const selected =
      delivery.selectedRuleIds.length + (delivery.memory?.selectedMemoryIds.length ?? 0) > 0;
    const formsAlone =
      (delivery.ruleForms?.length ?? 0) > 0 || contextStartedAt === input.now.toISOString();
    if (!answering() || !(selected || (formsAlone && ruleDeliveryFormWritable(storage))))
      return session;
    await retainDeliveredRuleTexts(storage, rules, delivery.loadedRuleIds).catch(() => undefined);
    const memorySelection = meter?.take();
    if (!knowledgeStoreWritable(storage)) return session;
    // Only a hook that knows the transcript keeps a delivery to observe, whoever gave the text.
    if (given !== null && observe !== false) {
      const { toolUseId, transcriptPath } =
        at === undefined ? given : { toolUseId: null, transcriptPath: input.transcriptPath! };
      await leaveForObservation(
        input.evidenceRoot,
        {
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          ...(input.subagentId === undefined ? {} : { subagentId: input.subagentId }),
          transcriptPath,
        },
        {
          turnDigest,
          version: rules.version,
          deliveredAt: input.now.toISOString(),
          transcriptOffset: at ?? (await givenOffset),
          ...(toolUseId === null ? {} : { toolUseId }),
          rules: rules.rules
            .filter((rule) => delivery.loadedRuleIds.includes(rule.ruleId))
            .map((rule) => ({ ruleId: rule.ruleId, contentHash: rule.contentHash })),
          ...(endingRules.length === 0 ? {} : { endingRules }),
          ...(observedMemory.length === 0 ? {} : { memory: observedMemory }),
        },
        input.now,
      );
    }
    if (busy) return session;
    try {
      recordKnowledgeDelivery(
        storage,
        {
          ...delivery,
          ...(memorySelection === undefined ? {} : { memorySelection }),
          // The record names no subagent, and its reader takes the latest start for the session's own
          // context, so a subagent's start is left out (ADR-0941).
          ...(contextStartedAt === undefined || input.subagentId !== undefined
            ? {}
            : { contextStartedAt }),
          sessionDigest: sha256(input.providerSessionId),
          agentId: input.agentId,
          adapter: input.provider,
          turnDigest,
          version: rules.version,
        },
        input.now,
      );
    } catch (error) {
      if (!isSqliteLockContention(error)) throw error;
      busy = true;
      unrecorded();
    }
    return session;
  };
}

/** What an answer says when the store was busy, so what it gives is missing from the records. */
export const DELIVERY_UNRECORDED_NOTICE =
  "knowledge_delivery_unrecorded: Lervo could not record that it gave this text, because another process was writing to the knowledge store. The text applies all the same; no count of deliveries will hold it.";

/**
 * What one call's selection records, or null when it chose no rule and no memory. A session start
 * that chose nothing still has one, since it may be where the context was emptied (ADR-0853).
 */
export function selectionRecord(
  call: TerminalKnowledgeCall,
  selection: ReturnType<typeof selectKnowledgeDelivery>,
  remembered: ReturnType<typeof memoryForTrigger> | null,
  memory: Awaited<ReturnType<typeof readSessionMemory>> | null,
  memoryText: string,
): Omit<TerminalDeliveryRecord, "session"> | null {
  const memoryChosen = (remembered?.selectedMemoryIds.length ?? 0) > 0;
  if (selection.selectedRuleIds.length === 0 && !memoryChosen && call.kind !== "session_start")
    return null;
  return {
    trigger: call.kind === "session_start" || call.kind === "prompt" ? call.kind : "tool_call",
    decision: selection.decision === "deny" ? "deny" : "context",
    selectedRuleIds: selection.selectedRuleIds,
    loadedRuleIds: selection.loadedRuleIds,
    omittedRules: selection.omittedRules,
    ruleForms: selection.ruleForms,
    outputCharacters: selection.text.length + memoryText.length,
    observedMemory: observedMemoryOf(remembered, memory),
    ...(remembered === null || !memoryChosen
      ? {}
      : {
          memory: {
            selectedMemoryIds: remembered.selectedMemoryIds,
            loadedMemory: remembered.loadedMemory,
            omittedMemory: remembered.omittedMemory,
          },
          memoryCharacters: memoryText.length,
        }),
  };
}

/** Memory that reached the model, by content hash, so it is observed as rules are (ADR-0693). */
function observedMemoryOf(
  remembered: { loadedMemory: readonly { itemId: string; form: "subject" | "text" }[] } | null,
  memory: { entries: readonly { itemId: string; contentHash: string }[] } | null,
): NonNullable<PendingKnowledgeObservation["memory"]> {
  return (remembered?.loadedMemory ?? []).flatMap((load) => {
    const stored = memory?.entries.find((entry) => entry.itemId === load.itemId);
    return stored === undefined
      ? []
      : [{ itemId: load.itemId, contentHash: stored.contentHash, form: load.form }];
  });
}
