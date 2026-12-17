// Knowledge delivery through terminal hooks (ADR-0687, delivery): reads the owner rules of the
// current authority and the session's delivered set, lets core choose what to deliver, then keeps
// the session's state and records what was selected, loaded, and omitted.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleRepositoryWide,
  selectKnowledgeDelivery,
  sha256,
  withProcessCostScope as step,
  type KnowledgeDeliveryTrigger,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  readDeliverableKnowledgeRules,
  type DeliverableKnowledgeRules,
} from "@lervo/repository-knowledge-runtime";

import type { KnowledgeVersionVerification } from "./knowledge-action-gate.js";
import type { SessionAgentLookup } from "./session-agent.js";
import { knowledgeVersionLine } from "./knowledge-version-line.js";
import {
  enforceBeforeToolCall,
  withSessionEnforcementState,
} from "./terminal-knowledge-enforcement.js";
import {
  memoryForTrigger,
  readSessionMemory,
  type SessionMemory,
} from "./terminal-memory-delivery.js";
import { measured, type MemorySelectionMeter } from "./terminal-memory-meter.js";
import { trigger, type TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { sessionWorkPaths } from "./session-work-paths.js";
import { recordCarriedRuleParts } from "./terminal-carried-rule-parts.js";
import { refuseRuleDeniedCall, type TerminalRuleCallInput } from "./terminal-rule-call-refusal.js";
import { applyLaunchCarriedRules } from "./terminal-launch-carried-rules.js";
import {
  knowledgeDeliveryRecorder,
  selectionRecord,
  type TerminalDeliveryRecord,
} from "./terminal-knowledge-delivery-record.js";

import {
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { appendCallWrites } from "./terminal-turn-rules-record.js";

export interface TerminalKnowledgeAnswer {
  decision: "context" | "deny" | "none";
  text: string;
}

export type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
export type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";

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
  /** What the hook read of the call for an owner rule's `tool_call` denial (ADR-0743). */
  call?: TerminalRuleCallInput;
}

/** What one knowledge delivery reads: the session, its calls, and the room each answer has. */
export interface TerminalKnowledgeDeliveryInput {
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
   * The provider's whole answer less what the hook adds after it: a write or an action denied for
   * its rules carries as many as fit in it (ADR-0823). Defaults to `characterLimit`.
   */
  wholeCharacterLimit?: number;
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
  /**
   * Whether the hook still answers with this delivery. Once its deadline passed it prints nothing,
   * so nothing it would have carried is recorded as delivered or kept in the session's state.
   */
  answering?: () => boolean;
  /**
   * The hook's environment, which names the launch whose session block the system prompt carries
   * (ADR-0728); the process's own by default.
   */
  environment?: NodeJS.ProcessEnv;
  /**
   * Times the agent's memory selection for the hook's first recorded delivery (ADR-0726). Only a
   * hook whose selection runs alone in its process passes one: the tool hook. A session start and
   * a prompt choose memory beside other work, which the process's clocks would count too.
   */
  memoryMeter?: MemorySelectionMeter;
}

/**
 * The agent's own memory for the calls (ADR-0693), read under the meter; null for a session
 * without an agent's memory or a failed read, which delivers rules alone. A prompt carries none
 * here (its recall is `deliverPromptMemory`), so calls that are all prompts read none.
 */
async function callsMemory(
  input: TerminalKnowledgeDeliveryInput,
  storage: KnowledgeStoreStorage,
  delivered: TerminalKnowledgeSession["delivered"],
  meter: MemorySelectionMeter | undefined,
): Promise<SessionMemory | null> {
  if (input.calls.every((call) => call.kind === "prompt")) return null;
  return measured(meter, () =>
    readSessionMemory({
      storage,
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      agentId: input.agentId,
      delivered,
      ...(input.calls.some((call) => call.kind === "session_start")
        ? { workPaths: sessionWorkPaths }
        : {}),
      now: input.now,
    }).catch(() => null),
  );
}

/** The length of the answer `texts` make so far, joined as the answer joins them. */
const answerLength = (texts: readonly string[]) =>
  texts.filter((text) => text !== "").join("\n\n").length;

/**
 * Delivers knowledge for `calls`, in order, within `characterLimit` each, and keeps the session's
 * state. `session` adjusts the state first: it empties it after a compaction, or marks that the
 * session's pre-tool hook ran. With `enforcement`, the pre-tool hook's, a consequential action the
 * session has not acknowledged the rules for is held, and an unacknowledged change is told once
 * before the call's own rules. A repository with no readable store delivers nothing; the caller's
 * own context still goes out.
 */
export async function deliverTerminalKnowledge(
  input: TerminalKnowledgeDeliveryInput,
): Promise<TerminalKnowledgeAnswer> {
  const answering = () => input.answering?.() ?? input.enforcement?.answering() ?? true;
  let storage;
  try {
    storage = await step("open_store", () => openKnowledgeStoreStorage(input.evidenceRoot));
  } catch {
    // pli_c15a8772: a write the pre-tool hook could not check still runs; its turn counts it.
    if (input.enforcement !== undefined) await appendCallWrites(input, null);
    return NOTHING;
  }
  try {
    // Each awaited step runs in a named scope, so a context server that exits while one still
    // runs can say which (resident-context-socket.md).
    const rules = await step("rules", () =>
      readDeliverableKnowledgeRules(storage, input.executionRoot, sha256(input.providerSessionId)),
    );
    const stored = await step("session_read", () =>
      readTerminalKnowledgeSession(input.evidenceRoot, input.provider, input.providerSessionId),
    );
    const triggers = await step("triggers", () =>
      Promise.all(input.calls.map((call) => trigger(input.executionRoot, call))),
    );
    const adjusted = input.session?.(stored) ?? stored;
    let session = withSessionEnforcementState(adjusted, rules, triggers);
    // ADR-0726: a session without an agent selects no memory, so it has none to time.
    const meter = input.agentId === null ? undefined : input.memoryMeter;
    const record = knowledgeDeliveryRecorder(storage, rules, input, answering, meter);
    if (!input.calls.some((call) => call.kind === "session_start"))
      session = await step("carried_rules", () =>
        recordCarriedRuleParts({ ...input, rules, session, record }),
      );
    // ADR-0728: the rules the launch put in the system prompt, and those that no longer apply.
    const launched = await step("launch_rules", () =>
      applyLaunchCarriedRules({
        ...input,
        environment: input.environment ?? process.env,
        rules,
        session,
        storage,
        record,
      }),
    );
    session = launched.session;
    const texts: string[] = [];
    let denied = false;
    // ADR-0687 enforcement first: a held action's reason is the whole answer, and a change the
    // session has not acknowledged leads the call's own rules and memory under one version line.
    if (input.enforcement !== undefined) {
      const enforcement = input.enforcement;
      const enforced = await step("enforcement", () =>
        enforceAndTell(enforcement, { storage, rules, session, triggers, input, record }),
      );
      session = enforced.session;
      texts.push(...enforced.texts);
      denied = enforced.denied;
    }
    const versionLine = knowledgeVersionLine(rules);
    const memory = denied
      ? null
      : await step("memory", () => callsMemory(input, storage, session.delivered, meter));
    // Recorded once every call has chosen, so the first delivery recorded here carries the selection
    // time of all of them (one recorded above, before memory was read, carries none), a later call's that records nothing included (ADR-0726).
    const chosen: Omit<TerminalDeliveryRecord, "session">[] = [];
    // A held action's reason is the whole answer: the session reads the change, acknowledges, and
    // repeats the call, which then brings the action's rules and memory.
    for (const [index, call] of (denied ? [] : input.calls).entries()) {
      // ADR-0823: a denial that fills the answer leaves later calls no room; the repeated call
      // selects for them, so nothing the provider cuts is counted as delivered.
      if (denied && input.wholeCharacterLimit !== undefined) break;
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
        // What earlier calls of this answer took comes out of the room first.
        ...(input.wholeCharacterLimit === undefined
          ? {}
          : { wholeCharacterLimit: input.wholeCharacterLimit - answerLength(texts) }),
        ...(input.answerCharacterLimit === undefined
          ? {}
          : { answerCharacterLimit: input.answerCharacterLimit }),
      });
      session = { ...session, ...selection.session };
      // A deny reason carries rules only; memory rides on the next allowed call.
      const remembered =
        memory === null || selection.decision === "deny"
          ? null
          : measured(meter, () =>
              memoryForTrigger(memory, callTrigger, {
                delivered: session.delivered,
                conversationId: input.conversationId ?? null,
                characterLimit: input.characterLimit - selection.text.length - 2,
              }),
            );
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
      if (delivery !== null) chosen.push(delivery);
    }
    for (const delivery of chosen)
      session = await step("record", () => record({ session, ...delivery }));
    // pli_c15a8772: past the deadline the hook counts the call's writes as unchecked instead.
    if (input.enforcement !== undefined && !denied && answering())
      await step("call_writes", () =>
        appendCallWrites(input, { ...rules, triggers, delivered: adjusted.delivered }),
      );
    // Past the deadline only the adjustment stays, such as an emptied set after a compaction.
    const kept = answering() ? session : adjusted;
    if (JSON.stringify(kept) !== JSON.stringify(stored))
      await step("session_write", () =>
        writeTerminalKnowledgeSession(
          input.evidenceRoot,
          input.provider,
          input.providerSessionId,
          kept,
        ),
      );
    // Told after the call's own rules, unless the call is held, whose reason is the whole answer.
    if (launched.notice !== null && !denied && answering()) {
      texts.push(launched.notice);
      await step("told", () => launched.told());
    }
    if (texts.length === 0) return NOTHING;
    return {
      decision: denied ? "deny" : "context",
      text: texts.filter((text) => text !== "").join("\n\n"),
    };
  } finally {
    await step("close_store", () => storage.close());
  }
}

