// Offering stored document proposals from terminal hooks (ADR-0687, delivery.md "Proposals for
// repository documents"). A commit's pre-tool hook adds the offer to the context it returns, and
// the first Stop of a turn blocks once with it, so the agent reads each pending proposal for the
// documents its change touches before the turn ends. Both fail open: an offer that cannot be read
// in time is left for the next commit or Stop, and never holds the action.
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { offerKnowledgeProposals } from "@lervo/repository-knowledge-runtime";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** How long a Stop waits for its offer before it answers without one. */
export const STOP_PROPOSAL_OFFER_BUDGET_MS = 1500;

export interface TerminalProposalOffer {
  text: string;
  /**
   * Records `offered`. The hook calls it only once it holds the text and outside its deadline, so
   * an offer the deadline cut short is never recorded, and a recorded one is always given. A
   * record that fails leaves the offer unrecorded, never the answer without it.
   */
  record: () => Promise<void>;
}

/** The offer for the session's change in the checkout at `executionRoot`, or `null`. */
export async function prepareTerminalProposalOffer(input: {
  evidenceRoot: string;
  executionRoot: string;
  providerSessionId: string;
  now: Date;
}): Promise<TerminalProposalOffer | null> {
  let storage;
  try {
    storage = await openKnowledgeStoreStorage(input.evidenceRoot);
  } catch {
    return null;
  }
  try {
    const offered = await offerKnowledgeProposals({
      storage,
      root: input.executionRoot,
      sessionDigest: sha256(input.providerSessionId),
      now: input.now,
    });
    if (offered.text === null) return null;
    return {
      text: offered.text,
      record: async () => {
        const target = await openKnowledgeStoreStorage(input.evidenceRoot).catch(() => null);
        if (target === null) return;
        try {
          await offered.record(target);
        } catch {
          // Unrecorded: the offer was still given.
        } finally {
          await target.close();
        }
      },
    };
  } catch {
    return null;
  } finally {
    await storage.close();
  }
}

/** Joins an answer's text with an offer; the offer alone is context. */
export function withProposalOffer<
  T extends { decision: "context" | "deny" | "none"; text: string },
>(answer: T, offer: string | null): T {
  if (offer === null) return answer;
  return answer.decision === "none"
    ? { ...answer, decision: "context", text: offer }
    : { ...answer, text: `${answer.text}\n\n${offer}` };
}

/**
 * A Stop's block reason with the offer for the session's change: a conversation's own reason
 * comes first. `null` lets the turn end.
 */
export async function stopReasonWithProposalOffer(
  reason: string | null,
  input: { workingDirectory: string; providerSessionId: string; now: Date },
): Promise<string | null> {
  const offer = await withinTerminalDeadline(
    performance.now() + STOP_PROPOSAL_OFFER_BUDGET_MS,
    async () => {
      const roots = await resolveTerminalRoots(input.workingDirectory);
      return prepareTerminalProposalOffer({
        evidenceRoot: roots.evidenceRoot,
        executionRoot: roots.executionRoot,
        providerSessionId: input.providerSessionId,
        now: input.now,
      });
    },
  ).catch(() => null);
  if (offer === null) return reason;
  await offer.record();
  return reason === null ? offer.text : `${reason}\n\n${offer.text}`;
}
