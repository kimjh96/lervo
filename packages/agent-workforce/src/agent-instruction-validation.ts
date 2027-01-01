import type { AgentInstruction, AgentInstructionSource } from "./types.js";

/**
 * The most bytes an agent's instructions hold together, UTF-8: each session start and compaction of
 * the agent sends them all, so they stay small (about 500 Korean characters).
 */
export const MAXIMUM_AGENT_INSTRUCTION_BYTES = 1536;
/** The most instructions one agent keeps. */
export const MAXIMUM_AGENT_INSTRUCTIONS = 8;
/** The most captures an agent keeps of instructions that left it; the oldest go first. */
export const MAXIMUM_ENDED_INSTRUCTION_CAPTURES = 32;
const INSTRUCTION_ID = /^ain_[a-f0-9]{24}$/u;
export const CAPTURE_ID = /^kcap_[a-f0-9]{24}$/u;
/**
 * Control characters other than tab and line feed, C1 controls, and bidirectional formatting
 * marks, which could make an instruction read otherwise than it is stored.
 */
const HIDDEN =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** Whether `value` is an instruction's text: non-empty, no hidden or control characters. */
export function validAgentInstructionText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !HIDDEN.test(value);
}

/** The UTF-8 bytes the instructions take together. */
export function agentInstructionBytes(instructions: readonly { text: string }[]): number {
  return instructions.reduce((sum, item) => sum + Buffer.byteLength(item.text, "utf8"), 0);
}

/** Whether `value` names where an instruction's words came from. */
export function validAgentInstructionSource(value: unknown): value is AgentInstructionSource {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  return (
    Object.keys(source).length === 3 &&
    (source.via === "app" || source.via === "terminal") &&
    Array.isArray(source.messageIds) &&
    source.messageIds.length <= 8 &&
    source.messageIds.every((id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(id)) &&
    typeof source.saidAt === "string" &&
    !Number.isNaN(Date.parse(source.saidAt))
  );
}

/** Whether `value` names no owner-turn capture, or one by its ID. */
export function validAgentInstructionCapture(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && CAPTURE_ID.test(value));
}

/** Whether `value` names one instruction's text, and when and from what words it came. */
function validGivenInstruction(value: unknown): boolean {
  const item = value as Partial<AgentInstruction> | null;
  return (
    item !== null &&
    typeof item === "object" &&
    typeof item.instructionId === "string" &&
    INSTRUCTION_ID.test(item.instructionId) &&
    validAgentInstructionText(item.text) &&
    validAgentInstructionSource(item.source) &&
    typeof item.addedAt === "string" &&
    !Number.isNaN(Date.parse(item.addedAt))
  );
}

/** Whether `value` is an agent's instructions, within their count and byte budget. */
export function validAgentInstructions(value: unknown): value is AgentInstruction[] {
  return (
    Array.isArray(value) &&
    value.length <= MAXIMUM_AGENT_INSTRUCTIONS &&
    value.every(
      (item) =>
        validGivenInstruction(item) &&
        ["persona", "focus", "habit"].includes(item.kind) &&
        validAgentInstructionCapture(item.captureId) &&
        (item.replaced === undefined || validGivenInstruction(item.replaced)),
    ) &&
    agentInstructionBytes(value) <= MAXIMUM_AGENT_INSTRUCTION_BYTES
  );
}
