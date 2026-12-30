// What the tests of a provider hook's bounded steps share: the limits one test means, a clock that
// only the test moves, and what a delivery came to.
import { onTestFinished, vi } from "vitest";

import type { HookDelivery, UnfinishedCause } from "../src/hook-delivery.js";
import type { TerminalHookLimits } from "../src/terminal-hook-limits.js";

// The table the Vitest setup file fills, an untyped script.
const limitsTable = "../../../scripts/quality/lib/test-hook-limits-table.mjs";
const { limitHookSteps } = (await import(limitsTable)) as {
  limitHookSteps(limits: Partial<TerminalHookLimits>): () => void;
};

/**
 * Gives this test `limits` in place of the ample ones of test-hook-limits.mjs, until the test ends
 * or the returned function is called.
 */
export function limitedTo(limits: Partial<TerminalHookLimits>): () => void {
  const restore = limitHookSteps(limits);
  onTestFinished(restore);
  return restore;
}

/** From here only the test moves the clock, so no step of a busy machine uses up a limit. */
export function clockOfTheTest(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  onTestFinished(() => void vi.useRealTimers());
}

/** What the delivery told, or null for nothing to tell. One that did not finish is no answer. */
export async function toldBy<Told>(delivery: Promise<HookDelivery<Told>>): Promise<Told | null> {
  const came = await delivery;
  if (came.status === "unfinished")
    throw new Error(`The delivery did not finish: ${JSON.stringify(came.unfinished)}`);
  return came.status === "told" ? came.told : null;
}

/** Why the delivery did not finish, or null when it did. */
export async function causeOf(
  delivery: Promise<HookDelivery<unknown>>,
): Promise<UnfinishedCause | null> {
  const came = await delivery;
  return came.status === "unfinished" ? came.unfinished.cause : null;
}