/**
 * The pre-tool hook's enforcement for a delivery: holds the call's first action the session may not
 * take yet, or tells the change it has not acknowledged, and records what it told. A call the gate
 * lets through is then refused when an owner rule's profile denies it (ADR-0743).
 */
async function enforceAndTell(
  enforcement: TerminalKnowledgeEnforcementInput,
  context: {
    storage: KnowledgeStoreStorage;
    rules: DeliverableKnowledgeRules;
    session: TerminalKnowledgeSession;
    triggers: readonly KnowledgeDeliveryTrigger[];
    input: {
      evidenceRoot: string;
      provider: TerminalIntegrationProvider;
      providerSessionId: string;
      executionRoot: string;
      calls: readonly TerminalKnowledgeCall[];
      characterLimit: number;
      now: Date;
    };
    record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;
  },
): Promise<{ session: TerminalKnowledgeSession; texts: string[]; denied: boolean }> {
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
  const session =
    told === null
      ? enforced.session
      : await context.record({
          session: enforced.session,
          trigger: enforced.held === null ? "tool_call" : "gate",
          decision: enforced.held === null ? "context" : "deny",
          loadedRuleIds: told.shownRuleIds,
          selectedRuleIds: told.shownRuleIds,
          omittedRules: [],
          outputCharacters: told.text.length,
        });
  const texts = told === null ? [] : [told.text];
  if (enforced.held !== null || enforcement.call === undefined)
    return { session, texts, denied: enforced.held !== null };
  const refused = await refuseRuleDeniedCall({
    evidenceRoot: input.evidenceRoot,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    agent: enforcement.agent,
    rules: context.rules.rules,
    call: enforcement.call,
    now: input.now,
  });
  if (refused !== null) texts.push(refused);
  return { session, texts, denied: refused !== null };
}
