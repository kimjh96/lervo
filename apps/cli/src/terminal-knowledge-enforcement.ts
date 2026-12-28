// Enforcement at a provider's pre-tool hook (ADR-0687, delivery, "Next tool call after a change"
// and "Enforcement points"): a commit, push, merge, or claim is held while the session has not
// acknowledged the current rules, and any other call tells the session the change once. It runs
// after the session's rules are read, so its own fast path compares two digests in memory.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { KnowledgeDeliveryTrigger } from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  type DeliverableKnowledgeRules,
} from "@lervo/repository-knowledge-runtime";

import {
  gateKnowledgeAction,
  knowledgeGateAction,
  knowledgeGateCheckRecord,
  sessionUnreadableReason,
  sessionGateDigest,
  tellKnowledgeChange,
  unidentifiedCheckRecord,
  type KnowledgeGateAction,
  type KnowledgeVersionVerification,
} from "./knowledge-action-gate.js";
import {
  gateMarkerReplayKind,
  gateMarkerReplayNotice,
  replayGateMarkers,
  type GateMarkerReplayFailure,
} from "./knowledge-gate-marker-replay.js";
import type {
  KnowledgeActionCheck,
  KnowledgeActionCheckFailureCause,
} from "@lervo/repository-knowledge-runtime";

