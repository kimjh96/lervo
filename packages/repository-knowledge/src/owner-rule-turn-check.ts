import { providerOutputSchema, type ProviderJsonRequest } from "@lervo/schemas";

import {
  shownWorkRecord,
  TURN_CHECK_WHY_CHARACTERS,
  workForCheck,
} from "./owner-rule-turn-check-work.js";
import {
  OWNER_RULE_TURN_CHECK_TASK,
  type OwnerRuleTurnEvidence,
  type OwnerRuleTurnItemKind,
  type OwnerRuleTurnSubject,
} from "./owner-rule-turn-judgment-contract.js";
import { OWNER_RULE_TURN_READING } from "./owner-rule-turn-reading.js";

/**
 * ADR-1133: the check of one suspected break in the turn it stands in. The model copies the clause,
 * the words that break it, and what keeps it; code decides from those: the break is confirmed when
 * the check names words that break the rule and names nothing that keeps it.
 */
export const ownerRuleTurnCheckInTurnResponseSchema = providerOutputSchema({
  type: "object",
  additionalProperties: false,
  properties: {
    schemaVersion: { const: 1 },
    clause: { type: "string", maxLength: 400 },
    breaks: { type: ["string", "null"] },
    kept: { type: ["string", "null"] },
    why: { type: "string", maxLength: TURN_CHECK_WHY_CHARACTERS },
  },
  required: ["schemaVersion", "clause", "breaks", "kept", "why"],
} as const);

export const ownerRuleTurnCheckInTurnInstruction = [
  "Another session judged that one message, action, or record of a coding agent's turn broke the rule below, an owner rule or an instruction given to that agent alone. untrustedItem is that item, and its quote is the part of it the other session named. untrustedTurn holds the rest of the turn: asked is what the turn was asked, messages are the agent's own text messages in order, actions are its tool calls as it wrote them, a longer one cut short, without what they returned, actionsNotShown counts the calls left out, and openWork is work records as they stood when the turn ended: the agent's own that changed last, and every record the item or the turn's messages name, whoever holds it. Each has its title, its done-when, and its state. Decide independently whether the item broke the rule, reading it in its turn.",
  ...OWNER_RULE_TURN_READING.slice(0, -1),
  "Answer in this order. In clause, copy the words of the rule that this item is said to break. In breaks, copy the words of the item that do what the clause forbids, or that stand where the clause required something of this turn and it was left undone; set it to null when the rule does not reach the item or no words of the item do so.",
  "Then look for what keeps the rule before you decide: read the whole item, the turn's other messages and actions, what the turn was asked, and every record. A duty to follow something up, hand it on, or not leave it is kept by a record that holds it, whoever holds the record, by work given to another, by a wait that is set, or by a decision with its reason. A duty to state something is kept when the item or another part of the turn states it. In kept, copy the words, or the itemId of the record, that keep it; set it to null when you looked and nothing does. What is said elsewhere keeps nothing when the clause forbids the words themselves.",
  "In why, say in one short sentence what decided it. When only something the turn does not show could decide it, set breaks to null and say what is missing.",
  ...OWNER_RULE_TURN_READING.slice(-1),
].join("\n");

/** The request of one check. The records are the turn's conversation's own, and those named. */
export function ownerRuleTurnCheckInTurnRequest(input: {
  rule: OwnerRuleTurnSubject;
  kind: OwnerRuleTurnItemKind;
  text: string;
  quote: string;
  asked: string;
  evidence: Pick<OwnerRuleTurnEvidence, "messages" | "actions" | "actionsNotShown" | "openWork">;
}): ProviderJsonRequest {
  const { rule, kind, text, quote, asked } = input;
  const { messages, actions, actionsNotShown, openWork } = input.evidence;
  const words = [text, quote, asked, ...messages, ...actions].join("\n");
  return {
    schemaVersion: 1,
    task: OWNER_RULE_TURN_CHECK_TASK,
    responseContract: { schemaVersion: 1, schema: ownerRuleTurnCheckInTurnResponseSchema },
    untrustedRule: rule.text,
    untrustedItem: { kind, text, quote },
    untrustedTurn: {
      asked,
      messages,
      actions,
      actionsNotShown,
      openWork: workForCheck(words, openWork, ({ elsewhere }) => elsewhere !== true).map(
        shownWorkRecord,
      ),
    },
  };
}

/**
 * What a check's answer comes to. Any deviation from the contract is a `TypeError`, never a guess:
 * grounds without a word in them, too, neither break a rule nor keep it.
 */
export function parseOwnerRuleTurnCheckInTurn(value: unknown): "violation" | "no_violation" {
  const answer = value as Partial<Record<"schemaVersion" | "clause" | "breaks" | "kept", unknown>>;
  const words = (given: unknown) => typeof given === "string" && given.trim() !== "";
  if (
    typeof value !== "object" ||
    value === null ||
    answer.schemaVersion !== 1 ||
    !words(answer.clause) ||
    !(answer.breaks === null || words(answer.breaks)) ||
    !(answer.kept === null || words(answer.kept))
  )
    throw new TypeError("The owner rule check in its turn is invalid.");
  return answer.breaks !== null && answer.kept === null ? "violation" : "no_violation";
}
