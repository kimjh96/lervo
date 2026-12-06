// The next steps a `lervo work` command names (pli_a0cabb24, ADR-0730): with `next` alone, or with
// a move in the same write. `new` in an assign's `--next` is the work it creates, whose ID the
// command makes.
import {
  nameNext,
  withNextSteps,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";

import { NEW_STEP } from "./work-command-arguments.js";

type Decide = (ledger: WorkLedger) => WorkMove;

export interface NextStepsCaller {
  readonly agent: WorkAgent;
  readonly sessionDigest: string;
  /** The record the caller's turn is for, on this copy of the records. */
  turnItem(ledger: WorkLedger): string | null;
}

function named(caller: NextStepsCaller, ledger: WorkLedger, next: readonly string[]) {
  return {
    agent: caller.agent,
    next,
    itemId: caller.turnItem(ledger),
    providerSessionDigest: caller.sessionDigest,
  };
}

/** `lervo work next`: the steps alone. */
export function nameNextSteps(caller: NextStepsCaller, next: readonly string[]): Decide {
  return (latest) => nameNext(latest, named(caller, latest, next));
}

/** A move that names its next steps, judged on the records as the move leaves them. */
export function withNamedSteps(
  decided: Decide,
  caller: NextStepsCaller,
  next: readonly string[],
): Decide {
  return (latest) => {
    const move = decided(latest);
    const steps = next.map((step) => (step === NEW_STEP && move.ok ? move.itemId : step));
    return withNextSteps(move, latest, named(caller, latest, steps));
  };
}
