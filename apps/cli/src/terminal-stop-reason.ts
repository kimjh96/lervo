// What makes a `Stop` block once: a conversation's reconciliation conflicts (Lervo ADE
// coordination, "Reconciliation"), and the stored document proposals for the documents the
// session's change touches (ADR-0687, delivery.md "Proposals for repository documents"). The
// second `Stop` of a turn only reconciles and lets the turn end.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { reconcileAtStop } from "./conversation-turn-reconciliation.js";
import { stopReasonWithProposalOffer } from "./terminal-proposal-offer.js";

/** The `Stop`'s block reason, or null to let the turn end. */
export async function reconcileStop(
  input: { readonly providerSessionId: string },
  provider: TerminalIntegrationProvider,
  workingDirectory: string,
  startedAt: number,
  stopHookActive: boolean,
  now: Date = new Date(),
): Promise<string | null> {
  const reason = await reconcileAtStop({
    providerSessionId: input.providerSessionId,
    provider,
    workingDirectory,
    stopHookActive,
    startedAt,
  });
  if (stopHookActive) return reason;
  return stopReasonWithProposalOffer(reason, {
    workingDirectory,
    providerSessionId: input.providerSessionId,
    now,
  });
}
