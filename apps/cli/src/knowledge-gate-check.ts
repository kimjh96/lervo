// One acknowledgement-gate check outside a provider hook (ADR-0687, delivery, "Enforcement
// points"): a Lervo Git hook before a commit or push, or the claim command before it writes. The
// checkout finds its store and session state through its Lervo workspace binding; the session is
// the one the command's environment names. What earlier gates left in the checkout for the next
// call to record is recorded just before this check's own record (knowledge-gate-marker-replay.ts).
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  readDeliverableKnowledgeRules,
  recordKnowledgeActionCheck,
  type KnowledgeActionCheck,
  type KnowledgeActionCheckFailure,
} from "@lervo/repository-knowledge-runtime";

import {
  gateKnowledgeAction,
  knowledgeCheckoutDigest,
  LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
  knowledgeGateCheckRecord,
  sessionUnreadableReason,
  unidentifiedCheckRecord,
  type KnowledgeGateAction,
  type KnowledgeVersionVerification,
} from "./knowledge-action-gate.js";
import { failedOpenReplayKind, leaveFailedOpenMarker } from "./knowledge-failed-open-marker.js";
import { replayGateMarkers, type GateMarkerReplayFailure } from "./knowledge-gate-marker-replay.js";
import type { KnowledgeGateTimes } from "./knowledge-gate-times.js";
import type { CheckClaim, CheckDecision } from "./knowledge-late-check.js";
import { knowledgeCommandIdentity } from "./knowledge-session-identity.js";
import { recordOrKeepCheck } from "./knowledge-unrecorded-check.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  mergeTerminalKnowledgeSession,
  readTerminalKnowledgeSession,
  subagentKnowledgeKeys,
} from "./terminal-knowledge-session.js";
import { resolveTerminalRoots, type TerminalRoots } from "./terminal-roots.js";

/** A Git hook's or the claim command's reason fits a terminal, as a provider hook's does. */
const REASON_CHARACTERS = 9000;

export interface KnowledgeGateCheck {
  /**
   * `allowed` or `held`; `refused` when the launch records that name the AI session's agent did
   * not read, so the check could not finish and the action does not run, recorded as
   * `failed_open` with cause `session_unreadable`; `inactive` when the store does not take schema 20
   * events yet, so no session could acknowledge and nothing is held or recorded; `late` when the
   * hook stopped waiting before the check decided, so the action already ran and the check is
   * recorded with its late outcome, and the session is not marked told (ADR-0855).
   */
  outcome: "allowed" | "held" | "refused" | "inactive" | "late";
  /** What the caller shows for a `held` or `refused` action; null for every other outcome. */
  reason: string | null;
  /** Whether `knowledge.action.checked` was written. */
  recorded: boolean;
  /**
   * Why the store refused this check's record, which the checkout's marker keeps for the next
   * Lervo call to record as decided (pli_6de1981d), or null.
   */
  kept: { error: unknown } | null;
  /**
   * Why the markers gates left before could not be replayed, or null. The markers
   * stay for a later call, and this action is checked all the same: a replay of past actions never
   * decides the current one (pli_9d2785db).
   */
  replayFailure: GateMarkerReplayFailure | null;
}

