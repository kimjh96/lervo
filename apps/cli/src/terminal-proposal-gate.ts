// Where the proposal gate runs in the terminal hooks (ADR-0687, delivery.md "Proposals for
// repository documents"), in a fixed order beside what else answers there:
//   1. Before a commit, `PreToolUse` runs knowledge delivery first, with its acknowledgement gate.
//      Only a commit that gate lets run is offered proposals, in the same answer's context.
//   2. At a prompt, the turn's context is made first. The proposals no commit was offered follow it,
//      in the time that is left, with those pending 7 days or more whatever the change touches. A turn's end offers none and is never refused for one (ADR-0700).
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

/** What a hook adds for proposals, and what to call once it was really shown. */
export interface ProposalContext {
  readonly text: string | null;
  shown(): Promise<void>;
}

const nothing = async (): Promise<void> => undefined;
const contextOf = (answer: ProposalOfferAnswer): ProposalContext => ({
  text: answer.status === "none" ? null : answer.text,
  shown: answer.status === "offered" ? () => answer.shown() : nothing,
});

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
    return await withinTerminalDeadline(deadline, "proposal_check", () =>
      offerDocumentProposals(input),
    );
  } catch {
    const reason = "knowledge_proposal_check_timed_out";
    await updateProposalGateState(input.evidenceRoot, (state) =>
      withUncheckedGate(state, reason, input.now),
    ).catch(() => undefined);
    return { status: "unchecked", text: uncheckedProposalText(reason), reason };
  }
}

/**
 * The `PreToolUse` context the gate adds before a tool call: a commit
 * is checked within the gate's own time. A call the reading could not classify may have been a
 * commit, so it is unchecked and kept as Lervo debt, never passed.
 */
export async function proposalContextBeforeTool(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[] | "unclassified";
  now: Date;
}): Promise<ProposalContext> {
  const unclassified = input.calls === "unclassified";
  const commit =
    !unclassified &&
    (input.calls as readonly TerminalKnowledgeCall[]).some(
      (call) => call.kind === "action" && call.action === "commit",
    );
  if (!unclassified && !commit) return { text: null, shown: nothing };
  const roots = await resolveTerminalRoots(input.workingDirectory).catch(() => null);
  if (roots === null)
    return { text: uncheckedProposalText("checkout_roots_unresolved"), shown: nothing };
  if (unclassified) {
    const reason = "tool_call_unclassified";
    await updateProposalGateState(roots.evidenceRoot, (state) =>
      withUncheckedGate(state, reason, input.now),
    ).catch(() => undefined);
    return { text: uncheckedProposalText(reason), shown: nothing };
  }
  const answer = await proposalGateWithin(performance.now() + PROPOSAL_GATE_MS, {
    ...roots,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now: input.now,
  });
  return contextOf(answer);
}

/**
 * The context a prompt adds: what a commit that staged and committed in
 * one command was not offered. A turn's end is never refused for a proposal (ADR-0700).
 */
export async function proposalContextAtPrompt(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  now: Date;
  /** The prompt's own deadline; the gate takes at most its own time before it. */
  deadline: number;
}): Promise<ProposalContext> {
  const { deadline, ...checked } = input;
  const answer = await proposalGateWithin(
    Math.min(deadline, performance.now() + PROPOSAL_GATE_MS),
    checked,
  );
  return contextOf(answer);
}