import type { SessionAgentLookup } from "./session-agent.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import {
  markFailedOpenCheck,
  recordFailedOpenCheck,
  unrecordedCheckNotice,
} from "./knowledge-gate-check.js";
import { keptCheckNotice, recordOrKeepCheck } from "./knowledge-unrecorded-check.js";
import { TOOL_HOOK_STORE_BUSY_MS, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import {
  MAXIMUM_WRITTEN_PATHS,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

/** What a session is told, and the changes whose text it carries. */
export interface KnowledgeChangeTold {
  text: string;
  shownRuleIds: string[];
}

export interface KnowledgeEnforcement {
  /** The reason the call is refused, or null when it runs. */
  held: KnowledgeChangeTold | null;
  /** The change told with this call's context, or null. */
  change: KnowledgeChangeTold | null;
  /**
   * Why the failed-open replay could not finish, or null when it ran. It never decides the call:
   * the call is checked all the same, and the session is told once (pli_376ccf8b).
   */
  replayFailure: GateMarkerReplayFailure | null;
  /**
   * What to say of each check the store refused to record: the marker keeps it, or nothing does.
   * It is said after the rest of the answer and never decides the call (ADR-0855).
   */
  recordNotices: string[];
  session: TerminalKnowledgeSession;
}

/**
 * The session with the rules it is first given as its baseline, and the writes `triggers` name
 * kept: this call's, and those a look at the checkout found.
 */
export function withSessionEnforcementState(
  session: TerminalKnowledgeSession,
  rules: Pick<DeliverableKnowledgeRules, "deliverySetDigest" | "version">,
  triggers: readonly KnowledgeDeliveryTrigger[],
): TerminalKnowledgeSession {
  // A possible write names paths it may never write (ADR-0860), so none of them counts as written.
  const written = triggers.flatMap((trigger) =>
    trigger.kind === "written" || (trigger.kind === "write" && trigger.possible !== true)
      ? trigger.paths
      : [],
  );
  return {
    ...session,
    ...(session.baseline === undefined
      ? { baseline: { deliverySetDigest: rules.deliverySetDigest, version: rules.version } }
      : {}),
    ...(written.length === 0
      ? {}
      : {
          writtenPaths: [
            ...(session.writtenPaths ?? []).filter((path) => !written.includes(path)),
            ...new Set(written),
          ].slice(-MAXIMUM_WRITTEN_PATHS),
        }),
  };
}

/**
 * Holds the call's first action the session may not take yet, recording every action it checks,
 * or else tells the change once. Only a session whose pre-tool hook Lervo observed is told at a
 * tool call; a session without one learns of it at the gate. Telling never holds anything.
 */
export async function enforceBeforeToolCall(input: {
  storage: KnowledgeStoreStorage;
  rules: DeliverableKnowledgeRules;
  session: TerminalKnowledgeSession;
  triggers: readonly KnowledgeDeliveryTrigger[];
  /** What the session's launch records say of its agent; `unreadable` refuses each action. */
  agent: SessionAgentLookup;
  providerSessionId: string;
  executionRoot: string;
  characterLimit: number;
  versionVerification: KnowledgeVersionVerification;
  /** False once the hook stopped waiting; a check made after that is recorded as late. */
  answering: () => boolean;
  checkId: (action: KnowledgeGateAction) => string;
  now: Date;
}): Promise<KnowledgeEnforcement> {
  const replayFailure = await replayGateMarkers(input.storage, input.executionRoot);
  const actor = input.agent.status === "agent" ? "agent" : "unmanaged";
  const recordNotices: string[] = [];
  const keepCheck = async (check: KnowledgeActionCheck): Promise<void> => {
    const notice = await recordCheckNotice(input.storage, input.executionRoot, check, input.now);
    if (notice !== null && !recordNotices.includes(notice)) recordNotices.push(notice);
  };
  let session = replayFailure === null ? forgettingReplayFailure(input.session) : input.session;
  for (const trigger of input.triggers) {
    if (trigger.kind !== "action" || !knowledgeGateAction(trigger.action)) continue;
    // Records that do not read leave the session unknown, so its check cannot finish: the call is
    // refused with its code (owner rule `rule_71ba2fb394f82b0827829cd2`), never recorded as a
    // person's allowed action. Past the hook's wait the action already ran; it is recorded all the
    // same, under the hook's check ID, so the check counts as finished late rather than as one that
    // never finished (ADR-0855). A store no session can acknowledge in refuses nothing.
    if (input.agent.status === "unreadable") {
      if (!knowledgeStoreWritable(input.storage)) continue;
      const refusing = input.answering();
      await keepCheck(
        unidentifiedCheckRecord({
          executionRoot: input.executionRoot,
          action: trigger.action,
          enforcementPoint: "provider_hook",
          checkId: input.checkId(trigger.action),
        }),
      );
      if (!refusing) continue;
      const text = sessionUnreadableReason(trigger.action);
      const held = { text, shownRuleIds: [] };
      return { held, change: null, replayFailure, recordNotices, session };
    }
    const gated = await gateKnowledgeAction({
      storage: input.storage,
      rules: input.rules,
      session,
      actor,
      action: trigger.action,
      executionRoot: input.executionRoot,
      characterLimit: input.characterLimit,
    });
    // ADR-0855: a check the hook stopped waiting for still records what it decided, as late. A
    // store that refuses the record never undoes the decision; one that takes none holds none.
    if (knowledgeStoreWritable(input.storage))
      await keepCheck(
        knowledgeGateCheckRecord({
          decision: gated.decision,
          actor,
          providerSessionId: input.providerSessionId,
          executionRoot: input.executionRoot,
          action: trigger.action,
          enforcementPoint: "provider_hook",
          versionVerification: input.versionVerification,
          checkId: input.checkId(trigger.action),
          late: !input.answering(),
        }),
      );
    session = gated.session;
    if (gated.reason !== null)
      return {
        held: { text: gated.reason, shownRuleIds: gated.shownRuleIds },
        change: null,
        replayFailure,
        recordNotices,
        session,
      };
  }
  const current = input.rules.deliverySetDigest;
  if (
    session.preToolHookObservedAt === null ||
    sessionGateDigest(input.rules, session) === current ||
    session.changeToldDigest === current
  )
    return { held: null, change: null, replayFailure, recordNotices, session };
  const told = await tellKnowledgeChange({
    storage: input.storage,
    rules: input.rules,
    session,
    executionRoot: input.executionRoot,
    occasion: { kind: "tool_call", heldUntilAcknowledged: actor === "agent" },
    characterLimit: input.characterLimit,
  });
  return {
    held: null,
    change: { text: told.text, shownRuleIds: told.shownRuleIds },
    replayFailure,
    recordNotices,
    session: told.session,
  };
}

/**
 * Records a check the hook decided, or keeps it in the checkout's marker, and answers what to say
 * when the store did not take it. Never throws: the decision stands whether or not it is recorded.
 */
const recordCheckNotice = (
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  check: KnowledgeActionCheck,
  now: Date,
): Promise<string | null> =>
  recordOrKeepCheck(storage, executionRoot, check, now).then(
    (kept) => (kept.place === "store" ? null : keptCheckNotice(kept.error)),
    (error: unknown) => unrecordedCheckNotice(failedOpenReplayKind(error)),
  );

/**
 * The notice of a failed replay with the session that remembers its kind, or null when the replay
 * ran or this session was told that kind already, so a marker that stays unreadable is told once
 * (pli_376ccf8b).
 */
export function tellReplayFailure(
  session: TerminalKnowledgeSession,
  replayFailure: GateMarkerReplayFailure | null,
): { notice: string; session: TerminalKnowledgeSession } | null {
  if (replayFailure === null) return null;
  const kind = gateMarkerReplayKind(replayFailure);
  if (session.replayFailureTold === kind) return null;
  return {
    notice: gateMarkerReplayNotice(replayFailure),
    session: { ...session, replayFailureTold: kind },
  };
}

/** The session without a replay failure it was told, once a replay ran, so a later one is told. */
function forgettingReplayFailure(session: TerminalKnowledgeSession): TerminalKnowledgeSession {
  if (session.replayFailureTold === undefined) return session;
  const forgotten = { ...session };
  delete forgotten.replayFailureTold;
  return forgotten;
}

/**
 * Keeps the text of each rule file delivered while the repository holds its rules in this host's
 * content store, so a later change can show what the session was given. The store's own rules are
 * there already. Content-addressed, so a rule delivered again writes nothing.
 */
export async function retainDeliveredRuleTexts(
  storage: KnowledgeStoreStorage,
  rules: DeliverableKnowledgeRules,
  ruleIds: readonly string[],
): Promise<void> {
  if (rules.authority !== "repository") return;
  for (const rule of rules.rules) {
    if (!ruleIds.includes(rule.ruleId)) continue;
    const uri = `lervo-cas://sha256/${rule.contentHash.slice("sha256:".length)}`;
    if (!(await storage.artifacts.has(uri))) await storage.artifacts.put(rule.text);
  }
}

/** How long recording a check that could not finish may take before the marker keeps it. */
const UNCHECKED_RECORD_MS = 1_000;

/**
 * Records each consequential action of a call the pre-tool hook let run without finishing its
 * check, as `failed_open` at `provider_hook` with why and the check's ID (owner rule
 * `rule_71ba2fb394f82b0827829cd2`, ADR-0855). A store that cannot be written, or a record that does
 * not finish in time, leaves the checkout's marker. `gh pr merge` has no other gate, nor has a
 * commit where Lervo installed no Git hook. Answers what to say of each action whose record neither
 * the store nor the marker is known to hold, for the hook's answer; empty when each is kept.
 */
export async function recordUncheckedActions(
  workingDirectory: string,
  calls: readonly TerminalKnowledgeCall[],
  now: Date,
  cause: Exclude<KnowledgeActionCheckFailureCause, "lervo_missing" | "gate_failed">,
  checkId: (action: KnowledgeGateAction) => string,
): Promise<string[]> {
  const unrecorded = new Set<string>();
  for (const call of calls) {
    if (call.kind !== "action" || !knowledgeGateAction(call.action)) continue;
    const action = call.action;
    const failure = { cause, checkId: checkId(action) };
    const kind = await withinTerminalDeadline(
      performance.now() + UNCHECKED_RECORD_MS,
      "unchecked_record",
      (abandoned) =>
        recordFailedOpenCheck(workingDirectory, action, "provider_hook", now, failure, {
          busyTimeoutMs: TOOL_HOOK_STORE_BUSY_MS,
          abandoned,
        }),
    ).catch(() => markFailedOpenCheck(workingDirectory, action, "provider_hook", now, failure));
    if (kind !== null) unrecorded.add(unrecordedActionNotice(action, kind));
  }
  return [...unrecorded];
}

/**
 * What the hook's answer says of an action it let run without finishing its check and without a
 * record known to be kept. A record that ran out of time may still land, so it claims no more.
 */
const unrecordedActionNotice = (action: KnowledgeGateAction, kind: string): string =>
  `knowledge_gate_unrecorded (${kind}): Lervo did not finish checking this ${action} against the owner rules before it ran, and could not confirm a record of that. Say in your answer that this ${action} ran without that check.`;
