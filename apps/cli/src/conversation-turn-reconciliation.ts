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
import { deferralCause, deferralCode, type DeferralCause } from "./claim-deferral.js";
import { recordedRefusalsOf, turnRefusals } from "./claim-turn-refusals.js";
import { readPendingClaims, settleReconciledClaims } from "./conversation-claim-settlement.js";
import {
  reconcileConversationCheckout,
  type ConversationReconciliation,
  type ReconciliationConflict,
  type ReconciliationPorts,
} from "./conversation-reconciliation.js";
import { hostedLaunchRecordsPath, readLaunchOfSession } from "./hosted-launch-records.js";
import {
  reconciliationMessage,
  unverifiedReconciliationMessage,
} from "./reconciliation-message.js";
import { reconciliationSteps, type ReconciliationSteps } from "./reconciliation-steps.js";
import {
  clearTurnCheckWait,
  recordTurnCheckWait,
  TURN_CHECK_WAIT_UNRECORDED,
  turnCheckWaitsPath,
  UNTIL_RESUMED,
} from "./turn-check-waits.js";
import { noteUncheckedTurn } from "./unchecked-turn-stop.js";

/**
 * How long after the `Stop` began its reconciliation may still start a step (ADR-0981). Git calls
 * are bounded by the time left, and the turn's repository capture runs after, on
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
   * The session exited. Its check only records a wait, which then stays until the session's next
   * check, and drops none: an earlier turn's wait still has its agent to tell.
   */
  readonly exited?: true;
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
  /** Why the turn ends unchecked, such as `workforce_busy`; absent when its check finished. */
  readonly unverified?: string;
  /**
   * Why an unchecked turn left no wait, such as a waits file that could not be written: Lervo checks
   * it again only when the session itself ends a turn. Absent when the wait was recorded or none was
   * due.
   */
  readonly unrecorded?: string;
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

/**
 * Whether a reconciliation was deferred because its agent is not active. No retry lifts that: the
 * claim refuses until the agent is resumed, so neither the agent nor the resident can check the
 * turn sooner, and a turn given to the agent only ends deferred again (pli_d1aae995).
 */
export function deferredUntilResumed(reconciliation: ConversationReconciliation | null): boolean {
  return reconciliation?.status === "deferred" && reconciliation.code === UNTIL_RESUMED;
}

/**
 * Records the unchecked turn for the resident, when the run records waits, and answers what the
 * result says about it: nothing, or why the wait could not be recorded.
 */
async function recordUncheckedTurn(
  run: Pick<TurnReconciliationInput, "waitsPath" | "exited">,
  turn: Omit<Parameters<typeof recordTurnCheckWait>[1], "exited">,
): Promise<Pick<TurnReconciliation, "unrecorded">> {
  if (run.waitsPath === undefined) return {};
  try {
    await recordTurnCheckWait(run.waitsPath, {
      ...turn,
      ...(run.exited === undefined ? {} : { exited: run.exited }),
    });
    return {};
  } catch (error) {
    return { unrecorded: deferralCode(error, TURN_CHECK_WAIT_UNRECORDED) };
  }
}

/**
 * Reconciles the conversation the session writes for, settles the session's pending claims in the
 * claim log, and answers whether the `Stop` blocks. A session that writes for no conversation, or
 * a closed coordination gate, reconciles nothing. It never throws. A reconciliation that could
 * not finish blocks the first `Stop` as unverified, never as if the turn had been checked; the
 * second `Stop` checks again and lets the turn end. Finding the conversation is part of the check:
 * when it failed or ran late, Lervo does not know that there is nothing to check (ADR-0981).
 */
