// When a conversation reconciles (Lervo ADE coordination, "Reconciliation"): at the turn's `Stop`,
// whose first run blocks once on a conflict and whose second run lets the turn end, and when the
// resident observes the lead session's exit, which no `Stop` may have followed.
import type { AgentWorkforceError } from "@lervo/agent-workforce";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { branchFindingsAtStop } from "./branch-claim-recheck.js";
import {
  defaultClaimingConversationPorts,
  findClaimingConversation,
  type ClaimingConversationPorts,
} from "./claim-conversation.js";
import { deferralCode } from "./claim-deferral.js";
import { recordedRefusalsOf, turnRefusals } from "./claim-turn-refusals.js";
import { readPendingClaims, settleReconciledClaims } from "./conversation-claim-settlement.js";
import {
  reconcileConversationCheckout,
  type ConversationReconciliation,
  type ReconciliationPorts,
} from "./conversation-reconciliation.js";
import {
  reconciliationMessage,
  unverifiedReconciliationMessage,
} from "./reconciliation-message.js";
import { clearTurnCheckWait, recordTurnCheckWait, turnCheckWaitsPath } from "./turn-check-waits.js";

/**
 * How long after the `Stop` began its reconciliation may still list changes or take the scheduler
 * lock. Git calls are bounded by the time left, and the turn's repository capture runs after, on
 * its own deadline. It stays below half the hook budget, past which a context server exits.
 */
export const STOP_RECONCILIATION_MS = 6_000;
/** How long the reconciliation at a session's exit may spend before it takes no lock. */
const EXIT_RECONCILIATION_MS = 10_000;

export interface TurnReconciliationInput {
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  readonly workingDirectory: string;
  /**
   * `Stop`'s second run, with `stop_hook_active`, or the session's exit: what still conflicts
   * becomes `unresolved`, and nothing blocks. Otherwise a conflict blocks the `Stop` once.
   */
  readonly final: boolean;
  /** On the `performance.now()` clock. */
  readonly deadline: number;
  readonly now?: Date;
  readonly ports?: ClaimingConversationPorts;
  readonly reconciliationPorts?: ReconciliationPorts;
  /**
   * The waits file of turns that end unchecked: a `Stop` passes it, so a final run that could not
   * check records the turn for the resident, and a run that checked drops the session's wait.
   */
  readonly waitsPath?: string;
  /**
   * The resident's check after an unchecked turn (#819): the block reason names every conflict,
   * known or new, and the claim log records no new entry, so the agent's next `Stop` still blocks
   * on a conflict this check found if Lervo's turn never reached the agent.
   */
  readonly resident?: boolean;
}

export interface TurnReconciliation {
  /** The `Stop` block's reason, or null when the turn may end. */
  readonly blockReason: string | null;
  /** Null when the session writes for no conversation whose coordination is active. */
  readonly reconciliation: ConversationReconciliation | null;
}

const NOTHING: TurnReconciliation = { blockReason: null, reconciliation: null };

/**
 * Whether a reconciliation left the turn's changes unchecked: it could not finish, and no listing
 * that finished first showed that nothing is uncommitted. Only uncommitted paths are judged
 * (ADR-0679), so a clean worktree has nothing left to check even when the claim after its listing
 * failed. The lease was not narrowed, though, so the turn still waits for the resident's check that
 * narrows it (Bora, #1844).
 */
export function leftTurnUnchecked(reconciliation: ConversationReconciliation | null): boolean {
  if (reconciliation === null) return true;
  if (reconciliation.status !== "deferred") return false;
  return reconciliation.uncommittedPaths?.length !== 0;
}

/** The claim's refusal of an agent that is not active, such as a suspended one. */
const AGENT_INACTIVE: AgentWorkforceError["code"] = "agent_inactive";

/**
 * Whether a reconciliation was deferred because its agent is not active. No retry lifts that: the
 * claim refuses until the agent is resumed, so neither the agent nor the resident can check the
 * turn sooner, and a turn given to the agent only ends deferred again (pli_d1aae995).
 */
