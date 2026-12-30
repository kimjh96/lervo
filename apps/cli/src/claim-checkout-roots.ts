// Where a session without a launch record looks for its conversation (Lervo ADE coordination, "When
// Lervo cannot decide"): the checkout's roots, null in a directory of no Lervo project. A checkout
// whose repository Git does not name fails, so that a claim or a turn's check never reads it as "no
// conversation" and passes unchecked (ADR-0981).
import { enclosingRepositoryRoot } from "./terminal-repository-root.js";
import {
  defaultTerminalRootsPorts,
  resolveTerminalRoots,
  type TerminalRoots,
} from "./terminal-roots.js";

/** The roots of the checkout at `workingDirectory`, or null when no Lervo project contains it. */
export async function claimCheckoutRoots(workingDirectory: string): Promise<TerminalRoots | null> {
  if ((await enclosingRepositoryRoot(workingDirectory)) === null) return null;
  return resolveTerminalRoots(workingDirectory, {
    ...defaultTerminalRootsPorts,
    // Finding the conversation reads the checkout's records itself, so root resolution need not.
    workerCheckout: () => Promise.resolve(false),
  });
}
