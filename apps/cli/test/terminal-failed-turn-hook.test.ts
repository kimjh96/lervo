// ADR-0981: a `Stop` that fails after its check of the turn's changes began still answers it.
import { expect, it } from "vitest";

import { unmanagedTerminalCoordinates } from "../src/terminal-event-coordinates.js";
import { answerFailedTurnHook } from "../src/terminal-failed-turn-hook.js";
import type { ServedAnswer } from "../src/terminal-first-stop.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";

const INPUT = {
  event: "Stop",
  providerSessionId: "session",
  providerTurnId: null,
  stopHookActive: false,
} as const;

/** What a `Stop` prints when it fails after it reached `served`. */
async function answerOf(served: ServedAnswer): Promise<string> {
  const printed: string[] = [];
  await answerFailedTurnHook(new Error("the turn's record does not read"), {
    io: {
      cwd: "/nonexistent-lervo",
      stdout: (text) => void printed.push(text),
      stderr: () => undefined,
    },
    provider: "claude",
    input: INPUT,
    startedAt: performance.now(),
    timing: new DisabledTerminalStageObservation(),
    stageContext: {
      root: undefined,
      coordinates: unmanagedTerminalCoordinates("claude", INPUT),
      observationId: `tobs_${"a".repeat(32)}`,
    },
    served,
    repositoryRoot: undefined,
    checkoutRoot: undefined,
    workspaceBinding: null,
    everyReply: Promise.resolve(null),
  });
  return printed.join("");
}

it("answers the conflict its check had found", async () => {
  const answer = await answerOf({
    answered: false,
    reconciliation: Promise.resolve("src/a.ts is also changed by another conversation"),
  });
  expect(JSON.parse(answer)).toMatchObject({
    decision: "block",
    reason: expect.stringContaining("src/a.ts") as string,
  });
});

it("lets the turn end when its check had found nothing, and prints nothing once answered", async () => {
  expect(await answerOf({ answered: false, reconciliation: Promise.resolve(null) })).toBe("");
  expect(await answerOf({ answered: true, reconciliation: Promise.resolve("late") })).toBe("");
});
