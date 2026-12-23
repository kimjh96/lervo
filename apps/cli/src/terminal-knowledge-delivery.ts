// Knowledge delivery through terminal hooks (ADR-0687, delivery): reads the owner rules of the
// current authority and the session's delivered set, lets core choose what to deliver, then keeps
// the session's state and records what was selected, loaded, and omitted.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  sha256,
  withProcessCostScope as step,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import type { GateMarkerReplayFailure } from "./knowledge-gate-marker-replay.js";
import { knowledgeVersionLine } from "./knowledge-version-line.js";
import {
  tellReplayFailure,
  withSessionEnforcementState,
} from "./terminal-knowledge-enforcement.js";
import {
  enforceAndTell,
  type TerminalKnowledgeEnforcementInput,
} from "./terminal-call-enforcement.js";
import {
  memoryForTrigger,
  readSessionMemory,
  type SessionMemory,
} from "./terminal-memory-delivery.js";
import { measured, type MemorySelectionMeter } from "./terminal-memory-meter.js";
import { trigger, type TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { toolAnswerRecorder, type TerminalToolAnswer } from "./terminal-answer-rule-forms.js";
import { sessionWorkPaths } from "./session-work-paths.js";
import { recordCarriedRuleParts } from "./terminal-carried-rule-parts.js";
import { applyLaunchCarriedRules } from "./terminal-launch-carried-rules.js";
import {
  knowledgeDeliveryRecorder,
  selectionRecord,
  type ObservedKnowledgeCall,
  type TerminalDeliveryRecord,
} from "./terminal-knowledge-delivery-record.js";

import {
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { appendCallWrites } from "./terminal-turn-rules-record.js";
import { callSelection, type TerminalCallRoom } from "./terminal-call-selection.js";

export interface TerminalKnowledgeAnswer {
  decision: "context" | "deny" | "none";
  text: string;
}

export type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
export type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";

const NOTHING: TerminalKnowledgeAnswer = { decision: "none", text: "" };

/** What one knowledge delivery reads: the session, its calls, and the room each answer has. */
export interface TerminalKnowledgeDeliveryInput extends TerminalCallRoom {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[];
  /** Names the turn or tool call in the record; only its digest is kept. */
  occasion: string;
  agentId: string | null;
  /** The conversation the agent works in; its own entries rank first at session start. */
  conversationId?: string | null;
  now: Date;
  session?: (current: TerminalKnowledgeSession) => TerminalKnowledgeSession;
  /** Told the store's newest sequence once it is open, before this delivery records anything. */
  opened?: (knowledgeSeq: number) => void;
  /** The provider transcript, where the observer later checks what reached the model. */
  transcriptPath?: string;
  /** The tool hook's: the call it answers, and the transcript that records it (ADR-0900). */
  observedCall?: ObservedKnowledgeCall;
  enforcement?: TerminalKnowledgeEnforcementInput;
  /** The tool hook's: how its answer ends and whether its call was classified (ADR-0853). */
  toolAnswer?: TerminalToolAnswer;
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
  /**
   * The hook's deadline on the performance clock, which the agent's memory reads of the plan
   * ledger yield to (ADR-0836).
   */
  deadlineMs: number;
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
      deadlineMs: input.deadlineMs,
      now: input.now,
    }).catch(() => null),
  );
}

/** What one call brings from memory in the room its rules left, or null when it brings none. */
function callMemory(
  input: TerminalKnowledgeDeliveryInput,
  memory: SessionMemory | null,
  callTrigger: Awaited<ReturnType<typeof trigger>>,
  selection: ReturnType<typeof callSelection>,
  session: TerminalKnowledgeSession,
  meter: MemorySelectionMeter | undefined,
) {
  // A deny reason carries rules only; memory rides on the next allowed call.
  if (memory === null || selection.decision === "deny") return null;
  return measured(meter, () =>
    memoryForTrigger(memory, callTrigger, {
      delivered: session.delivered,
      conversationId: input.conversationId ?? null,
      characterLimit: input.characterLimit - selection.text.length - 2,
    }),
  );
}

/** The session's state without the ending it last recorded, so the next one is recorded again. */
function withoutRecordedEnding(session: TerminalKnowledgeSession): TerminalKnowledgeSession {
  const { everyReplyRecorded, ...rest } = session;
  return everyReplyRecorded === undefined ? session : rest;
}

/**
 * Delivers knowledge for `calls`, in order, within `characterLimit` each, and keeps the session's
 * state. `session` adjusts the state first: it empties it after a compaction, or marks that the
 * session's pre-tool hook ran. With `enforcement`, the pre-tool hook's, a consequential action the
 * session has not acknowledged the rules for is held, and an unacknowledged change is told once
 * before the call's own rules. A store that cannot open fails the delivery as any other step does,
 * after the adjustment is kept (pli_9928a4a4): the caller says or records the failure, and its own
 * context still goes out.
 */
