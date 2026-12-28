import { describe, expect, it } from "vitest";

import { uncheckedTurnsInstruction } from "../src/turn-judgment-wording.js";

const correction = {
  agentId: "agt_noel",
  at: "2026-12-06T11:00:00.000Z",
  ruleIds: ["rule_c57d"],
  reason: "budget",
};

function instruction(corrections: number): string {
  return uncheckedTurnsInstruction({
    unchecked: 0,
    unjudged: 0,
    unrecorded: 0,
    oldestWaitedHours: null,
    corrections: Array.from({ length: corrections }, () => correction),
    laterWords: [],
    maximumNamed: 5,
    uncounted: "",
  });
}

describe("the count of corrections no judgment reached", () => {
  it.each([
    [1, "1 turn was sent back"],
    [2, "2 turns were sent back"],
  ])("agrees in number with %i", (count, words) => {
    expect(instruction(count)).toContain(` ${words} and no judgment reached the correction (`);
  });
});