export function deferredUntilResumed(reconciliation: ConversationReconciliation | null): boolean {
  return reconciliation?.status === "deferred" && reconciliation.code === AGENT_INACTIVE;
}

/**
 * Reconciles the conversation the session writes for, settles the session's pending claims in the
 * claim log, and answers whether the `Stop` blocks. A session that writes for no conversation, or
 * a closed coordination gate, reconciles nothing. It never throws. A reconciliation that could
 * not finish blocks the first `Stop` as unverified, never as if the turn had been checked; the
 * second `Stop` checks again and lets the turn end.
 */
export async function reconcileConversationTurn(
  input: TurnReconciliationInput,
): Promise<TurnReconciliation> {
  let conversationFound = false;
  let workspaceId = "";
  // A turn that ends with its reconciliation unfinished waits on Lervo, which the resident takes up
  // after it (#819).
  const waitOnLervo = async (
    code: string,
    reconciliation: ConversationReconciliation | null,
  ): Promise<void> => {
    if (input.waitsPath === undefined) return;
    await recordTurnCheckWait(input.waitsPath, {
      sessionId: input.providerSessionId,
      workspaceId,
      code,
      uncommittedPaths:
        reconciliation?.status === "deferred" ? (reconciliation.uncommittedPaths ?? null) : null,
    }).catch(() => undefined);
  };
  const unverified = async (
    code: string,
    reconciliation: ConversationReconciliation | null,
  ): Promise<TurnReconciliation> => {
    if (input.final) await waitOnLervo(code, reconciliation);
    return {
      blockReason: input.final ? null : unverifiedReconciliationMessage(code),
      reconciliation,
    };
  };
  try {
    const conversation = await findClaimingConversation(
      {
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        workingDirectory: input.workingDirectory,
      },
      input.ports ?? defaultClaimingConversationPorts,
    );
    if (conversation === null) return NOTHING;
    conversationFound = true;
    workspaceId = conversation.workspaceId;
    const now = input.now ?? new Date();
    const pending = readPendingClaims(input.providerSessionId, conversation.workspaceId);
    // An earlier `Stop`'s conflicts already recorded their events, as this turn's refusals did.
    const recordedRefusals = [
      ...(await turnRefusals(conversation.repositoryRoot, input.provider, input.providerSessionId)),
      ...recordedRefusalsOf(pending.filter((entry) => entry.decision === "deny")),
    ];
    const reconciliation = await reconcileConversationCheckout({
      conversation,
      recordedRefusals,
      deadline: input.deadline,
      now,
      ...(input.reconciliationPorts === undefined ? {} : { ports: input.reconciliationPorts }),
    });
    if (reconciliation.status === "deferred") {
      if (leftTurnUnchecked(reconciliation) && !deferredUntilResumed(reconciliation))
        return await unverified(reconciliation.code, reconciliation);
      // Nothing is unchecked, or only resuming the agent lets the check run, so blocking asks the
      // agent for nothing it can do and no second `Stop` follows. The lease was not narrowed, and
      // the changes may be unchecked, so this `Stop` leaves the wait with its code and paths.
      await waitOnLervo(reconciliation.code, reconciliation);
      return { blockReason: null, reconciliation };
    }
    if (input.waitsPath !== undefined)
      await clearTurnCheckWait(input.waitsPath, input.providerSessionId).catch(() => undefined);
    // An overflowing reconciliation judged no path, so nothing pending settles against it.
    if (reconciliation.status !== "reconciled" || reconciliation.overflow)
      return { blockReason: null, reconciliation };
    const settled = await settleReconciledClaims({
      providerSessionId: input.providerSessionId,
      workspaceId: conversation.workspaceId,
      conflicts: reconciliation.conflicts,
      final: input.final,
      ...(input.resident === true ? { recordNew: false } : {}),
      now,
    }).catch(() => null);
    // Only a conflict the claim log did not hold yet blocks, so one that persists blocks once. The
    // resident's word names every conflict, since its agent may not have seen the earlier ones.
    const blocking =
      input.resident === true ? reconciliation.conflicts : (settled?.newConflicts ?? []);
    return {
      blockReason: input.final || blocking.length === 0 ? null : reconciliationMessage(blocking),
      reconciliation,
    };
  } catch (error) {
    // Only a conversation's turn has changes to check; elsewhere a failure blocks nothing.
    return conversationFound ? unverified(deferralCode(error), null) : NOTHING;
  }
}

