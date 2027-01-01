import { describe, expect, it } from "vitest";

import { AGENT_INSTRUCTION_ADDRESSEE_LINE } from "../src/agent-instruction-addressee-line.js";
import {
  agentInstructionCrossCheckInstruction,
  instructionCaptureAssessmentInstruction,
} from "../src/index.js";

describe("whom the owner's words are meant for (pli_abba28dc)", () => {
  it.each([
    ["the first reading", instructionCaptureAssessmentInstruction],
    ["the independent check", agentInstructionCrossCheckInstruction],
  ])("%s states it once, and never by the agents the words name", (_reader, instruction) => {
    expect(instruction.split(AGENT_INSTRUCTION_ADDRESSEE_LINE)).toHaveLength(2);
    // A name alone kept "motion is finished once Nari confirms it" from the agent it was said to.
    expect(instruction).not.toMatch(/words that name|words name/u);
  });
});
