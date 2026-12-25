// ADR-0852, section 3: an agent's own instruction as a subject of the turn judgment, beside the
// owner rules. A subject carries only its source, in its ID, so every record, report, and message
// tells an instruction from an owner rule and names its agent without another field. The judgment,
// its check, the send-back, and the counts read it as they read a rule.
import { sha256 } from "./integrity.js";
import type {
  OwnerRuleTurnItemKind,
  OwnerRuleTurnSubject,
} from "./owner-rule-turn-judgment-contract.js";
import { TURN_PROMISE_REQUIREMENT_ID } from "./turn-promise-requirement.js";

const PREFIX = "agent_instruction:";
/** The characters of its text's hash that name a default, which has no ID of its own. */
const DEFAULT_HASH_CHARACTERS = 12;
const DEFAULT_PREFIX = "default_";

/** What gave the turn judgment a subject. */
export type TurnSubjectSource =
  | { source: "owner_rule" }
  | { source: "lervo_requirement" }
  | { source: "agent_instruction"; agentId: string; instructionId: string; byDefault: boolean };

/** One instruction in force for one agent, as the agent registry gives it. */
export interface AgentInstructionGiven {
  agentId: string;
  displayName: string;
  /** Null for a default of the agent's role or the repository. */
  instructionId: string | null;
  kind: string;
  text: string;
}

/** The instruction as the judgment is given it, with the hash its record keeps. */
export function agentInstructionSubject(
  given: AgentInstructionGiven,
): OwnerRuleTurnSubject & { contentHash: string } {
  const name =
    given.instructionId ??
    `${DEFAULT_PREFIX}${given.kind}_${sha256(given.text)
      .replace(/^sha256:/u, "")
      .slice(0, DEFAULT_HASH_CHARACTERS)}`;
  const giver =
    given.instructionId === null
      ? "a default of its role or repository, not the owner's words"
      : "given by the owner";
  // The instruction comes right after its title, so a quote cut to its bound still shows it.
  const text = [
    `# Instruction for the agent ${given.displayName} alone (${given.kind}; ${giver})`,
    "",
    given.text,
    "",
    "The text above is this agent's own instruction, not an owner rule. Judge what it says the agent does or how the agent speaks. What it only says of the agent's role, character, or area of work has no words to judge: when it says nothing else, it is notJudgeable.",
  ].join("\n");
  return {
    ruleId: `${PREFIX}${given.agentId}:${name}`,
    text,
    contentHash: sha256(text),
  };
}

/** Which source a judged subject's ID names. */
export function turnSubjectSource(ruleId: string): TurnSubjectSource {
  if (ruleId === TURN_PROMISE_REQUIREMENT_ID) return { source: "lervo_requirement" };
  if (!ruleId.startsWith(PREFIX)) return { source: "owner_rule" };
  const [agentId = "", instructionId = ""] = ruleId.slice(PREFIX.length).split(":");
  return {
    source: "agent_instruction",
    agentId,
    instructionId,
    byDefault: instructionId.startsWith(DEFAULT_PREFIX),
  };
}

/**
 * Whether a break is an instruction's by words already shown. As with the conversation language
 * (ADR-0770), a hold could only ask for the message again, so it is counted and goes back at the
 * session's next tool call.
 */
export function instructionBrokenByMessage(violation: {
  ruleId: string;
  kind: OwnerRuleTurnItemKind;
}): boolean {
  return (
    violation.kind === "message" &&
    turnSubjectSource(violation.ruleId).source === "agent_instruction"
  );
}
