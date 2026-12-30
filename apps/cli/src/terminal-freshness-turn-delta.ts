// ADR-0716 section 6: what the next turn is told of what the session's earlier turn left open: the
// documents still suspect and those nothing links to (ADR-1088).
import {
  documentFreshnessCheckoutDigest,
  documentFreshnessTurnDelta,
  documentFreshnessTurnDeltaUnreadNotice,
  markDocumentUnlinkedTold,
  sha256,
  type DocumentFreshnessTurnDelta,
  type DocumentUnlinkedLine,
} from "@lervo/repository-knowledge";

import { repositoryCheckouts } from "./terminal-turn-checkouts.js";

/** Finds the repository's checkout a set was recorded in; null when it is gone. */
export function checkoutRootOf(
  executionRoot: string,
): (checkoutDigest: string) => Promise<string | null> {
  return async (checkoutDigest) => {
    if (checkoutDigest === documentFreshnessCheckoutDigest(executionRoot)) return executionRoot;
    const roots = await repositoryCheckouts(executionRoot, undefined).catch(() => []);
    return roots.find((root) => documentFreshnessCheckoutDigest(root) === checkoutDigest) ?? null;
  };
}

/**
 * ADR-0716 section 6: the next turn's delta lines for documents the session's earlier turn left
 * suspect and the summary-set change it reported, or one line that says they cannot be read; the
 * queue takes the suspicions after their grace either way. The documents it left unlinked are for
 * {@link markUnlinkedTold} once their line is delivered.
 */
export async function freshnessTurnDelta(input: {
  root: string;
  executionRoot: string;
  providerSessionId: string;
  now: Date;
}): Promise<DocumentFreshnessTurnDelta> {
  return documentFreshnessTurnDelta({
    stateRoot: input.root,
    root: input.executionRoot,
    checkoutRoot: checkoutRootOf(input.executionRoot),
    sessionDigest: sha256(input.providerSessionId),
    now: input.now,
  }).catch((error: unknown) => ({
    summary: null,
    lines: [
      documentFreshnessTurnDeltaUnreadNotice(
        error instanceof Error ? error.message : String(error),
      ),
    ],
    unlinked: null,
  }));
}

/** Keeps a delivered line of unlinked documents from the session's later prompts. */
export function markUnlinkedTold(
  root: string,
  { listed }: DocumentUnlinkedLine,
  at: string,
): Promise<void> {
  return markDocumentUnlinkedTold(root, listed, new Date(at));
}
