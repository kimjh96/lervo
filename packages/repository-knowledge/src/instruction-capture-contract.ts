import type { GroundedDurableInstruction } from "./durable-instruction.js";
import {
  parseReusablePractice,
  reusablePracticeSchema,
  type ReusablePractice,
} from "./practice-contract.js";
import { MAXIMUM_REPLACED_RULES } from "./durable-instruction-replacement.js";
import { providerOutputSchema } from "@lervo/schemas";

import {
  agentInstructionSchema,
  parseAgentInstruction,
  type CapturedAgentInstruction,
} from "./instruction-capture-agent-instruction.js";
import {
  agentFeedbackSchema,
  parseAgentFeedback,
  type CapturedAgentFeedback,
} from "./instruction-capture-agent-feedback.js";

import {
  parseCapturedPlanItems,
  planItemsResponseSchema,
  closedPlanItemsResponseSchema,
  parseClosedPlanItems,
  type ClosedPlanItem,
  type CapturedPlanItem,
} from "./plan-item-capture-contract.js";

/**
 * ADR-0467 owner-turn capture assessment. One no-capability provider call classifies one owner
 * turn semantically, with the immediately preceding agent turn as bounded context, and normalizes
 * any durable rule. Nothing here matches words: the class, the rule, and its scope come from the
 * provider's reading of meaning, and this module only validates the typed result.
 */
export const instructionCaptureClasses = [
  "none",
  "durable_instruction",
  "correction_of_agent_behavior",
  "decision",
  "preference_personal",
] as const;
export type InstructionCaptureClass = (typeof instructionCaptureClasses)[number];

export const instructionCaptureSurfaces = ["terminal_prompt", "conversation"] as const;
export type InstructionCaptureSurface = (typeof instructionCaptureSurfaces)[number];

export const INSTRUCTION_CAPTURE_TASK = "instruction_capture_assessment";
export const MAXIMUM_CAPTURED_OWNER_TURN_BYTES = 16 * 1024;
export const MAXIMUM_CAPTURED_AGENT_TURN_BYTES = 2 * 1024;

export interface CapturedDecision {
  title: string;
  statement: string;
  subjectKey: string;
}

export interface InstructionCaptureAssessment {
  schemaVersion: 1;
  captureClass: InstructionCaptureClass;
  durableInstruction: GroundedDurableInstruction;
  decision: CapturedDecision | null;
  reasonIds: string[];
  /**
   * ADR-0938: the catalog path of the rule the words state again, given with `conflict: covered`;
   * null when the reading named none, as every assessment kept from an older release does.
   */
  coveredBy?: string | null;
  practice?: ReusablePractice | null;
  practiceFailure?: "source_incomplete";
  /** ADR-0563 S2: work this exchange leaves open, for the plan ledger. */
  planItems?: CapturedPlanItem[];
  planItemsFailure?: "invalid";
  /** ADR-0563: shown open items the exchange finished or replaced, for the runtime to verify. */
  closedPlanItems?: ClosedPlanItem[];
  closedPlanItemsFailure?: "invalid";
  /** ADR-0693 decision 2: whether a correction is about the addressed agent alone. */
  agentFeedback?: CapturedAgentFeedback | null;
  /** pli_e80445c3: an instruction for the one agent the owner wrote to; null otherwise. */
  agentInstruction?: CapturedAgentInstruction | null;
}

const identifierPattern = "^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$";
const IDENTIFIER = new RegExp(identifierPattern, "u");

/** The durable-instruction intent shape shared by request grounding and capture assessment. */
export const groundedDurableInstructionSchema = providerOutputSchema({
  type: "object",
  additionalProperties: false,
  properties: {
    disposition: { type: "string", enum: ["none", "workstream", "canonical", "pending"] },
    speechAct: {
      type: "string",
      enum: ["directive", "example", "quotation", "hypothetical", "complaint", "question", "other"],
    },
    authority: { type: "string", enum: ["explicit_user", "inferred"] },
    durability: { type: "string", enum: ["turn", "workstream", "repository", "unspecified"] },
    operation: { type: "string", enum: ["none", "add", "replace", "remove"] },
    scope: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["repository", "paths", "unspecified"] },
        paths: {
          type: "array",
          maxItems: 16,
          items: { type: "string", minLength: 1, maxLength: 500 },
        },
      },
      required: ["kind", "paths"],
    },
    title: { type: ["string", "null"], maxLength: 160 },
    statement: { type: ["string", "null"], maxLength: 2000 },
    exceptions: {
      type: "array",
      maxItems: 16,
      items: { type: "string", minLength: 1, maxLength: 512 },
    },
    risk: { type: "string", enum: ["low", "high", "unknown"] },
    conflict: { type: "string", enum: ["none", "covered", "possible", "unknown"] },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    reasonIds: {
      type: "array",
      maxItems: 8,
      uniqueItems: true,
      items: { type: "string", maxLength: 160, pattern: identifierPattern },
    },
    replaces: {
      type: "array",
      maxItems: 16,
      uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 500 },
    },
  },
  required: [
    "disposition",
    "speechAct",
    "authority",
    "durability",
    "operation",
    "scope",
    "title",
    "statement",
    "exceptions",
    "risk",
    "conflict",
    "confidence",
    "reasonIds",
    "replaces",
  ],
} as const);