export async function checkKnowledgeAction(input: {
  workingDirectory: string;
  action: KnowledgeGateAction;
  enforcementPoint: Exclude<KnowledgeActionCheck["enforcementPoint"], "provider_hook">;
  environment: NodeJS.ProcessEnv;
  now: Date;
  versionVerification?: KnowledgeVersionVerification;
  /** The working directory's roots when the caller already resolved them. */
  roots?: TerminalRoots;
  /** The Git hook's claim on this check's result; a check without one always owns it. */
  claim?: CheckClaim;
  /**
   * Runs once the action is let run, in time or late, and before this call writes to the store,
   * the records earlier gates left included: a write waits for the store's one writer, and nothing
   * the hook's wait bounds may wait behind it. The writes follow, also when the hook has stopped
   * waiting. It must not reject.
   */
  beforeRecord?: () => Promise<void>;
  /** Where a Git hook's gate marks the stages it reaches. */
  times?: KnowledgeGateTimes | undefined;
}): Promise<KnowledgeGateCheck> {
  // Settled once, as soon as the check decides and before it records or writes, so the hook acts on
  // the decision at its deadline and a check never records twice. Every path settles, so a claim
  // the hook took is removed by the gate that finds it.
  const lateCheck = async (decision: CheckDecision, claim = input.claim) =>
    claim !== undefined && (await claim.settle(decision)) === "hook" ? { checkId: claim.id } : null;
  const { evidenceRoot, executionRoot } =
    input.roots ?? (await resolveTerminalRoots(input.workingDirectory));
  const storage = await openKnowledgeStoreStorage(evidenceRoot);
  input.times?.reached("store_opened");
  try {
    if (!knowledgeStoreWritable(storage)) {
      await lateCheck(ALLOWED);
      await input.beforeRecord?.();
      const replayFailure = await replayGateMarkers(storage, executionRoot);
      return { outcome: "inactive", reason: null, recorded: false, kept: null, replayFailure };
    }
    const found = await knowledgeCommandIdentity(input.environment);
    if (found.status === "unreadable") {
      // Finished, in time or late, the check records why it could not decide under the hook's
      // check ID, so a reader counts it as finished, not as one that never did (ADR-0855).
      // In time, the action is refused: run now, it would pass a check nobody finished.
      const reason = sessionUnreadableReason(input.action);
      const late = await lateCheck({ outcome: "held", reason });
      if (late !== null) await input.beforeRecord?.();
      const replayFailure = await replayGateMarkers(storage, executionRoot);
      const place = await recordOrKeepCheck(
        storage,
        executionRoot,
        unidentifiedCheckRecord({
          executionRoot,
          action: input.action,
          enforcementPoint: input.enforcementPoint,
          checkId: input.claim?.id ?? null,
        }),
        input.now,
      );
      return {
        outcome: late === null ? "refused" : "late",
        reason: late === null ? reason : null,
        recorded: place.place === "store",
        kept: place.place === "marker" ? { error: place.error } : null,
        replayFailure,
      };
    }
    const identity = found.status === "agent" ? found : null;
    const rules = await readDeliverableKnowledgeRules(
      storage,
      executionRoot,
      identity === null ? undefined : sha256(identity.providerSessionId),
    );
    input.times?.reached("rules_read");
    const stored =
      identity === null
        ? EMPTY_TERMINAL_KNOWLEDGE_SESSION
        : await readTerminalKnowledgeSession(
            evidenceRoot,
            identity.provider,
            identity.providerSessionId,
          );
    const gated = await gateKnowledgeAction({
      storage,
      rules,
      session: stored,
      actor: identity === null ? "unmanaged" : "agent",
      action: input.action,
      executionRoot,
      characterLimit: REASON_CHARACTERS,
    });
    // The hook that stopped waiting showed nothing, so a late check leaves the session as it was:
    // its next tool call is held, or told, with the rule's words (ADR-0855).
    const late = await lateCheck(
      gated.decision.outcome === "held" ? { outcome: "held", reason: gated.reason ?? "" } : ALLOWED,
    );
    if (
      identity !== null &&
      late === null &&
      gated.session !== stored &&
      (await onlyContext(evidenceRoot, identity.provider, identity.providerSessionId))
    )
      await mergeTerminalKnowledgeSession(
        evidenceRoot,
        identity.provider,
        identity.providerSessionId,
        { before: stored, after: gated.session },
        input.now,
      );
    if (late !== null || gated.decision.outcome !== "held") await input.beforeRecord?.();
    const replayFailure = await replayGateMarkers(storage, executionRoot);
    // The hook may already have acted on the decision, so a record the store refuses is kept for
    // the next Lervo call, in time or late, with the decision and who made it (pli_6de1981d).
    const place = await recordOrKeepCheck(
      storage,
      executionRoot,
      knowledgeGateCheckRecord({
        decision: gated.decision,
        actor: identity === null ? "unmanaged" : "agent",
        providerSessionId: identity?.providerSessionId ?? null,
        executionRoot,
        action: input.action,
        enforcementPoint: input.enforcementPoint,
        versionVerification: input.versionVerification ?? LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
        checkId: input.claim?.id ?? null,
        late: late !== null,
      }),
      input.now,
    );
    const recorded = place.place === "store";
    const kept = place.place === "marker" ? { error: place.error } : null;
    return late === null
      ? { outcome: gated.decision.outcome, reason: gated.reason, recorded, kept, replayFailure }
      : { outcome: "late", reason: null, recorded, kept, replayFailure };
  } finally {
    await storage.close();
  }
}

