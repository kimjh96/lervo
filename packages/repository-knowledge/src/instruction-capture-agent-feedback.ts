import { providerOutputSchema } from "@lervo/schemas";

/**
 * ADR-0693 decision 2: owner feedback that owner-turn capture (ADR-0467) classifies as about one
 * agent's own work becomes that agent's `feedback` memory entry instead of a repository rule. The
 * assessment says so in `agentFeedback`; when it is unsure, or the field is malformed, the
 * correction stays a rule.
 */
export interface CapturedAgentFeedback {
  applies: "this_agent" | "all_agents" | "unsure";
  subject: string;
  text: string;
}

export const agentFeedbackSchema = providerOutputSchema({
  type: "object",
  additionalProperties: false,
  properties: {
    applies: { type: "string", enum: ["this_agent", "all_agents", "unsure"] },
    subject: { type: "string", pattern: "^[a-z0-9][a-z0-9._/-]{0,79}$" },
    text: { type: "string", minLength: 1, maxLength: 600 },
  },
  required: ["applies", "subject", "text"],
} as const);

export function parseAgentFeedback(value: unknown): CapturedAgentFeedback | null {
  if (value === null) return null;
  const item = value as Record<string, unknown> | null;
  if (
    item === null ||
    typeof item !== "object" ||
    Object.keys(item).length !== 3 ||
    !["this_agent", "all_agents", "unsure"].includes(item.applies as string) ||
    typeof item.subject !== "string" ||
    !/^[a-z0-9][a-z0-9._/-]{0,79}$/u.test(item.subject) ||
    typeof item.text !== "string" ||
    item.text.trim() === "" ||
    [...item.text.trim()].length > 600
  )
    throw new TypeError("The capture assessment agentFeedback is invalid.");
  return {
    applies: item.applies as CapturedAgentFeedback["applies"],
    subject: item.subject,
    text: item.text.trim(),
  };
}