export const instructionCaptureResponseSchema = providerOutputSchema({
  type: "object",
  additionalProperties: false,
  properties: {
    practice: { anyOf: [{ type: "null" }, reusablePracticeSchema] },
    agentFeedback: { anyOf: [{ type: "null" }, agentFeedbackSchema] },
    agentInstruction: { anyOf: [{ type: "null" }, agentInstructionSchema] },
    planItems: planItemsResponseSchema,
    closedPlanItems: closedPlanItemsResponseSchema,
    schemaVersion: { const: 1 },
    captureClass: { type: "string", enum: instructionCaptureClasses },
    durableInstruction: groundedDurableInstructionSchema,
    coveredBy: { type: ["string", "null"], maxLength: 500 },
    decision: {
      oneOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          properties: {
            title: { type: "string", minLength: 1, maxLength: 160 },
            statement: { type: "string", minLength: 1, maxLength: 2000 },
            subjectKey: {
              type: "string",
              minLength: 1,
              maxLength: 160,
              pattern: identifierPattern,
            },
          },
          required: ["title", "statement", "subjectKey"],
        },
      ],
    },
    reasonIds: {
      type: "array",
      maxItems: 8,
      uniqueItems: true,
      items: { type: "string", maxLength: 160, pattern: identifierPattern },
    },
  },
  required: [
    "schemaVersion",
    "captureClass",
    "durableInstruction",
    "coveredBy",
    "decision",
    "reasonIds",
    "practice",
    "agentFeedback",
    "agentInstruction",
    "planItems",
    "closedPlanItems",
  ],
} as const);

export { instructionCaptureAssessmentInstruction } from "./instruction-capture-instruction.js";

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`The capture assessment ${field} must be an object.`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const actual = Object.keys(value);
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key)))
    throw new TypeError(`The capture assessment ${field} has unsupported or missing fields.`);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value))
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value as T;
}

function boundedText(value: unknown, maximum: number, field: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > maximum)
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value;
}

/** Outer whitespace is layout, not the rule's text, so it never keeps a rule from being stored. */
function ruleText(value: unknown, maximum: number, field: string): string {
  return boundedText(typeof value === "string" ? value.trim() : value, maximum, field);
}

/** A title is one line, so a line break in it is layout too. */
function ruleTitle(value: unknown, field: string): string {
  return ruleText(typeof value === "string" ? value.replace(/\s+/gu, " ") : value, 160, field);
}

function identifiers(value: unknown, maximum: number, field: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length > maximum ||
    value.some((item) => typeof item !== "string" || item.length > 160 || !IDENTIFIER.test(item)) ||
    new Set(value).size !== value.length
  )
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value as string[];
}

function textList(value: unknown, maximumItems: number, maximum: number, field: string): string[] {
  if (!Array.isArray(value) || value.length > maximumItems)
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value.map((item) => ruleText(item, maximum, field));
}

