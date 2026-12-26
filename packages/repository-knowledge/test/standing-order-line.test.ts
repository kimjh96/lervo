import { describe, expect, it } from "vitest";

import {
  durableInstructionCrossCheckInstruction,
  heldCaptureReviewInstruction,
  instructionCaptureAssessmentInstruction,
  STANDING_ORDER_LINE,
} from "../src/index.js";

describe("the line between a standing order and a choice for one piece of work (ADR-1010)", () => {
  it.each([
    ["background capture", instructionCaptureAssessmentInstruction],
    ["the independent check", durableInstructionCrossCheckInstruction],
    ["the held-capture review", heldCaptureReviewInstruction],
  ])("%s states it once, and no other line of its own", (_reader, instruction) => {
    expect(instruction.split(STANDING_ORDER_LINE)).toHaveLength(2);
    // A second wording of the same line is how the writer and the check came to disagree.
    expect(instruction.replace(STANDING_ORDER_LINE, "")).not.toMatch(/one feature|one screen/u);
  });
});
