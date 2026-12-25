// One pass over the places of this host's agents: first the finished worktrees inside them go
// (ADR-0964), then what tools can make again in the rest is brought within its bound (ADR-0888).
import { errorCode } from "./command-error-output.js";
import type { InnerWorktreeOutcome } from "./inner-worktrees.js";
import type { RestingOutputOutcome } from "./resting-output.js";

export interface RestingPlacesOutcome extends RestingOutputOutcome {
  /** What became of the worktrees inside places, or why none was looked at. */
  readonly worktrees: Omit<InnerWorktreeOutcome, "restsAt"> | { readonly failed: string };
}

/** `restsAt` of the outcome is when the next pass can do more, of either kind. */
export async function tidyRestingPlaces(steps: {
  closeWorktrees(): Promise<InnerWorktreeOutcome>;
  boundOutput(): Promise<RestingOutputOutcome>;
  now(): number;
}): Promise<RestingPlacesOutcome> {
  // One that failed did not answer for the worktrees, so another pass is wanted.
  const { restsAt, ...worktrees } = await steps
    .closeWorktrees()
    .catch((error: unknown) => ({ failed: errorCode(error), restsAt: steps.now() }));
  const output = await steps.boundOutput();
  const times = [restsAt, output.restsAt].filter((time) => time !== null);
  return { ...output, worktrees, restsAt: times.length === 0 ? null : Math.min(...times) };
}
