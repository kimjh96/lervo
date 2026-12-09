import * as knowledge from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { PROVIDER_JSON_SYSTEM_PROMPT_MAXIMUM_LENGTH } from "../src/index.js";

// The runner refuses a longer system prompt before it starts the provider, so an instruction that
// grows past the bound fails every call that uses it; each one is held to the bound here.
const instructions = Object.entries(knowledge).filter(
  (entry): entry is [string, string] =>
    /Instruction$/u.test(entry[0]) && typeof entry[1] === "string",
);

describe("provider system prompts", () => {
  it("finds the instructions it checks", () => {
    expect(instructions.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "instructionCaptureAssessmentInstruction",
        "durableInstructionCrossCheckInstruction",
      ]),
    );
  });

  it.each(instructions)("%s fits the no-tool runner's system prompt", (_name, instruction) => {
    expect(instruction).toBe(instruction.trim());
    expect(instruction.length).toBeGreaterThan(0);
    expect(instruction.length).toBeLessThanOrEqual(PROVIDER_JSON_SYSTEM_PROMPT_MAXIMUM_LENGTH);
  });
});