function durableInstruction(value: unknown): GroundedDurableInstruction {
  const item = record(value, "durableInstruction");
  // `replaces` arrived with ADR-0561; an older response without it replaces nothing.
  const { replaces, ...rest } = item;
  exactKeys(
    rest,
    groundedDurableInstructionSchema.required.filter((key) => key !== "replaces"),
    "durableInstruction",
  );
  const scope = record(item.scope, "durableInstruction.scope");
  exactKeys(scope, ["kind", "paths"], "durableInstruction.scope");
  return {
    disposition: oneOf(
      item.disposition,
      ["none", "workstream", "canonical", "pending"],
      "disposition",
    ),
    speechAct: oneOf(
      item.speechAct,
      ["directive", "example", "quotation", "hypothetical", "complaint", "question", "other"],
      "speechAct",
    ),
    authority: oneOf(item.authority, ["explicit_user", "inferred"], "authority"),
    durability: oneOf(
      item.durability,
      ["turn", "workstream", "repository", "unspecified"],
      "durability",
    ),
    operation: oneOf(item.operation, ["none", "add", "replace", "remove"], "operation"),
    scope: {
      kind: oneOf(scope.kind, ["repository", "paths", "unspecified"], "scope.kind"),
      paths: textList(scope.paths, 16, 500, "scope.paths"),
    },
    title: item.title === null ? null : ruleTitle(item.title, "title"),
    statement: item.statement === null ? null : ruleText(item.statement, 2_000, "statement"),
    exceptions: textList(item.exceptions, 16, 512, "exceptions"),
    risk: oneOf(item.risk, ["low", "high", "unknown"], "risk"),
    conflict: oneOf(item.conflict, ["none", "covered", "possible", "unknown"], "conflict"),
    confidence: oneOf(item.confidence, ["high", "medium", "low"], "confidence"),
    reasonIds: identifiers(item.reasonIds, 8, "durableInstruction.reasonIds"),
    replaces:
      replaces === undefined ? [] : textList(replaces, MAXIMUM_REPLACED_RULES, 500, "replaces"),
  };
}

function decision(value: unknown): CapturedDecision | null {
  if (value === null) return null;
  const item = record(value, "decision");
  exactKeys(item, ["title", "statement", "subjectKey"], "decision");
  const subjectKey = boundedText(item.subjectKey, 160, "decision.subjectKey");
  if (!IDENTIFIER.test(subjectKey))
    throw new TypeError("The capture assessment decision.subjectKey is invalid.");
  return {
    title: ruleTitle(item.title, "decision.title"),
    statement: ruleText(item.statement, 2_000, "decision.statement"),
    subjectKey,
  };
}

/** Validates one provider response; any deviation is a typed `TypeError`, never a guess. */
export function parseInstructionCaptureAssessment(value: unknown): InstructionCaptureAssessment {
  const body = record(value, "response");
  const {
    coveredBy,
    practice: _practice,
    agentFeedback: _agentFeedback,
    agentInstruction: _agentInstruction,
    planItems: _planItems,
    closedPlanItems: _closedPlanItems,
    ...rule
  } = body;
  // The strict schema requires `coveredBy`, `practice`, and both plan lists, but rule fields are
  // validated without them, so a missing or malformed one can never fail rule capture.
  exactKeys(
    rule,
    instructionCaptureResponseSchema.required.filter(
      (key) =>
        key !== "coveredBy" &&
        key !== "practice" &&
        key !== "agentFeedback" &&
        key !== "agentInstruction" &&
        key !== "planItems" &&
        key !== "closedPlanItems",
    ),
    "response",
  );
  if (body.schemaVersion !== 1)
    throw new TypeError("The capture assessment schema version is invalid.");
  const captureClass = oneOf(body.captureClass, instructionCaptureClasses, "captureClass");
  const assessment: InstructionCaptureAssessment = {
    schemaVersion: 1,
    captureClass,
    durableInstruction: durableInstruction(body.durableInstruction),
    decision: decision(body.decision),
    reasonIds: identifiers(body.reasonIds, 8, "reasonIds"),
    coveredBy: typeof coveredBy === "string" && coveredBy.trim() !== "" ? coveredBy : null,
  };
  try {
    assessment.practice = parseReusablePractice(body.practice);
  } catch {
    assessment.practice = null;
    assessment.practiceFailure = "source_incomplete";
  }
  // Unsure or malformed feedback stays a rule, as ADR-0693 decision 2 requires.
  try {
    assessment.agentFeedback =
      captureClass === "correction_of_agent_behavior"
        ? parseAgentFeedback(body.agentFeedback)
        : null;
  } catch {
    assessment.agentFeedback = null;
  }
  // An instruction for one agent that is unsure or malformed stays on the rule path.
  try {
    assessment.agentInstruction =
      captureClass === "durable_instruction" ? parseAgentInstruction(body.agentInstruction) : null;
  } catch {
    assessment.agentInstruction = null;
  }
  try {
    assessment.planItems = parseCapturedPlanItems(body.planItems);
  } catch {
    assessment.planItems = [];
    assessment.planItemsFailure = "invalid";
  }
  try {
    assessment.closedPlanItems = parseClosedPlanItems(body.closedPlanItems);
  } catch {
    assessment.closedPlanItems = [];
    assessment.closedPlanItemsFailure = "invalid";
  }
  if ((captureClass === "decision") !== (assessment.decision !== null))
    throw new TypeError("The capture assessment decision must be present exactly for decisions.");
  return assessment;
}
