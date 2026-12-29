// Knowledge delivery through terminal hooks (ADR-0687, delivery): reads the owner rules of the
// current authority and the session's delivered set, lets core choose what to deliver, then keeps
// the session's state and records what was selected, loaded, and omitted.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  sha256,
  type KnowledgeDeliveryTrigger,
  withProcessCostScope as step,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  readDeliverableKnowledgeRules,
  type DeliverableKnowledgeRules,
  type DutyEntry,
} from "@lervo/repository-knowledge-runtime";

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
import { readSessionMemory, type SessionMemory } from "./terminal-memory-delivery.js";
import { measured, type MemorySelectionMeter } from "./terminal-memory-meter.js";
import { trigger, type TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { toolAnswerRecorder, type TerminalToolAnswer } from "./terminal-answer-rule-forms.js";
import { sessionWorkPaths } from "./session-work-paths.js";
import { applyCarriedRules } from "./terminal-carried-rules.js";
import type { LaunchCarriedRules } from "./terminal-launch-carried-rules.js";
import {
  DELIVERY_UNRECORDED_NOTICE,
  knowledgeDeliveryRecorder,
  type ObservedKnowledgeCall,
} from "./terminal-knowledge-delivery-record.js";

import { keepAdjustment, readKeptSession, type KeptSession } from "./terminal-kept-session.js";
import type { HoldDeliveredMark, TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { writesByHeldRules } from "./terminal-held-rules.js";
import { appendCallWrites } from "./terminal-turn-rules-record.js";
import type { TerminalCallRoom } from "./terminal-call-selection.js";
import { answerCallSteps } from "./terminal-call-steps.js";
import { governingDocumentsNotice } from "./terminal-governing-documents.js";
import { firstEntryGiven } from "./terminal-given-entry.js";
import { readShellWrites, type ShellWrites } from "./terminal-shell-writes.js";

export interface TerminalKnowledgeAnswer {
  decision: "context" | "deny" | "none";
  text: string;
  /** The text a duty check trial asks the duties of (ADR-0974); null when it gave none it asks. */
  given: DutyEntry | null;
}

export type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
export type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";

const NOTHING: TerminalKnowledgeAnswer = { decision: "none", text: "", given: null };

/** What one knowledge delivery reads: the session, its calls, and the room each answer has. */
export interface TerminalKnowledgeDeliveryInput extends TerminalCallRoom {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  /**
   * The subagent whose context the answer goes to, when it is not the session's own: that context
   * holds only what was delivered to it, so its state is apart from the session's (ADR-0941).
   */
  subagentId?: string;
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
   * A prompt's: receives the write that marks what this answer carries. Without it the mark is
   * written before this returns.
   */
  holdMark?: HoldDeliveredMark;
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
  /** How long each store write waits for another writer; the store's own default when absent. */
  busyTimeoutMs?: number;
}

/**
 * The agent's own memory for the calls (ADR-0693), read under the meter; null for a session
 * without an agent's memory, calls that select none, or a failed read, which delivers rules alone.
 * A prompt carries none here (its recall is `deliverPromptMemory`), so calls that are all prompts
 * read none. A session start ranks every entry; any other call reads only what its steps select.
 */
async function callsMemory(
  input: TerminalKnowledgeDeliveryInput,
  storage: KnowledgeStoreStorage,
  session: TerminalKnowledgeSession,
  shell: Pick<ShellWrites, "steps" | "writtenMemory">,
  meter: MemorySelectionMeter | undefined,
): Promise<SessionMemory | null> {
  if (input.calls.every((call) => call.kind === "prompt")) return null;
  const starts = input.calls.some((call) => call.kind === "session_start");
  const triggers = [...shell.steps.map(({ memory }) => memory), shell.writtenMemory].filter(
    (trigger) => trigger !== null,
  );
  return measured(meter, () =>
    readSessionMemory({
      storage,
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      agentId: input.agentId,
      delivered: session.delivered,
      givenBefore: session.memoryGivenBefore,
      ...(starts ? { workPaths: sessionWorkPaths } : { triggers }),
      deadlineMs: input.deadlineMs,
      now: input.now,
    }).catch(() => null),
  );
}

/** The call's steps with what earlier commands wrote; only the pre-tool hook's look at it. */
async function shellWrites(
  input: TerminalKnowledgeDeliveryInput,
  triggers: readonly KnowledgeDeliveryTrigger[],
  session: TerminalKnowledgeSession,
  rules: DeliverableKnowledgeRules,
): Promise<ShellWrites> {
  if (input.enforcement !== undefined)
    return readShellWrites({ ...input, triggers, session, rules });
  return {
    steps: triggers.map((each, index) => ({
      call: input.calls[index]!,
      rules: each,
      memory: each,
    })),
    found: [],
    written: null,
    writtenMemory: null,
    uncheckedCommit: false,
    after: (kept) => kept,
  };
}

/** The room the calls have once the notice of rules that no longer apply takes its own. */
function roomBeside(
  input: TerminalKnowledgeDeliveryInput,
  notice: string | null,
): TerminalKnowledgeDeliveryInput {
  if (input.textCharacterLimit === undefined || notice === null) return input;
  const left = Math.max(0, input.textCharacterLimit - notice.length - "\n\n".length);
  return {
    ...input,
    characterLimit: Math.min(input.characterLimit, left),
    textCharacterLimit: left,
  };
}

/** The knowledge store, opened with the wait for its write lock the caller gives, if it gives one. */
function openDeliveryStore(input: TerminalKnowledgeDeliveryInput) {
  return openKnowledgeStoreStorage(
    input.evidenceRoot,
    input.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: input.busyTimeoutMs },
  );
}

/** The documents that name the calls' files, in the room left after the texts said `before`. */
function governingStep(
  room: TerminalKnowledgeDeliveryInput,
  triggers: readonly KnowledgeDeliveryTrigger[],
  session: TerminalKnowledgeSession,
  before: readonly string[],
) {
  return step("governing_documents", () =>
    governingDocumentsNotice({
      evidenceRoot: room.evidenceRoot,
      executionRoot: room.executionRoot,
      triggers,
      session,
      characterLimit: room.governingCharacterLimit ?? room.characterLimit,
      before,
    }),
  );
}

/** The session's state without the ending it last recorded, so the next one is recorded again. */
function withoutRecordedEnding(session: TerminalKnowledgeSession): TerminalKnowledgeSession {
  const { everyReplyRecorded, ...rest } = session;
  return everyReplyRecorded === undefined ? session : rest;
}

/** Keeps what an answer marks as given: now, or as it goes out where the caller holds its marks. */
async function keepMarks(
  kept: KeptSession,
  session: TerminalKnowledgeSession,
  launched: Pick<LaunchCarriedRules, "told"> | null,
  holdMark: HoldDeliveredMark | undefined,
): Promise<void> {
  const told = () => step("told", async () => launched?.told());
  if (holdMark !== undefined)
    return holdMark(async () => {
      await kept.add(session);
      await told();
    });
  await kept.keep(session);
  await told();
}

/**
 * Delivers knowledge for `calls`, in order, within `characterLimit` each, and keeps the session's
 * state. `session` adjusts the state first: it empties it after a compaction, or marks that the
 * session's pre-tool hook ran. The adjustment is on disk before the store opens, because the hook's
 * process may end at its deadline in any later step (ADR-0989). With `enforcement`, the pre-tool
 * hook's, a consequential action the session has not acknowledged the rules for is held, and an
 * unacknowledged change is told once before the call's own rules. A store that cannot open fails the delivery as any other step does
 * (pli_9928a4a4): the caller says or records the failure, and its own context still goes out.
 */
export async function deliverTerminalKnowledge(
  input: TerminalKnowledgeDeliveryInput,
): Promise<TerminalKnowledgeAnswer> {
  const answering = () => input.answering?.() ?? input.enforcement?.answering() ?? true;
  // The session's state once it is read. It lives outside the store, so a store that cannot open
  // still keeps the adjustment.
  let state: KeptSession | null = null;
  let storage: KnowledgeStoreStorage | null = null;
  try {
    // Each awaited step runs in a named scope, so a context server that exits while one still
    // runs can say which (resident-context-socket.md).
    const kept = await readKeptSession(input);
    state = kept;
    const { adjusted } = kept;
    // One that fails here is tried again at the end, or beside the failure that ends the delivery.
    await kept.keep(adjusted).catch(() => undefined);
    // pli_9928a4a4: a store that cannot open throws; the pre-tool hook's caller then records the
    // call's actions and writes as unchecked (pli_c15a8772).
    const opened = await step("open_store", () => openDeliveryStore(input));
    storage = opened;
    const seq = opened.events.latestSeq?.();
    if (seq !== undefined) input.opened?.(seq ?? 0);
    const rules = await step("rules", () =>
      readDeliverableKnowledgeRules(opened, input.executionRoot, sha256(input.providerSessionId)),
    );
    const triggers = await step("triggers", () =>
      Promise.all(input.calls.map((call) => trigger(input.executionRoot, call))),
    );
    const shell = await step("shell_writes", () => shellWrites(input, triggers, adjusted, rules));
    const calls = shell.steps.flatMap((each) => (each.ofCommit === true ? [] : [each.rules]));
    const written = shell.written === null ? [] : [shell.written];
    // What a look found is this turn's; the rest `written` covers may be an earlier turn's.
    const found = { kind: "written" as const, paths: shell.found.map(({ path }) => path) };
    let session = withSessionEnforcementState(adjusted, rules, [...calls, found]);
    const starts = input.calls.some((call) => call.kind === "session_start");
    // ADR-0853: after a start the context holds no earlier answer, so the next ending is recorded.
    if (starts) session = withoutRecordedEnding(session);
    // ADR-0726: a session without an agent selects no memory, so it has none to time.
    const meter = input.agentId === null ? undefined : input.memoryMeter;
    // Set by the recorder, read after it; a holder keeps its type through the closure.
    const missed = { delivery: false };
    const unrecorded = () => void (missed.delivery = true);
    const { record, recordEnding } = toolAnswerRecorder(
      knowledgeDeliveryRecorder(opened, rules, input, answering, unrecorded, meter),
      input.toolAnswer,
      input.calls,
    );
    const carried = { storage: opened, rules, session, starts, record };
    const launched = await applyCarriedRules(input, carried);
    // Kept now, whatever comes of this answer; one that fails is kept with the answer's own.
    await kept.carry(session, launched.session).catch(() => undefined);
    session = launched.session;
    const texts: string[] = [];
    let denied = false;
    let replayFailure: GateMarkerReplayFailure | null = null;
    let recordNotices: readonly string[] = [];
    // ADR-0687 enforcement first: a held action's reason is the whole answer, and a change the
    // session has not acknowledged leads the call's own rules and memory under one version line.
    if (input.enforcement !== undefined) {
      const enforcement = input.enforcement;
      const enforced = await step("enforcement", () =>
        enforceAndTell(enforcement, {
          storage: opened,
          rules,
          session,
          triggers: calls,
          input,
          record,
        }),
      );
      session = enforced.session;
      texts.push(...enforced.texts);
      denied = enforced.denied;
      ({ replayFailure, recordNotices } = enforced);
    }
    const versionLine = knowledgeVersionLine(rules);
    const memory = denied
      ? null
      : await step("memory", () => callsMemory(input, opened, session, shell, meter));
    // A held action's reason is the whole answer: the session reads the change, acknowledges, and
    // repeats the call, which then brings the action's rules and memory.
    const room = roomBeside(input, launched.notice);
    const answered = denied
      ? null
      : answerCallSteps({ room, rules, memory, meter, versionLine, shell, session, texts });
    if (answered !== null) ({ session, denied } = answered);
    const chosen = answered?.chosen ?? [];
    for (const { call, delivery } of chosen)
      session = await step("record", () => record({ session, ...delivery }, call));
    session = await step("record_ending", () => recordEnding(session, denied ? "deny" : "context"));
    // The next answer's ending is recorded again, since this one's may not be on record.
    if (missed.delivery) session = withoutRecordedEnding(session);
    session = shell.after(session, {
      denied,
      writtenRulesLeft: written.length > 0 && answered?.writtenRulesGiven !== true,
      remembers: input.agentId !== null,
    });
    // pli_c15a8772: past the deadline the hook counts the call's writes as unchecked instead. A
    // held call writes nothing, but what an earlier command wrote is written all the same.
    if (input.enforcement !== undefined && answering())
      await step("call_writes", () =>
        appendCallWrites(input, {
          ...rules,
          triggers: denied ? [] : calls,
          delivered: launched.session.delivered,
          found: writesByHeldRules(shell.found, adjusted),
          uncheckedCommit: shell.uncheckedCommit && !denied,
        }),
      );
    // pli_376ccf8b: a replay that failed is told after the call's own rules, which lead with the
    // version line, and only on an answer the call is not held by; the session remembers its kind.
    const replayTold = !denied && answering() ? tellReplayFailure(session, replayFailure) : null;
    if (replayTold !== null) session = replayTold.session;
    // ADR-1022: last, in the room the provider's answer has left, since the first call on a file is
    // also the one its rules fill their own room at; never on a held call, whose repeat brings it.
    const after = [replayTold?.notice ?? null, launched.notice].filter((text) => text !== null);
    const governing = denied
      ? null
      : await governingStep(room, triggers, session, [...texts, ...after]);
    if (governing !== null) session = governing.session;
    // Past the deadline only the adjustment stays, such as an emptied set after a compaction.
    if (!answering()) await kept.keep(kept.adjusted);
    else await keepMarks(kept, session, denied ? null : launched, input.holdMark);
    // Told after the call's own rules, unless the call is held, whose reason is the whole answer.
    if (replayTold !== null) texts.push(replayTold.notice);
    if (launched.notice !== null && !denied && answering()) texts.push(launched.notice);
    if (governing !== null && governing.text !== null && answering()) texts.push(governing.text);
    // ADR-0855: what the store refused to record is said last, so a refusal starts with its code.
    texts.push(...recordNotices);
    if (missed.delivery) texts.push(DELIVERY_UNRECORDED_NOTICE);
    if (texts.length === 0) return NOTHING;
    return {
      decision: denied ? "deny" : "context",
      text: texts.filter((text) => text !== "").join("\n\n"),
      given: firstEntryGiven(chosen, rules, memory),
    };
  } catch (error) {
    if (state !== null) await keepAdjustment(state, error);
    throw error;
  } finally {
    const opened = storage;
    if (opened !== null) await step("close_store", () => opened.close());
  }
}
