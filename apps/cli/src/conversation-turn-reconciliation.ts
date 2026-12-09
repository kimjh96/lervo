// When a conversation reconciles (Lervo ADE coordination, "Reconciliation"): at the turn's `Stop`,
// whose first run blocks once on a conflict and whose second run lets the turn end, and when the
// resident observes the lead session's exit, which no `Stop` may have followed.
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
import {
  RECONCILIATION_DEADLINE_EXCEEDED,
  reconciliationSteps,
  untimedReconciliation,
  type ReconciliationStageTimer,
  type ReconciliationSteps,
} from "./reconciliation-steps.js";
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
  /** Times each operation as its stage under `stop_reconciliation` (catalog 4); a `Stop` passes it. */
  readonly stages?: ReconciliationStageTimer;
}

export interface TurnReconciliation {
  /** The `Stop` block's reason, or null when the turn may end. */
  readonly blockReason: string | null;
  /** Null when the session writes for no conversation whose coordination is active. */
  readonly reconciliation: ConversationReconciliation | null;
}

const NOTHING: TurnReconciliation = { blockReason: null, reconciliation: null };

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
  const steps = reconciliationSteps(input.deadline, input.stages);
  let conversationFound = false;
  let workspaceId = "";
  const unverified = async (
    code: string,
    reconciliation: ConversationReconciliation | null,
  ): Promise<TurnReconciliation> => {
    // A turn that ends unchecked waits on Lervo, which the resident takes up after it (#819).
    const waitsPath = input.waitsPath;
    if (input.final && waitsPath !== undefined)
      await steps
        .record("reconciliation_settlement", () =>
          recordTurnCheckWait(waitsPath, {
            sessionId: input.providerSessionId,
            workspaceId,
            code,
            uncommittedPaths:
              reconciliation?.status === "deferred"
                ? (reconciliation.uncommittedPaths ?? null)
                : null,
          }),
        )
        .catch(() => undefined);
    return {
      blockReason: input.final ? null : unverifiedReconciliationMessage(code),
      reconciliation,
    };
  };
  try {
    const conversation = await steps.read("reconciliation_lookup", () =>
      findClaimingConversation(
        {
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          workingDirectory: input.workingDirectory,
        },
        input.ports ?? defaultClaimingConversationPorts,
      ),
    );
    if (conversation === null) return NOTHING;
    conversationFound = true;
    workspaceId = conversation.workspaceId;
    const now = input.now ?? new Date();
    // An earlier `Stop`'s conflicts already recorded their events, as this turn's refusals did.
    const recordedRefusals = await steps.read("reconciliation_refusals", async () => [
      ...(await turnRefusals(conversation.repositoryRoot, input.provider, input.providerSessionId)),
      ...recordedRefusalsOf(
        readPendingClaims(input.providerSessionId, conversation.workspaceId).filter(
          (entry) => entry.decision === "deny",
        ),
      ),
    ]);
    const reconciliation = await reconcileConversationCheckout({
      conversation,
      recordedRefusals,
      deadline: input.deadline,
      now,
      steps,
      ...(input.reconciliationPorts === undefined ? {} : { ports: input.reconciliationPorts }),
    });
    if (reconciliation.status === "deferred")
      return await unverified(reconciliation.code, reconciliation);
    const waitsPath = input.waitsPath;
    if (waitsPath !== undefined)
      await steps
        .record("reconciliation_settlement", () =>
          clearTurnCheckWait(waitsPath, input.providerSessionId),
        )
        .catch(() => undefined);
    // An overflowing reconciliation judged no path, so nothing pending settles against it.
    if (reconciliation.status !== "reconciled" || reconciliation.overflow)
      return { blockReason: null, reconciliation };
    return await settle(input, steps, conversation.workspaceId, reconciliation, now, unverified);
  } catch (error) {
    // Only a conversation's turn has changes to check; elsewhere a failure blocks nothing. A lookup
    // that ran out of time did not finish, so the turn is unchecked, not outside a conversation.
    const code = deferralCode(error);
    return conversationFound || code === RECONCILIATION_DEADLINE_EXCEEDED
      ? unverified(code, null)
      : NOTHING;
  }
}

/**
 * Settles the session's pending claims against the reconciled conflicts. Only a conflict the claim
 * log did not hold yet blocks, so one that persists blocks once. When the log could not settle,
 * which conflicts are new is unknown: the first `Stop` names every conflict, and a final run
 * records the turn as unchecked for the resident, never as settled.
 */
async function settle(
  input: TurnReconciliationInput,
  steps: ReconciliationSteps,
  workspaceId: string,
  reconciliation: Extract<ConversationReconciliation, { status: "reconciled" }>,
  now: Date,
  unverified: (
    code: string,
    reconciliation: ConversationReconciliation | null,
  ) => Promise<TurnReconciliation>,
): Promise<TurnReconciliation> {
  const { settled, failure } = await steps
    .write("reconciliation_settlement", () =>
      settleReconciledClaims({
        providerSessionId: input.providerSessionId,
        workspaceId,
        conflicts: reconciliation.conflicts,
        final: input.final,
        ...(input.resident === true ? { recordNew: false } : {}),
        now,
      }),
    )
    .then(
      (result) => ({ settled: result, failure: null }),
      (error: unknown) => ({ settled: null, failure: deferralCode(error) }),
    );
  if (failure !== null && input.final && reconciliation.conflicts.length > 0)
    return unverified(failure, reconciliation);
  // The resident's word names every conflict, since its agent may not have seen the earlier ones.
  const blocking =
    input.resident === true || settled === null ? reconciliation.conflicts : settled.newConflicts;
  return {
    blockReason: input.final || blocking.length === 0 ? null : reconciliationMessage(blocking),
    reconciliation,
  };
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
  /** Times each operation as its stage under `stop_reconciliation` (catalog 4). */
  readonly stages?: ReconciliationStageTimer;
}): Promise<string | null> {
  const deadline = input.startedAt + STOP_RECONCILIATION_MS;
  const stages = input.stages ?? untimedReconciliation;
  // The first run also checks the branch commands that went ahead unchecked, and blocks once on
  // what it finds; the second run lets the turn end. Their entries stay unchecked until a check
  // finishes, so the branch check keeps its own deadline.
  const [{ blockReason }, branchFindings] = await Promise.all([
    reconcileConversationTurn({
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      workingDirectory: input.workingDirectory,
      final: input.stopHookActive,
      deadline,
      waitsPath: turnCheckWaitsPath(),
      stages,
    }),
    input.stopHookActive
      ? Promise.resolve(null)
      : stages("reconciliation_branch_findings", () =>
          branchFindingsAtStop({
            provider: input.provider,
            providerSessionId: input.providerSessionId,
            workingDirectory: input.workingDirectory,
            deadline,
          }),
        ),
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
