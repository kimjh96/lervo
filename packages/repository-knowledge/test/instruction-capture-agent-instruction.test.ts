import { describe, expect, it } from "vitest";

import { parseAgentInstructionCrossCheckResponse } from "../src/index.js";

const held = [{ instructionId: "ain_1", kind: "habit", text: "Speak briefly." }] as const;
const answer = (fields: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  verdict: "agree",
  heldEffect: "adds",
  replacedInstructionId: null,
  ...fields,
});

describe("the check's answer about what an agent holds (pli_7853680a)", () => {
  it("reads each effect, and the one instruction a replacement names", () => {
    const read = (fields: Record<string, unknown>) =>
      parseAgentInstructionCrossCheckResponse(answer(fields), held);
    expect(read({})).toEqual({ verdict: "agree", effect: "adds" });
    expect(read({ heldEffect: "unclear" })).toEqual({ verdict: "agree", effect: "unclear" });
    expect(read({ heldEffect: "already_held" })).toEqual({
      verdict: "agree",
      effect: "already_held",
    });
    expect(read({ heldEffect: "replaces", replacedInstructionId: "ain_1" })).toEqual({
      verdict: "agree",
      effect: "replaces",
      instructionId: "ain_1",
    });
    expect(read({ verdict: "disagree" })).toEqual({ verdict: "disagree" });
  });

  it.each([
    [
      "a replacement of one the agent does not hold",
      { heldEffect: "replaces", replacedInstructionId: "ain_2" },
    ],
    ["a replacement that names none", { heldEffect: "replaces" }],
    ["a named instruction beside another effect", { replacedInstructionId: "ain_1" }],
    ["an unknown effect", { heldEffect: "removes" }],
    ["an unknown verdict", { verdict: "maybe" }],
    ["a field nobody asked for", { note: "x" }],
  ])("refuses %s", (_name, fields) => {
    expect(() => parseAgentInstructionCrossCheckResponse(answer(fields), held)).toThrow(TypeError);
  });

  it("refuses words already held when nothing is held", () => {
    expect(() =>
      parseAgentInstructionCrossCheckResponse(answer({ heldEffect: "already_held" }), []),
    ).toThrow(TypeError);
  });
});
