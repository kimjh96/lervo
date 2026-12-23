// Where a settled turn worked. A turn that moved began in another checkout than the hook that
// settles it, and only that one holds the turn's prepared snapshot. The open-turn marker keeps the
// first checkout as a digest, so the worker finds it among the repository's checkouts. A checkout
// the turn only reached is read for whether it changed, since the next turn already runs.
import { realpath } from "node:fs/promises";

import { changeIn } from "./terminal-freshness-turn-change.js";
import { repositoryCheckouts } from "./terminal-turn-checkouts.js";
import type { UntoldCheckout } from "./terminal-turn-changes.js";
import {
  terminalExecutionRootDigest,
  type TerminalTurnSettlementRequest,
} from "./terminal-turn-settlement.js";

/** The bound on listing the repository's checkouts; past it the settlement fails and is retried. */
const CHECKOUT_LISTING_MS = 2_500;
/** The bound on reading the checkouts the turn reached; one past it is named with that reason. */
const REACHED_CHECKOUTS_MS = 2_500;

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
  const settled = await endpointCheckouts(request);
  const reached = await changedReachedCheckouts(request, settled.turn.executionRoot);
  return { turn: settled.turn, untold: [...settled.untold, ...reached] };
}

/**
 * The checkouts the turn reached and changed, whose changes the next turn may have added to. When
 * which ones it reached cannot be read, the checkout it ended in carries that reason.
 */
async function changedReachedCheckouts(
  { reached = [], executionRoot }: TerminalTurnSettlementRequest,
  began: string,
): Promise<UntoldCheckout[]> {
  if (reached === null) return [{ checkout: executionRoot, reason: "store_unavailable" }];
  const beganPath = await realpath(began).catch(() => began);
  const deadlineAt = performance.now() + REACHED_CHECKOUTS_MS;
  const untold = await Promise.all(
    reached
      .filter(({ checkout }) => checkout !== beganPath)
      .map(async ({ checkout, since: noted }): Promise<UntoldCheckout[]> => {
        const since = new Date(noted);
        const change = await changeIn(
          { role: "reached", root: checkout, prepared: null, since, written: new Set() },
          since,
          deadlineAt,
        );
        if (change === null) return [];
        const changed = typeof change !== "string" || change === "turn_authorship_unknown";
        return [{ checkout, reason: changed ? "next_turn_started" : change }];
      }),
  );
  return untold.flat();
}

/** The turn in the checkout it began in, and the one it moved to when that is another. */
async function endpointCheckouts(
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
