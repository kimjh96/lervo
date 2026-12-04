// Knowledge delivery through terminal hooks (ADR-0687, delivery): reads the owner rules of the
// current authority and the session's delivered set, lets core choose what to deliver, then keeps
// the session's state and records what was selected, loaded, and omitted.
import { lstat } from "node:fs/promises";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleRepositoryWide,
  selectKnowledgeDelivery,
  sha256,
  type KnowledgeDeliveryTrigger,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  readDeliverableKnowledgeRules,
  recordKnowledgeDelivery,
  type DeliverableKnowledgeRules,
  type KnowledgeDeliveryRecord,
} from "@lervo/repository-knowledge-runtime";

import type { KnowledgeVersionVerification } from "./knowledge-action-gate.js";
import type { SessionAgentLookup } from "./session-agent.js";
import { knowledgeVersionLine } from "./knowledge-version-line.js";
import {
  enforceBeforeToolCall,
  retainDeliveredRuleTexts,
  withSessionEnforcementState,
} from "./terminal-knowledge-enforcement.js";
import { memoryForTrigger, readSessionMemory } from "./terminal-memory-delivery.js";
import { trigger, type TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { recordCarriedRuleParts } from "./terminal-carried-rule-parts.js";

import {
  readTerminalKnowledgeSession,
  withPendingObservation,
  writeTerminalKnowledgeSession,
  type PendingKnowledgeObservation,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

export interface TerminalKnowledgeAnswer {
  decision: "context" | "deny" | "none";
  text: string;
}

export type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";

const NOTHING: TerminalKnowledgeAnswer = { decision: "none", text: "" };

/** What the hook knows about the session's enforcement; only the pre-tool hook passes it. */
export interface TerminalKnowledgeEnforcementInput {
  /**
   * What the session's launch records say of its agent: an agent's actions are checked, a session
   * no record names is never held, and an `unreadable` one's actions run unchecked and are recorded
   * as such.
   */
  agent: SessionAgentLookup;
  versionVerification: KnowledgeVersionVerification;
  /**
   * Whether the hook still answers with this delivery; once its deadline passed, a check it makes
   * is not recorded, since the action ran unchecked and is recorded as `failed_open` instead.
   */
  answering: () => boolean;
}

/**
 * Delivers knowledge for `calls`, in order, within `characterLimit` each, and keeps the session's
 * state. `session` adjusts the state first: it empties it after a compaction, or marks that the
 * session's pre-tool hook ran. With `enforcement`, the pre-tool hook's, a consequential action the
 * session has not acknowledged the rules for is held, and an unacknowledged change is told once
 * before the call's own rules. A repository with no readable store delivers nothing; the caller's
 * own context still goes out.
 */
export async function deliverTerminalKnowledge(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[];
  characterLimit: number;
  /**
   * Room for the rules that apply to every action, which are never left out for space: what does
   * not fit comes with the next delivery (ADR-0719). Defaults to `characterLimit`.
   */
  repositoryWideCharacterLimit?: number;
  /**
   * At a session start whose part handlers carry the rules that apply to every action: the start
   * leaves those rules to them. They count as delivered only by the evidence each part leaves,
   * which the session's next delivery takes (ADR-0719).
   */
  partHandlersCarry?: boolean;
  /** The largest answer the provider takes whole; a longer rule for every action is named. */
  answerCharacterLimit?: number;
  /** Names the turn or tool call in the record; only its digest is kept. */
  occasion: string;
  agentId: string | null;
  /** The conversation the agent works in; its own entries rank first at session start. */
  conversationId?: string | null;
  now: Date;
  session?: (current: TerminalKnowledgeSession) => TerminalKnowledgeSession;
  /** The provider transcript, where the observer later checks what reached the model. */
  transcriptPath?: string;
  enforcement?: TerminalKnowledgeEnforcementInput;
}): Promise<TerminalKnowledgeAnswer> {
  let storage;
  try {
    storage = await openKnowledgeStoreStorage(input.evidenceRoot);
  } catch {
    return NOTHING;
  }
  try {
    const rules = await readDeliverableKnowledgeRules(
      storage,
      input.executionRoot,
      sha256(input.providerSessionId),
    );
    const stored = await readTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
    );
    const triggers = await Promise.all(
      input.calls.map((call) => trigger(input.executionRoot, call)),
    );
    let session = withSessionEnforcementState(input.session?.(stored) ?? stored, rules, triggers);
    const record = recorder(storage, rules, input);
    if (!input.calls.some((call) => call.kind === "session_start"))
      session = await recordCarriedRuleParts({ ...input, rules, session, record });
    const texts: string[] = [];
    let denied = false;
    // ADR-0687 enforcement first: a held action's reason is the whole answer, and a change the
    // session has not acknowledged leads the call's own rules and memory under one version line.
    if (input.enforcement !== undefined) {
      const enforced = await enforceAndTell(input.enforcement, {
        storage,
        rules,
        session,
        triggers,
        input,
        record,
      });
      session = enforced.session;
      if (enforced.text !== null) texts.push(enforced.text);
      denied = enforced.held;
    }
    const versionLine = knowledgeVersionLine(rules);
    // ADR-0693: an agent session also receives its own memory; a failed read delivers rules alone.
    const memory = denied
      ? null
      : await readSessionMemory({
          storage,
          evidenceRoot: input.evidenceRoot,
          executionRoot: input.executionRoot,
          agentId: input.agentId,
          delivered: session.delivered,
          now: input.now,
        }).catch(() => null);
    // A held action's reason is the whole answer: the session reads the change, acknowledges, and
    // repeats the call, which then brings the action's rules and memory.
    for (const [index, call] of (denied ? [] : input.calls).entries()) {
      const callTrigger = triggers[index]!;
      const selection = selectKnowledgeDelivery({
        header: versionLine,
        rules:
          input.partHandlersCarry === true && callTrigger.kind === "session_start"
            ? rules.rules.filter((rule) => !knowledgeRuleRepositoryWide(rule))
            : rules.rules,
        trigger: callTrigger,
        actor: { role: null, phase: null },
        session,
        characterLimit: input.characterLimit,
        repositoryWideCharacterLimit: input.repositoryWideCharacterLimit ?? input.characterLimit,
        ...(input.answerCharacterLimit === undefined
          ? {}
          : { answerCharacterLimit: input.answerCharacterLimit }),
      });
      session = { ...session, ...selection.session };
      // A deny reason carries rules only; memory rides on the next allowed call.
      const remembered =
        memory === null || selection.decision === "deny"
          ? null
          : memoryForTrigger(memory, callTrigger, {
              delivered: session.delivered,
              conversationId: input.conversationId ?? null,
              characterLimit: input.characterLimit - selection.text.length - 2,
            });
      if (remembered !== null)
        session = { ...session, delivered: { ...session.delivered, ...remembered.deliveredText } };
      const memoryText = remembered?.text ?? "";
      if (selection.decision === "none" && memoryText === "") continue;
      denied ||= selection.decision === "deny";
      // One version line per answer, however many calls it covers.
      const ruleText =
        selection.decision === "none"
          ? ""
          : texts.length === 0
            ? selection.text
            : selection.text.slice(versionLine.length).trim();
      texts.push([ruleText, memoryText].filter((text) => text !== "").join("\n\n"));
      const delivery = selectionRecord(call, selection, remembered, memory, memoryText);
      if (delivery !== null) session = await record({ session, ...delivery });
    }
    if (JSON.stringify(session) !== JSON.stringify(stored))
      await writeTerminalKnowledgeSession(
        input.evidenceRoot,
        input.provider,
        input.providerSessionId,
        session,
      );
    if (texts.length === 0) return NOTHING;
    return {
      decision: denied ? "deny" : "context",
      text: texts.filter((text) => text !== "").join("\n\n"),
    };
  } finally {
    await storage.close();
  }
}

