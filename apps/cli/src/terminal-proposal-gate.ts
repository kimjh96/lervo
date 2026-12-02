// Where the proposal gate runs in the terminal hooks (ADR-0687, delivery.md "Proposals for
// repository documents"). Its order beside the other gates is fixed, as the acknowledgement and
// commitment gates fix theirs:
//   1. Before a commit, `PreToolUse` runs knowledge delivery first, with its acknowledgement gate.
//      Only a commit that gate lets run is offered proposals, in the same answer's context.
//   2. At `Stop`, conversation reconciliation and the commitment gate answer first. Only a turn
//      they let end is offered proposals, by refusing that `Stop` once per proposal and session.
// A gate that runs past its deadline is unchecked: it says so and is kept as Lervo debt.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  offerDocumentProposals,
  uncheckedProposalText,
  type ProposalOfferAnswer,
  type ProposalOfferPorts,
} from "./knowledge-proposal-offer.js";
import { updateProposalGateState, withUncheckedGate } from "./knowledge-proposal-state.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";

/** How long the gate may take at `Stop`, where no hook budget bounds it otherwise. */
export const PROPOSAL_GATE_STOP_MS = 3000;

/** The gate within `deadline`; one that runs past it is unchecked, never passed. */
export async function proposalGateWithin(
  deadline: number,
  input: {
    evidenceRoot: string;
    executionRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    now: Date;
    ports?: ProposalOfferPorts;
  },
): Promise<ProposalOfferAnswer> {
  try {
    return await withinTerminalDeadline(deadline, () => offerDocumentProposals(input));
  } catch {
    const reason = "knowledge_proposal_check_timed_out";
    await updateProposalGateState(input.evidenceRoot, (state) =>
      withUncheckedGate(state, reason, input.now),
    ).catch(() => undefined);
    return { status: "unchecked", text: uncheckedProposalText(reason), reason };
  }
}

/** The `PreToolUse` context the gate adds to a commit, or null when it adds none. */
export function proposalContextAtCommit(answer: ProposalOfferAnswer): string | null {
  return answer.status === "none" ? null : answer.text;
}

/**
 * The `Stop` answer once reconciliation and the commitment gate let the turn end: an offer refuses
 * this `Stop` so the agent sees it; an unchecked gate lets the turn end and says so.
 */
export function proposalStopAnswer(
  answer: ProposalOfferAnswer,
  systemMessage: string | null,
): { blockReason: string | null; systemMessage: string | null } {
  if (answer.status === "offered") return { blockReason: answer.text, systemMessage: null };
  if (answer.status === "unchecked")
    return {
      blockReason: null,
      systemMessage: [systemMessage, answer.text].filter((line) => line !== null).join("\n\n"),
    };
  return { blockReason: null, systemMessage };
}
