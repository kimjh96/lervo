// One acknowledgement-gate check outside a provider hook (ADR-0687, delivery, "Enforcement
// points"): a Lervo Git hook before a commit or push, or the claim command before it writes. The
// checkout finds its store and session state through its Lervo workspace binding; the session is
// the one the command's environment names. A failed-open marker left in the checkout is recorded
// first.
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
  recordKnowledgeGateCheck,
  recordUnidentifiedCheck,
  type KnowledgeGateAction,
  type KnowledgeVersionVerification,
} from "./knowledge-action-gate.js";
import { leaveFailedOpenMarker, replayFailedOpenMarker } from "./knowledge-failed-open-marker.js";
import type { CheckClaim } from "./knowledge-late-check.js";
import { knowledgeCommandIdentity } from "./knowledge-session-identity.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** A Git hook's or the claim command's reason fits a terminal, as a provider hook's does. */
const REASON_CHARACTERS = 9000;

export interface KnowledgeGateCheck {
  /**
   * `allowed` or `held`; `failed_open` when the launch records that name the session's agent did
   * not read, so the action runs unchecked; `inactive` when the store does not take schema 20
   * events yet, so no session could acknowledge and nothing is held or recorded; `late` when the
   * hook stopped waiting before the check decided, so the action already ran and the check is
   * recorded with its late outcome, and the session is not marked told (ADR-0855).
   */
  outcome: "allowed" | "held" | "failed_open" | "inactive" | "late";
  reason: string | null;
  /** Whether `knowledge.action.checked` was written. */
  recorded: boolean;
  /**
   * Why the failed-open markers a gate left before could not be replayed, or null. The markers
   * stay for a later call, and this action is checked all the same: a replay of past actions never
   * decides the current one (pli_9d2785db).
   */
  replayFailure: { error: unknown } | null;
}

export async function checkKnowledgeAction(input: {
  workingDirectory: string;
  action: KnowledgeGateAction;
  enforcementPoint: Exclude<KnowledgeActionCheck["enforcementPoint"], "provider_hook">;
  environment: NodeJS.ProcessEnv;
  now: Date;
  versionVerification?: KnowledgeVersionVerification;
  /** The Git hook's claim on this check's result; a check without one always owns it. */
  claim?: CheckClaim;
}): Promise<KnowledgeGateCheck> {
  // Settled once, just before the check records or writes, so a check never records twice.
  const lateCheck = async (claim = input.claim) =>
    claim !== undefined && (await claim.settle()) === "hook" ? { checkId: claim.id } : null;
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(input.workingDirectory);
  const storage = await openKnowledgeStoreStorage(evidenceRoot);
  try {
    const replayFailure = await replayFailedOpenMarker(
      storage,
      executionRoot,
      knowledgeCheckoutDigest(executionRoot),
    ).then(
      () => null,
      (error: unknown) => ({ error }),
    );
    if (!knowledgeStoreWritable(storage))
      return { outcome: "inactive", reason: null, recorded: false, replayFailure };
    const found = await knowledgeCommandIdentity(input.environment);
    if (found.status === "unreadable") {
      // A late check learned nothing the hook's own deadline record does not say.
      if ((await lateCheck()) !== null)
        return { outcome: "late", reason: null, recorded: false, replayFailure };
      const recorded = recordUnidentifiedCheck(
        storage,
        {
          executionRoot,
          action: input.action,
          enforcementPoint: input.enforcementPoint,
          checkId: input.claim?.id ?? null,
        },
        input.now,
      );
      return { outcome: "failed_open", reason: null, recorded, replayFailure };
    }
    const identity = found.status === "agent" ? found : null;
    const rules = await readDeliverableKnowledgeRules(
      storage,
      executionRoot,
      identity === null ? undefined : sha256(identity.providerSessionId),
    );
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
    const late = await lateCheck();
    if (identity !== null && late === null && gated.session !== stored)
      await writeTerminalKnowledgeSession(
        evidenceRoot,
        identity.provider,
        identity.providerSessionId,
        gated.session,
      );
    const recorded = recordKnowledgeGateCheck(
      storage,
      {
        decision: gated.decision,
        actor: identity === null ? "unmanaged" : "agent",
        providerSessionId: identity?.providerSessionId ?? null,
        executionRoot,
        action: input.action,
        enforcementPoint: input.enforcementPoint,
        versionVerification: input.versionVerification ?? LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
        late,
      },
      input.now,
    );
    return late === null
      ? { outcome: gated.decision.outcome, reason: gated.reason, recorded, replayFailure }
      : { outcome: "late", reason: null, recorded, replayFailure };
  } finally {
    await storage.close();
  }
}

/**
 * Records that a check could not finish and the action ran (`failed_open`), with why, or, when
 * even that cannot be written, leaves the checkout's marker for the next Lervo call. Never throws:
 * the action it reports has already been let run.
 */
export async function recordFailedOpenCheck(
  workingDirectory: string,
  action: KnowledgeGateAction,
  enforcementPoint: KnowledgeActionCheck["enforcementPoint"],
  now: Date,
  failure: KnowledgeActionCheckFailure,
): Promise<void> {
  let executionRoot = workingDirectory;
  try {
    const roots = await resolveTerminalRoots(workingDirectory);
    executionRoot = roots.executionRoot;
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
    try {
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
        return;
      }
    } finally {
      await storage.close();
    }
  } catch {
    // The marker below keeps the gap.
  }
  await leaveFailedOpenMarker(executionRoot, action, enforcementPoint, now, failure).catch(
    () => undefined,
  );
}
