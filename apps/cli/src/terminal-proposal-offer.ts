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

/**
 * The offer for the session's change in the checkout at `executionRoot`, or `null`. It is
 * prepared within `deadline` and recorded as `offered` only once the hook holds its text; a
 * record that fails leaves the offer unrecorded, never the answer without it.
 */
export async function terminalProposalOffer(input: {
  evidenceRoot: string;
  executionRoot: string;
  providerSessionId: string;
  now: Date;
  deadline: number;
}): Promise<string | null> {
  let storage;
  try {
    storage = await openKnowledgeStoreStorage(input.evidenceRoot);
  } catch {
    return null;
  }
  try {
    const offered = await withinTerminalDeadline(input.deadline, () =>
      offerKnowledgeProposals({
        storage,
        root: input.executionRoot,
        sessionDigest: sha256(input.providerSessionId),
        now: input.now,
      }),
    );
    if (offered.text !== null) await offered.record().catch(() => undefined);
    return offered.text;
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
  const deadline = performance.now() + STOP_PROPOSAL_OFFER_BUDGET_MS;
  const roots = await withinTerminalDeadline(deadline, () =>
    resolveTerminalRoots(input.workingDirectory),
  ).catch(() => null);
  const offer =
    roots === null
      ? null
      : await terminalProposalOffer({
          evidenceRoot: roots.evidenceRoot,
          executionRoot: roots.executionRoot,
          providerSessionId: input.providerSessionId,
          now: input.now,
          deadline,
        });
  if (offer === null) return reason;
  return reason === null ? offer : `${reason}\n\n${offer}`;
}
