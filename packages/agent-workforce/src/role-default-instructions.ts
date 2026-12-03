// The instructions a team agent's role gives it until the owner gives their own (pli_052e709f): a
// persona from the role's name and description, and the habit of answering the owner in plain
// Korean. They are derived when read, never stored, so a registry written with them stays
// readable by every release; and they are marked as the role's, never as the owner's words.
import type { AgentInstruction, AgentInstructionKind } from "./types.js";
import {
  agentInstructionBytes,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  MAXIMUM_AGENT_INSTRUCTIONS,
  validAgentInstructionText,
} from "./workforce-state-validation.js";

/** Every team agent speaks to the owner the same way until the owner says otherwise. */
const OWNER_REGISTER =
  "Answer the owner in plain, short Korean in the 해요체 register; write repository text in English.";

/** The part of a role's profile its defaults are written from. */
export interface RoleDefaultSource {
  name?: string | undefined;
  description?: string | undefined;
}

/** One instruction an agent follows: the owner's own, or its role's default. */
export interface EffectiveAgentInstruction {
  kind: AgentInstructionKind;
  text: string;
  fromRole: boolean;
}

/** What a role gives its agents, before the owner gives any instruction of their own. */
export function roleDefaultTexts(
  role: RoleDefaultSource,
): { kind: AgentInstructionKind; text: string }[] {
  const name = role.name?.trim() ?? "";
  const description = role.description?.trim() ?? "";
  const persona = [name === "" ? null : `You are the ${name}.`, description || null]
    .filter((part): part is string => part !== null)
    .join(" ");
  return [
    ...(persona === "" ? [] : [{ kind: "persona" as const, text: persona }]),
    { kind: "habit" as const, text: OWNER_REGISTER },
  ].filter((item) => validAgentInstructionText(item.text));
}

/**
 * The instructions an agent follows: all of the owner's, then its role's default for each kind
 * the owner gave none of, while they fit the count and byte budget. The owner's instruction of a
 * kind replaces the default of that kind, and a default never displaces one of the owner's.
 */
export function effectiveAgentInstructions(
  owners: readonly AgentInstruction[] | undefined,
  role: RoleDefaultSource,
): EffectiveAgentInstruction[] {
  const result: EffectiveAgentInstruction[] = (owners ?? []).map(({ kind, text }) => ({
    kind,
    text,
    fromRole: false,
  }));
  for (const item of roleDefaultTexts(role)) {
    if (result.some((held) => held.kind === item.kind)) continue;
    const next = [...result, { ...item, fromRole: true }];
    if (
      next.length <= MAXIMUM_AGENT_INSTRUCTIONS &&
      agentInstructionBytes(next) <= MAXIMUM_AGENT_INSTRUCTION_BYTES
    )
      result.push({ ...item, fromRole: true });
  }
  return result;
}
