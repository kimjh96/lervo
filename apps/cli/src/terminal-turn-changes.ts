// The paths a turn wrote in each checkout it worked in, for the checks that follow its end: canon
// governance, context outcomes, and the settlement of a turn no Stop closed. A turn may begin in
// one checkout and end in another, so each checkout answers on its own: its paths, or why they
// cannot be told. The document freshness check asks the same question with its own bounds.
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import {
  changeIn,
  foundCheckouts,
  type TurnCheckout,
  type UntoldChange,
} from "./terminal-freshness-turn-change.js";
import { stoppedTurnPaths } from "./terminal-repository-change.js";

/** The bound on finding a moved turn's checkouts and reading its changes there with Git. */
const MOVED_TURN_CHANGES_MS = 2_500;

export interface CheckoutChange {
  checkout: string;
  /** Repository-relative paths, sorted; empty when the turn wrote nothing here. */
  paths: readonly string[];
}

/**
 * Why a checkout's changes cannot be told. `next_turn_started` is a checkout the next turn already
 * works in, without a snapshot of how the ended turn found it.
 */
export const UNTOLD_CHECKOUT_REASONS = [
  "store_unavailable",
  "turn_change_unavailable",
  "deadline_exceeded",
  "next_turn_started",
] as const satisfies readonly (UntoldChange | "next_turn_started")[];

export interface UntoldCheckout {
  checkout: string;
  reason: (typeof UNTOLD_CHECKOUT_REASONS)[number];
}

export interface TurnChanges {
  told: readonly CheckoutChange[];
  untold: readonly UntoldCheckout[];
}

/** The checkouts of a turn that ends now, with the time their changes must be told by. */
export interface StoppedTurnCheckouts {
  endedIn: string;
  found: readonly TurnCheckout[] | UntoldChange;
  deadlineAt: number;
}

export async function stoppedTurnCheckouts(
  endedIn: string,
  observationId: string,
): Promise<StoppedTurnCheckouts> {
  const deadlineAt = performance.now() + MOVED_TURN_CHANGES_MS;
  return { endedIn, found: await foundCheckouts(endedIn, observationId, deadlineAt), deadlineAt };
}

/** Every checkout the turn is known to have worked in, the one it ends in included. */
export function checkoutRoots({ endedIn, found }: StoppedTurnCheckouts): string[] {
  return typeof found === "string" ? [endedIn] : found.map((checkout) => checkout.root);
}

/**
 * What the turn ending now wrote in each of its checkouts. The one holding its snapshot is read as
 * the lifecycle inspection captured it; a moved turn's are read with Git, side by side, so one that
 * fails takes nothing from the other.
 */
export async function stoppedTurnChanges(
  turn: StoppedTurnCheckouts,
  lifecycle: TerminalLifecycleInspection,
  turnStartedAt: Date,
): Promise<TurnChanges> {
  const { endedIn, found, deadlineAt } = turn;
  if (typeof found === "string")
    return { told: [], untold: [{ checkout: endedIn, reason: found }] };
  const [only] = found;
  if (found.length === 1 && only!.prepared !== null) {
    const paths = await stoppedTurnPaths(only!.root, only!.prepared, lifecycle, turnStartedAt);
    return { told: [{ checkout: only!.root, paths }], untold: [] };
  }
  const told: CheckoutChange[] = [];
  const untold: UntoldCheckout[] = [];
  const changes = await Promise.all(
    found.map((checkout) => changeIn(checkout, turnStartedAt, deadlineAt)),
  );
  changes.forEach((change, position) => {
    const checkout = found[position]!.root;
    if (typeof change === "string") untold.push({ checkout, reason: change });
    else told.push({ checkout, paths: change?.authoredPaths ?? [] });
  });
  return { told, untold };
}
