// The checks the resident runs for a session this host launched, without a `Stop` (Lervo ADE
// coordination, "Reconciliation"): at the lead session's exit, which no `Stop` may have followed,
// and again after a turn that ended unchecked (ADR-0981).
import { isTerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  defaultClaimingConversationPorts,
  type ClaimingConversationPorts,
} from "./claim-conversation.js";
import { deferralCause } from "./claim-deferral.js";
import {
  NOTHING_TO_RECONCILE,
  reconcileConversationTurn,
  recordUncheckedTurn,
  type TurnReconciliation,
  type TurnReconciliationInput,
} from "./conversation-turn-reconciliation.js";
import { hostedLaunchRecordsPath, readLaunchOfSession } from "./hosted-launch-records.js";
import { PROVIDER_NOT_CHECKED, unverifiedReconciliationMessage } from "./reconciliation-message.js";
import { reconciliationSteps } from "./reconciliation-steps.js";
import { turnCheckWaitsPath } from "./turn-check-waits.js";

/** How long the reconciliation at a session's exit may spend before it takes no lock. */
const EXIT_RECONCILIATION_MS = 10_000;
/** How long the resident's check of a turn that ended unchecked may spend. */
const WAITING_RECONCILIATION_MS = 15_000;

/** A writing session of a provider Lervo has no check for. No wait is kept: no later check differs. */
const UNCHECKED_PROVIDER: TurnReconciliation = {
  blockReason: null,
  reconciliation: { status: "deferred", code: PROVIDER_NOT_CHECKED },
  unverified: PROVIDER_NOT_CHECKED,
};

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
    if (launch === null) return NOTHING_TO_RECONCILE;
    if (!isTerminalIntegrationProvider(launch.provider))
      return launch.access === "read" || launch.agentId === undefined
        ? NOTHING_TO_RECONCILE
        : UNCHECKED_PROVIDER;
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