/** What one call's selection records, or null when it chose no rule and no memory. */
function selectionRecord(
  call: TerminalKnowledgeCall,
  selection: ReturnType<typeof selectKnowledgeDelivery>,
  remembered: ReturnType<typeof memoryForTrigger> | null,
  memory: Awaited<ReturnType<typeof readSessionMemory>> | null,
  memoryText: string,
): Omit<TerminalDeliveryRecord, "session"> | null {
  const memoryChosen = (remembered?.selectedMemoryIds.length ?? 0) > 0;
  if (selection.selectedRuleIds.length === 0 && !memoryChosen) return null;
  return {
    trigger: call.kind === "session_start" || call.kind === "prompt" ? call.kind : "tool_call",
    decision: selection.decision === "deny" ? "deny" : "context",
    selectedRuleIds: selection.selectedRuleIds,
    loadedRuleIds: selection.loadedRuleIds,
    omittedRules: selection.omittedRules,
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

/**
 * The pre-tool hook's enforcement for a delivery: holds the call's first action the session may not
 * take yet, or tells the change it has not acknowledged, and records what it told.
 */
async function enforceAndTell(
  enforcement: TerminalKnowledgeEnforcementInput,
  context: {
    storage: KnowledgeStoreStorage;
    rules: DeliverableKnowledgeRules;
    session: TerminalKnowledgeSession;
    triggers: readonly KnowledgeDeliveryTrigger[];
    input: {
      providerSessionId: string;
      executionRoot: string;
      characterLimit: number;
      now: Date;
    };
    record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;
  },
): Promise<{ session: TerminalKnowledgeSession; text: string | null; held: boolean }> {
  const { input } = context;
  const enforced = await enforceBeforeToolCall({
    storage: context.storage,
    rules: context.rules,
    session: context.session,
    triggers: context.triggers,
    agent: enforcement.agent,
    providerSessionId: input.providerSessionId,
    executionRoot: input.executionRoot,
    characterLimit: input.characterLimit,
    versionVerification: enforcement.versionVerification,
    answering: enforcement.answering,
    now: input.now,
  });
  const told = enforced.held ?? enforced.change;
  if (told === null) return { session: enforced.session, text: null, held: false };
  const session = await context.record({
    session: enforced.session,
    trigger: enforced.held === null ? "tool_call" : "gate",
    decision: enforced.held === null ? "context" : "deny",
    loadedRuleIds: told.shownRuleIds,
    selectedRuleIds: told.shownRuleIds,
    omittedRules: [],
    outputCharacters: told.text.length,
  });
  return { session, text: told.text, held: enforced.held !== null };
}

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
> & {
  session: TerminalKnowledgeSession;
  /** Loaded memory with each entry's content hash, observed in the transcript as rules are. */
  observedMemory?: NonNullable<PendingKnowledgeObservation["memory"]>;
  /** Where the transcript stood when the text was given, when an earlier hook gave it. */
  transcriptOffset?: number;
};

/**
 * Records one delivery that selected rules or memory, keeps each loaded rule file's text where a later change
 * can show it, and queues a context delivery to observe. A deny reason is not context the hook
 * adds, so only context deliveries wait to be observed.
 */
function recorder(
  storage: KnowledgeStoreStorage,
  rules: DeliverableKnowledgeRules,
  input: {
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    occasion: string;
    agentId: string | null;
    now: Date;
    transcriptPath?: string;
  },
): (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession> {
  const turnDigest = sha256(`${input.providerSessionId}\0${input.occasion}`);
  const transcriptOffset =
    input.transcriptPath === undefined
      ? Promise.resolve(null)
      : lstat(input.transcriptPath).then(
          (stats) => stats.size,
          () => 0,
        );
  return async ({ session, observedMemory = [], transcriptOffset: at, ...delivery }) => {
    if (
      delivery.selectedRuleIds.length === 0 &&
      (delivery.memory?.selectedMemoryIds.length ?? 0) === 0
    )
      return session;
    await retainDeliveredRuleTexts(storage, rules, delivery.loadedRuleIds).catch(() => undefined);
    if (knowledgeStoreWritable(storage))
      recordKnowledgeDelivery(
        storage,
        {
          ...delivery,
          sessionDigest: sha256(input.providerSessionId),
          agentId: input.agentId,
          adapter: input.provider,
          turnDigest,
          version: rules.version,
        },
        input.now,
      );
    // Only a hook that knows the transcript queues an observation, whoever gave the text.
    const offset = input.transcriptPath === undefined ? null : (at ?? (await transcriptOffset));
    if (offset === null || delivery.decision !== "context") return session;
    return withPendingObservation(session, {
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      transcriptPath: input.transcriptPath!,
      pending: {
        turnDigest,
        version: rules.version,
        transcriptOffset: offset,
        rules: rules.rules
          .filter((rule) => delivery.loadedRuleIds.includes(rule.ruleId))
          .map((rule) => ({ ruleId: rule.ruleId, contentHash: rule.contentHash })),
        ...(observedMemory.length === 0 ? {} : { memory: observedMemory }),
      },
    });
  };
}
