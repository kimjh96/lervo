// Where the proposal gate runs in the terminal hooks (ADR-0687, delivery.md "Proposals for
// repository documents"). Its order beside the other gates is fixed, as the acknowledgement and
// commitment gates fix theirs:
//   1. Before a commit, `PreToolUse` runs knowledge delivery first, with its acknowledgement gate.
//      Only a commit that gate lets run is offered proposals, in the same answer's context.
//   2. At `Stop`, conversation reconciliation and the commitment gate answer first. Only a turn
//      they let end is offered proposals, by refusing that `Stop` once per proposal and session.
// The gate has its own time, apart from delivery's: delivery's 3 s and the gate's 3 s both fit the
// knowledge hook's 10 s provider timeout. A gate that runs past it is unchecked: it says so and is
// kept as Lervo debt, and so is a tool call the provider reading could not classify.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  offerDocumentProposals,
  uncheckedProposalText,
  type ProposalOfferAnswer,
  type ProposalOfferPorts,
} from "./knowledge-proposal-offer.js";
import { updateProposalGateState, withUncheckedGate } from "./knowledge-proposal-state.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-delivery.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** How long the gate may take, at a commit's `PreToolUse` and at `Stop` alike. */
export const PROPOSAL_GATE_MS = 3000;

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

/**
 * The `PreToolUse` context the gate adds before a tool call, or null when it adds none: a commit
 * is checked within the gate's own time. A call the reading could not classify may have been a
 * commit, so it is unchecked and kept as Lervo debt, never passed.
 */
export async function proposalContextBeforeTool(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[] | "unclassified";
  now: Date;
}): Promise<string | null> {
  const unclassified = input.calls === "unclassified";
  const commit =
    !unclassified &&
    (input.calls as readonly TerminalKnowledgeCall[]).some(
      (call) => call.kind === "action" && call.action === "commit",
    );
  if (!unclassified && !commit) return null;
  const roots = await resolveTerminalRoots(input.workingDirectory).catch(() => null);
  if (roots === null) return uncheckedProposalText("checkout_roots_unresolved");
  if (unclassified) {
    const reason = "tool_call_unclassified";
    await updateProposalGateState(roots.evidenceRoot, (state) =>
      withUncheckedGate(state, reason, input.now),
    ).catch(() => undefined);
    return uncheckedProposalText(reason);
  }
  const answer = await proposalGateWithin(performance.now() + PROPOSAL_GATE_MS, {
    ...roots,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now: input.now,
  });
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
