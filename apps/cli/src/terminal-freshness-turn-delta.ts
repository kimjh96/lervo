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
 * What a session's next turn is told of its earlier ones, or in `unread` the line that says it cannot
 * be read. That line comes apart, because the next turn end sets a damaged store aside, and the
 * prompt after it could not say so any more.
 */
export interface FreshnessTurnDelta extends DocumentFreshnessTurnDelta {
  readonly unread: string | null;
}

/** The delta of a context no session asked for, and of one that cannot be read. */
export const NO_FRESHNESS_TURN_DELTA: FreshnessTurnDelta = {
  summary: null,
  lines: [],
  unlinked: null,
  unread: null,
};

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
}): Promise<FreshnessTurnDelta> {
  return documentFreshnessTurnDelta({
    stateRoot: input.root,
    root: input.executionRoot,
    checkoutRoot: checkoutRootOf(input.executionRoot),
    sessionDigest: sha256(input.providerSessionId),
    now: input.now,
  }).then(
    (delta) => ({ ...delta, unread: null }),
    (error: unknown) => ({
      ...NO_FRESHNESS_TURN_DELTA,
      unread: documentFreshnessTurnDeltaUnreadNotice(
        error instanceof Error ? error.message : String(error),
      ),
    }),
  );
}

/** Keeps a delivered line of unlinked documents from the session's later prompts. */
export function markUnlinkedTold(
  root: string,
  { listed }: DocumentUnlinkedLine,
  at: string,
): Promise<void> {
  return markDocumentUnlinkedTold(root, listed, new Date(at));
}
