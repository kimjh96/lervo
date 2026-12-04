import { describe, expect, it } from "vitest";

import { parseDurableInstructionCrossCheckResponse } from "../src/index.js";

describe("the independent check's response (pli_2ac0b95f)", () => {
  const response = { schemaVersion: 1, verdict: "disagree", reasonIds: ["changed_actor"] };

  it("carries statesNoRule as a fixed field, never read out of the reason IDs", () => {
    expect(parseDurableInstructionCrossCheckResponse({ ...response, statesNoRule: true })).toEqual({
      verdict: "disagree",
      reasonIds: ["changed_actor"],
      statesNoRule: true,
    });
    expect(
      parseDurableInstructionCrossCheckResponse({
        ...response,
        reasonIds: ["owner_words_state_no_rule"],
        statesNoRule: false,
      }).statesNoRule,
    ).toBe(false);
  });

  it("refuses a response without the field or with a field that is not a boolean", () => {
    expect(() => parseDurableInstructionCrossCheckResponse(response)).toThrow(TypeError);
    expect(() =>
      parseDurableInstructionCrossCheckResponse({ ...response, statesNoRule: "yes" }),
    ).toThrow(TypeError);
  });
});