export async function deliverTerminalKnowledge(
  input: TerminalKnowledgeDeliveryInput,
): Promise<TerminalKnowledgeAnswer> {
  const answering = () => input.answering?.() ?? input.enforcement?.answering() ?? true;
  // The session's state as read and as `session` adjusted it, once both are known. It lives outside
  // the store, so a store that cannot open still keeps the adjustment.
  let read: { stored: TerminalKnowledgeSession; adjusted: TerminalKnowledgeSession } | null = null;
  let storage: KnowledgeStoreStorage | null = null;
  try {
    // Each awaited step runs in a named scope, so a context server that exits while one still
    // runs can say which (resident-context-socket.md).
    const stored = await step("session_read", () =>
      readTerminalKnowledgeSession(input.evidenceRoot, input.provider, input.providerSessionId),
    );
    const adjusted = input.session?.(stored) ?? stored;
    read = { stored, adjusted };
    // pli_9928a4a4: a store that cannot open throws; the pre-tool hook's caller then records the
    // call's actions and writes as unchecked (pli_c15a8772).
    const opened = await step("open_store", () => openKnowledgeStoreStorage(input.evidenceRoot));
    storage = opened;
    const seq = opened.events.latestSeq?.();
    if (seq !== undefined) input.opened?.(seq ?? 0);
    const rules = await step("rules", () =>
      readDeliverableKnowledgeRules(opened, input.executionRoot, sha256(input.providerSessionId)),
    );
    const triggers = await step("triggers", () =>
      Promise.all(input.calls.map((call) => trigger(input.executionRoot, call))),
    );
    let session = withSessionEnforcementState(adjusted, rules, triggers);
    const starts = input.calls.some((call) => call.kind === "session_start");
    // ADR-0853: after a start the context holds no earlier answer, so the next ending is recorded.
    if (starts) session = withoutRecordedEnding(session);
    // ADR-0726: a session without an agent selects no memory, so it has none to time.
    const meter = input.agentId === null ? undefined : input.memoryMeter;
    const { record, recordEnding } = toolAnswerRecorder(
      knowledgeDeliveryRecorder(opened, rules, input, answering, meter),
      input.toolAnswer,
      input.calls,
    );
    if (!starts)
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
        storage: opened,
        record,
      }),
    );
    session = launched.session;
    const texts: string[] = [];
    let denied = false;
    let replayFailure: GateMarkerReplayFailure | null = null;
    // ADR-0687 enforcement first: a held action's reason is the whole answer, and a change the
    // session has not acknowledged leads the call's own rules and memory under one version line.
    if (input.enforcement !== undefined) {
      const enforcement = input.enforcement;
      const enforced = await step("enforcement", () =>
        enforceAndTell(enforcement, { storage: opened, rules, session, triggers, input, record }),
      );
      session = enforced.session;
      texts.push(...enforced.texts);
      denied = enforced.denied;
      replayFailure = enforced.replayFailure;
    }
    const versionLine = knowledgeVersionLine(rules);
    const memory = denied
      ? null
      : await step("memory", () => callsMemory(input, opened, session.delivered, meter));
    // Recorded once every call has chosen, so the first delivery recorded here carries the selection
    // time of all of them (one recorded above, before memory was read, carries none), a later call's that records nothing included (ADR-0726).
    const chosen: {
      call: TerminalKnowledgeCall;
      delivery: Omit<TerminalDeliveryRecord, "session">;
    }[] = [];
    // A held action's reason is the whole answer: the session reads the change, acknowledges, and
    // repeats the call, which then brings the action's rules and memory.
    for (const [index, call] of (denied ? [] : input.calls).entries()) {
      // ADR-0823: a denial that fills the answer leaves later calls no room; the repeated call
      // selects for them, so nothing the provider cuts is counted as delivered.
      if (denied && input.wholeCharacterLimit !== undefined) break;
      const callTrigger = triggers[index]!;
      const selection = callSelection(input, rules, callTrigger, versionLine, session, texts);
      session = { ...session, ...selection.session };
      const remembered = callMemory(input, memory, callTrigger, selection, session, meter);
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
      if (delivery !== null) chosen.push({ call, delivery });
    }
    for (const { call, delivery } of chosen)
      session = await step("record", () => record({ session, ...delivery }, call));
    session = await step("record_ending", () => recordEnding(session, denied ? "deny" : "context"));
    // pli_c15a8772: past the deadline the hook counts the call's writes as unchecked instead.
    if (input.enforcement !== undefined && !denied && answering())
      await step("call_writes", () =>
        appendCallWrites(input, { ...rules, triggers, delivered: adjusted.delivered }),
      );
    // pli_376ccf8b: a replay that failed is told after the call's own rules, which lead with the
    // version line, and only on an answer the call is not held by; the session remembers its kind.
    const replayTold = !denied && answering() ? tellReplayFailure(session, replayFailure) : null;
    if (replayTold !== null) session = replayTold.session;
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
    if (replayTold !== null) texts.push(replayTold.notice);
    if (launched.notice !== null && !denied && answering()) {
      texts.push(launched.notice);
      await step("told", () => launched.told());
    }
    if (texts.length === 0) return NOTHING;
    return {
      decision: denied ? "deny" : "context",
      text: texts.filter((text) => text !== "").join("\n\n"),
    };
  } catch (error) {
    if (read !== null) await keepAdjustment(input, read, error);
    throw error;
  } finally {
    const opened = storage;
    if (opened !== null) await step("close_store", () => opened.close());
  }
}

/**
 * A delivery that fails after `session` adjusted the state still keeps the adjustment, as one past
 * its deadline does: a compaction's emptied delivered set must outlive a failed record, or the
 * rules the model lost stay marked as delivered (pli_dcd2902f). The delivery's own failure is
 * rethrown; a failed write beside it is thrown with it.
 */
async function keepAdjustment(
  input: TerminalKnowledgeDeliveryInput,
  read: { stored: TerminalKnowledgeSession; adjusted: TerminalKnowledgeSession },
  failure: unknown,
): Promise<void> {
  if (JSON.stringify(read.adjusted) === JSON.stringify(read.stored)) return;
  try {
    await step("session_write", () =>
      writeTerminalKnowledgeSession(
        input.evidenceRoot,
        input.provider,
        input.providerSessionId,
        read.adjusted,
      ),
    );
  } catch (writeFailure) {
    throw new AggregateError(
      [failure, writeFailure],
      "The delivery failed, and so did keeping its session adjustment.",
      { cause: writeFailure },
    );
  }
}