/**
 * Reconciles the conversation of a hosted session that exited (`session.exited`), since a crash
 * or a killed process runs no `Stop`. Only a lead's session reconciles; what still conflicts then
 * becomes `unresolved`. It never throws.
 */
export async function reconcileExitedSession(
  providerSessionId: string,
  ports: ClaimingConversationPorts = defaultClaimingConversationPorts,
): Promise<TurnReconciliation> {
  const launch = await ports.launchOfSession(providerSessionId).catch(() => null);
  if (launch === null || (launch.provider !== "claude" && launch.provider !== "codex"))
    return NOTHING;
  return reconcileConversationTurn({
    provider: launch.provider,
    providerSessionId,
    workingDirectory: process.cwd(),
    final: true,
    deadline: performance.now() + EXIT_RECONCILIATION_MS,
    // The launch is known, so finding the conversation reads no other session's launch.
    ports: { ...ports, launchOfSession: () => Promise.resolve(launch) },
  });
}

/**
 * The `Stop` answer's block reason for the session's conversation, or null. Its first run blocks
 * once on a conflict; its second run, with `stop_hook_active`, lets the turn end.
 */
export async function reconcileAtStop(input: {
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  readonly workingDirectory: string;
  readonly stopHookActive: boolean;
  /** When the `Stop` hook started, on the `performance.now()` clock. */
  readonly startedAt: number;
}): Promise<string | null> {
  const deadline = input.startedAt + STOP_RECONCILIATION_MS;
  // The first run also checks the branch commands that went ahead unchecked, and blocks once on
  // what it finds; the second run lets the turn end.
  const [{ blockReason }, branchFindings] = await Promise.all([
    reconcileConversationTurn({
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      workingDirectory: input.workingDirectory,
      final: input.stopHookActive,
      deadline,
      waitsPath: turnCheckWaitsPath(),
    }),
    input.stopHookActive
      ? Promise.resolve(null)
      : branchFindingsAtStop({
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          workingDirectory: input.workingDirectory,
          deadline,
        }),
  ]);
  const reasons = [blockReason, branchFindings].filter((reason) => reason !== null);
  return reasons.length === 0 ? null : reasons.join("\n\n");
}

/** How long the resident's check of a turn that ended unchecked may spend. */
const WAITING_RECONCILIATION_MS = 15_000;

/**
 * The resident's check of a hosted session whose last turn ended unchecked (#819). It is not
 * final: a conflict comes back as the block reason for the agent to handle when it resumes, and
 * nothing becomes `unresolved` without the agent having seen it. It never throws.
 */
export async function reconcileWaitingSession(
  providerSessionId: string,
  ports: ClaimingConversationPorts = defaultClaimingConversationPorts,
): Promise<TurnReconciliation> {
  const launch = await ports.launchOfSession(providerSessionId).catch(() => null);
  if (launch === null || (launch.provider !== "claude" && launch.provider !== "codex"))
    return NOTHING;
  return reconcileConversationTurn({
    provider: launch.provider,
    providerSessionId,
    workingDirectory: process.cwd(),
    final: false,
    resident: true,
    deadline: performance.now() + WAITING_RECONCILIATION_MS,
    ports: { ...ports, launchOfSession: () => Promise.resolve(launch) },
  });
}