export async function reconcileConversationTurn(
  input: TurnReconciliationInput,
): Promise<TurnReconciliation> {
  const steps = reconciliationSteps(input.deadline);
  // Empty in the wait of a turn whose conversation Lervo could not find.
  let workspaceId = "";
  // A turn that ends with its reconciliation unfinished waits on Lervo, which the resident takes up
  // after it (#819).
  const waitOnLervo = (code: string, reconciliation: ConversationReconciliation) =>
    recordUncheckedTurn(input, {
      sessionId: input.providerSessionId,
      workspaceId,
      code,
      uncommittedPaths:
        reconciliation.status === "skipped" ? null : (reconciliation.uncommittedPaths ?? null),
    });
  const unverified = async (
    cause: DeferralCause,
    reconciliation: ConversationReconciliation,
  ): Promise<TurnReconciliation> => {
    const recorded = input.final ? await waitOnLervo(cause.code, reconciliation) : {};
    return {
      blockReason: input.final ? null : unverifiedReconciliationMessage(cause),
      reconciliation,
      unverified: cause.code,
      ...recorded,
    };
  };
  try {
    const conversation = await steps.read(() =>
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
    workspaceId = conversation.workspaceId;
    const now = input.now ?? new Date();
    const pending = readPendingClaims(input.providerSessionId, conversation.workspaceId);
    // An earlier `Stop`'s conflicts already recorded their events, as this turn's refusals did.
    const recordedRefusals = [
      ...(await steps.read(() =>
        turnRefusals(conversation.repositoryRoot, input.provider, input.providerSessionId),
      )),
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
        return await unverified(reconciliation, reconciliation);
      // Nothing is unchecked, or only resuming the agent lets the check run, so blocking asks the
      // agent for nothing it can do and no second `Stop` follows. The lease was not narrowed, and
      // the changes may be unchecked, so this `Stop` leaves the wait with its code and paths.
      const recorded = await waitOnLervo(reconciliation.code, reconciliation);
      return {
        blockReason: null,
        reconciliation,
        ...(leftTurnUnchecked(reconciliation) ? { unverified: reconciliation.code } : {}),
        ...recorded,
      };
    }
    // An overflowing reconciliation judged no path, so nothing pending settles against it.
    const settlement =
      reconciliation.status === "reconciled" && !reconciliation.overflow
        ? await settle(input, steps, workspaceId, reconciliation.conflicts, now)
        : { blocking: [], failure: null };
    // Nobody reads the final run's conflicts, so the resident takes up what no log entry holds.
    if (input.final && settlement.failure !== null && settlement.blocking.length > 0)
      return await unverified(settlement.failure, reconciliation);
    if (input.waitsPath !== undefined && input.exited === undefined)
      await clearTurnCheckWait(input.waitsPath, input.providerSessionId).catch(() => undefined);
    const { blocking } = settlement;
    return {
      blockReason: input.final || blocking.length === 0 ? null : reconciliationMessage(blocking),
      reconciliation,
    };
  } catch (error) {
    const cause = deferralCause(error);
    return unverified(cause, { status: "deferred", ...cause });
  }
}

/**
 * Settles the session's pending claims against the reconciled conflicts, and answers those the
 * `Stop` names. Only a conflict the claim log did not hold yet blocks, so one that persists blocks
 * once. The resident names every conflict, since its agent may not have seen the earlier ones, and
 * so does a settlement that failed, with its code: which conflicts are new is then unknown.
 */
async function settle(
  input: TurnReconciliationInput,
  steps: ReconciliationSteps,
  workspaceId: string,
  conflicts: readonly ReconciliationConflict[],
  now: Date,
): Promise<{
  readonly blocking: readonly ReconciliationConflict[];
  readonly failure: DeferralCause | null;
}> {
  try {
    const settled = await steps.write(() =>
      settleReconciledClaims({
        providerSessionId: input.providerSessionId,
        workspaceId,
        conflicts,
        final: input.final,
        ...(input.resident === true ? { recordNew: false } : {}),
        now,
      }),
    );
    return { blocking: input.resident === true ? conflicts : settled.newConflicts, failure: null };
  } catch (error) {
    return { blocking: conflicts, failure: deferralCause(error) };
  }
}

/**
 * Reconciles a session this host launched, within `allowedMs`. Finding its launch is the first
 * step: a session without one has nothing to check, and a launch that could not be read leaves the
 * turn unverified. It never throws.
 */
async function reconcileHostedSession(
  providerSessionId: string,
  ports: ClaimingConversationPorts,
  allowedMs: number,
  run: Pick<TurnReconciliationInput, "final" | "resident" | "waitsPath" | "exited">,
): Promise<TurnReconciliation> {
  const deadline = performance.now() + allowedMs;
  try {
    const launch = await reconciliationSteps(deadline).read(() =>
      ports.launchOfSession(providerSessionId),
    );
    if (launch === null || (launch.provider !== "claude" && launch.provider !== "codex"))
      return NOTHING;
    return await reconcileConversationTurn({
      provider: launch.provider,
      providerSessionId,
      workingDirectory: process.cwd(),
      ...run,
      deadline,
      // The launch is known, so finding the conversation reads no other session's launch.
      ports: { ...ports, launchOfSession: () => Promise.resolve(launch) },
    });
  } catch (error) {
    const cause = deferralCause(error);
    const recorded = await recordUncheckedTurn(run, {
      sessionId: providerSessionId,
      workspaceId: "",
      code: cause.code,
      uncommittedPaths: null,
    });
    return {
      blockReason: run.final ? null : unverifiedReconciliationMessage(cause),
      reconciliation: { status: "deferred", ...cause },
      unverified: cause.code,
      ...recorded,
    };
  }
}

/** What a check of a hosted session reads: a launch file that does not read is a failure there. */
const hostedSessionPorts: ClaimingConversationPorts = {
  ...defaultClaimingConversationPorts,
  launchOfSession: (sessionId) => readLaunchOfSession(hostedLaunchRecordsPath(), sessionId),
};

/**
 * Reconciles the conversation of a hosted session that exited (`session.exited`), since a crash
 * or a killed process runs no `Stop`. Only a lead's session reconciles; what still conflicts then
 * becomes `unresolved`. When the check could not run, the turn waits for the resident's check, which
 * runs once the session is opened again (ADR-0981). It never throws.
 */
export function reconcileExitedSession(
  providerSessionId: string,
  ports: ClaimingConversationPorts = hostedSessionPorts,
): Promise<TurnReconciliation> {
  return reconcileHostedSession(providerSessionId, ports, EXIT_RECONCILIATION_MS, {
    final: true,
    exited: true,
    waitsPath: turnCheckWaitsPath(),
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
  const [turn, branchFindings] = await Promise.all([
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
  await noteUncheckedTurn(input, turn);
  const reasons = [turn.blockReason, branchFindings].filter((reason) => reason !== null);
  return reasons.length === 0 ? null : reasons.join("\n\n");
}

/** How long the resident's check of a turn that ended unchecked may spend. */
const WAITING_RECONCILIATION_MS = 15_000;

/**
 * The resident's check of a hosted session whose last turn ended unchecked (#819). It is not
 * final: a conflict comes back as the block reason for the agent to handle when it resumes, and
 * nothing becomes `unresolved` without the agent having seen it. It never throws.
 */
export function reconcileWaitingSession(
  providerSessionId: string,
  ports: ClaimingConversationPorts = hostedSessionPorts,
): Promise<TurnReconciliation> {
  return reconcileHostedSession(providerSessionId, ports, WAITING_RECONCILIATION_MS, {
    final: false,
    resident: true,
  });
}
