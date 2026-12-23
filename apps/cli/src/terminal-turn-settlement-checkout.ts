// Where a settled turn worked. A turn that moved began in another checkout than the hook that
// settles it, and only that one holds the turn's prepared snapshot. The open-turn marker keeps the
// first checkout as a digest, so the worker finds it among the repository's checkouts.
import { repositoryCheckouts } from "./terminal-turn-checkouts.js";
import type { UntoldCheckout } from "./terminal-turn-changes.js";
import {
  terminalExecutionRootDigest,
  type TerminalTurnSettlementRequest,
} from "./terminal-turn-settlement.js";

/** The bound on listing the repository's checkouts; past it the settlement fails and is retried. */
const CHECKOUT_LISTING_MS = 2_500;

export interface SettledTurnCheckout {
  /** The request as the checkout that prepared the turn settles it. */
  turn: TerminalTurnSettlementRequest;
  /** The turn's other checkouts, whose changes its settlement cannot tell. */
  untold: readonly UntoldCheckout[];
}

/**
 * The turn of `request` in the checkout it began in. A moved turn's end is captured there now, since
 * the settling prompt's snapshot is of the checkout it moved to, where the next turn already works.
 * When no checkout matches, the first one is gone with its snapshot, and the turn is settled from
 * the checkout it moved to with nothing told.
 */
export async function settledTurnCheckout(
  request: TerminalTurnSettlementRequest,
): Promise<SettledTurnCheckout> {
  if (request.beganInDigest === undefined) return { turn: request, untold: [] };
  const checkouts = await repositoryCheckouts(
    request.executionRoot,
    performance.now() + CHECKOUT_LISTING_MS,
  );
  const began = checkouts.find(
    (checkout) => terminalExecutionRootDigest(checkout) === request.beganInDigest,
  );
  return began === undefined
    ? {
        turn: request,
        untold: [{ checkout: request.executionRoot, reason: "store_unavailable" }],
      }
    : {
        turn: { ...request, executionRoot: began, afterObservationId: null },
        untold: [{ checkout: request.executionRoot, reason: "next_turn_started" }],
      };
}