/**
 * Whether the session's own context is the only one that can have run this action. The environment
 * names the session and not the subagent, so once a subagent has made a call, what the reason said
 * may have reached that subagent alone. It is then not kept as told: the session's own context is
 * told at its next tool call, at worst a second time, and never misses the change (ADR-0941).
 */
const onlyContext = async (...session: Parameters<typeof subagentKnowledgeKeys>) =>
  (await subagentKnowledgeKeys(...session)).length === 0;

const ALLOWED: CheckDecision = { outcome: "allowed" };

/**
 * Records that a check could not finish (`failed_open`), with why, or, when even that cannot be
 * written, leaves the checkout's marker for the next Lervo call. Never throws: a Git hook has
 * already let its action run, and a claim is refused with its own reason. Answers null once the record is kept in either
 * place, and otherwise the kind of the failure that left it in neither, for the caller to say.
 * `bounds` is for a caller with a deadline: how long the store write waits for another writer, and
 * the signal that the caller went on and keeps the check itself, after which nothing is written
 * here, so one check is not recorded twice.
 */
export async function recordFailedOpenCheck(
  workingDirectory: string,
  action: KnowledgeGateAction,
  enforcementPoint: KnowledgeActionCheck["enforcementPoint"],
  now: Date,
  failure: KnowledgeActionCheckFailure,
  bounds: { busyTimeoutMs?: number; abandoned?: AbortSignal } = {},
): Promise<string | null> {
  const { abandoned, ...store } = bounds;
  let executionRoot = workingDirectory;
  try {
    const roots = await resolveTerminalRoots(workingDirectory);
    executionRoot = roots.executionRoot;
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot, store);
    try {
      if (abandoned?.aborted === true) return null;
      if (knowledgeStoreWritable(storage)) {
        recordKnowledgeActionCheck(
          storage,
          {
            actor: "unmanaged",
            checkoutDigest: knowledgeCheckoutDigest(executionRoot),
            action,
            enforcementPoint,
            acknowledgedRuleSetDigest: null,
            currentRuleSetDigest: null,
            outcome: "failed_open",
            versionVerification: "unverified",
            failure,
          },
          now,
        );
        return null;
      }
    } finally {
      await storage.close();
    }
  } catch {
    // The marker below keeps the gap.
  }
  if (abandoned?.aborted === true) return null;
  return markFailedOpenCheck(executionRoot, action, enforcementPoint, now, failure);
}

/**
 * Leaves the checkout's marker for a check no store record holds. Never throws: answers null once
 * the marker holds it, and otherwise the kind of the failure that kept it out.
 */
export async function markFailedOpenCheck(
  directory: string,
  action: KnowledgeGateAction,
  enforcementPoint: KnowledgeActionCheck["enforcementPoint"],
  now: Date,
  failure: KnowledgeActionCheckFailure,
): Promise<string | null> {
  try {
    const left = await leaveFailedOpenMarker(directory, action, enforcementPoint, now, failure);
    return left ? null : NO_GIT_DIRECTORY;
  } catch (error) {
    return failedOpenReplayKind(error);
  }
}

/** The kind of a miss whose checkout has no Git directory to keep a marker in. */
const NO_GIT_DIRECTORY = "no_git_directory";

/**
 * What a caller says of a check that left no record: not in the store and not in the marker.
 * `kind` names the failure, never its message, which can name a path.
 */
export const unrecordedCheckNotice = (kind: string): string =>
  `Lervo could not record this check (knowledge_gate_unrecorded, ${kind}); no count of checks will hold it.`;
