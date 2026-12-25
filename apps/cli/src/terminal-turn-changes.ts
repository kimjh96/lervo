// The paths a turn wrote in each checkout it worked in, for the checks that follow its end: canon
// governance, context outcomes, and the settlement of a turn no Stop closed. A turn may begin in
// one checkout and end in another, or work in one and come back, so each checkout answers on its
// own: its paths, or why they cannot be told. The document freshness check asks the same question
// with its own bounds.
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import {
  changeIn,
  type TurnCheckout,
  type UntoldChange,
  type WorkedTurn,
  workedCheckouts,
} from "./terminal-freshness-turn-change.js";
import { stoppedTurnPaths } from "./terminal-repository-change.js";

/** The bound on finding the turn's checkouts and reading its changes there with Git. */
const MOVED_TURN_CHANGES_MS = 2_500;

export interface CheckoutChange {
  checkout: string;
  /** Repository-relative paths, sorted; empty when the turn wrote nothing here. */
  paths: readonly string[];
}

/**
 * Why a checkout's changes cannot be told. `next_turn_started` is a checkout read only
 * after the next turn started, without a snapshot of how the ended turn left it.
 */
export const UNTOLD_CHECKOUT_REASONS = [
  "store_unavailable",
  "turn_change_unavailable",
  "deadline_exceeded",
  "turn_authorship_unknown",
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

export async function stoppedTurnCheckouts(turn: WorkedTurn): Promise<StoppedTurnCheckouts> {
  const deadlineAt = performance.now() + MOVED_TURN_CHANGES_MS;
  return {
    endedIn: turn.executionRoot,
    found: await workedCheckouts(turn, deadlineAt),
    deadlineAt,
  };
}

/** Every checkout the turn is known to have worked in, the one it ends in included. */
export function checkoutRoots({ endedIn, found }: StoppedTurnCheckouts): string[] {
  return typeof found === "string" ? [endedIn] : found.map((checkout) => checkout.root);
}

/**
 * What the turn ending now wrote in each of its checkouts. The one it ends in is read as the
 * lifecycle inspection captured it when it holds the turn's snapshot; every other one is read with
 * Git, side by side, so one that fails takes nothing from the rest. One the turn only reached and
 * left unchanged is not named.
 */
export async function stoppedTurnChanges(
  turn: StoppedTurnCheckouts,
  lifecycle: TerminalLifecycleInspection,
  turnStartedAt: Date,
): Promise<TurnChanges> {
  const { endedIn, found, deadlineAt } = turn;
  if (typeof found === "string")
    return { told: [], untold: [{ checkout: endedIn, reason: found }] };
  const told: CheckoutChange[] = [];
  const untold: UntoldCheckout[] = [];
  const changes = await Promise.all(
    found.map(async (checkout) => {
      if (checkout.role === "ended" && checkout.prepared !== null)
        return stoppedTurnPaths(checkout.root, checkout.prepared, lifecycle, turnStartedAt);
      const change = await changeIn(checkout, turnStartedAt, deadlineAt);
      return typeof change === "string" ? change : (change?.authoredPaths ?? null);
    }),
  );
  changes.forEach((change, position) => {
    const { root: checkout, role } = found[position]!;
    if (typeof change === "string") untold.push({ checkout, reason: change });
    else if (change !== null || role !== "reached") told.push({ checkout, paths: change ?? [] });
  });
  return { told, untold };
}
