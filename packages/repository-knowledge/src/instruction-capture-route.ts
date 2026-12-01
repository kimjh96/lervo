import type { InstructionCaptureAssessment } from "./instruction-capture-contract.js";

/**
 * What the resident does with one assessment: plan a durable-instruction candidate, keep a
 * captured decision for the owner, or record that nothing durable was said.
 */
export type InstructionCaptureRoute =
  "instruction" | "decision" | "ignored" | "personal_preference";

export function instructionCaptureRoute(
  assessment: InstructionCaptureAssessment,
): InstructionCaptureRoute {
  switch (assessment.captureClass) {
    case "none":
      return "ignored";
    case "preference_personal":
      return "personal_preference";
    case "durable_instruction":
    case "correction_of_agent_behavior":
      return "instruction";
    case "decision":
      return assessment.durableInstruction.disposition === "canonical" ? "instruction" : "decision";
  }
}
