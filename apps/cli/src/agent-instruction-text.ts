// The words `lervo agent instructions` shows a person when an instruction is changed: what the
// independent check refused, what a terminal asks, how the action is used, and what came of it.
import type { AgentInstruction } from "@lervo/agent-workforce";

import type { InstructionChangeRequest } from "./agent-instruction-owner-words.js";

export const namedAgent = ({ agent }: InstructionChangeRequest) =>
  `${agent.displayName} (${agent.agentId})`;

export const ADD_USAGE =
  "Agent instructions add requires --kind persona, focus, or habit, and either --owner-words or --text.";
export const REPLACE_USAGE =
  "Agent instructions replace requires --instruction, either --owner-words or --text, and no --kind: the new text keeps the kind of the old one.";
export const RETIRE_USAGE =
  "Agent instructions retire requires --instruction and no --text or --kind.";

const REPLACE_INSTEAD =
  "When the owner's words say what the instruction says instead, use `lervo agent instructions replace`.";

/** What the check did not agree to, and for words that change an instruction, the other command. */
export function disagreementText(
  change: InstructionChangeRequest,
  reasonIds: readonly string[],
): string {
  const what = {
    add: `give this ${change.kind} for`,
    replace: `put this ${change.kind} in the place of the one held by`,
    remove: `take away this ${change.kind} for`,
  }[change.operation];
  return [
    `The independent check did not agree that the owner's words ${what} ${namedAgent(change)}.`,
    reasonIds.length === 0 ? "It gave no reason." : `Its reasons: ${reasonIds.join(", ")}.`,
    ...(change.operation === "remove" ? [REPLACE_INSTEAD] : []),
    "Nothing changed.",
  ].join(" ");
}

/** What a person at the terminal is asked: the agent, and every text that comes or goes. */
export function confirmationText(change: InstructionChangeRequest): string {
  if (change.operation === "add")
    return `Give ${namedAgent(change)} this ${change.kind} as your own words?\n  ${change.text}\nType yes to confirm: `;
  const held = `the ${change.kind} ${change.held.instructionId}`;
  if (change.operation === "replace")
    return `Replace ${held} of ${namedAgent(change)}, as your own words?\n  Now: ${change.held.text}\n  Then: ${change.text}\nType yes to confirm: `;
  return `Take ${held} away from ${namedAgent(change)} as your own decision?\n  ${change.held.text}\nType yes to confirm: `;
}

/** The instruction a replacement took away, whole, so a person can give it back. */
export const replacedText = (
  held: Pick<AgentInstruction, "instructionId" | "kind" | "text">,
): string => `It replaced ${held.instructionId} (${held.kind}): ${held.text}`;
