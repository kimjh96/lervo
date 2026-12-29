// ADR-1084: which rule the owner stated later a refused rule conflicts with, as the independent
// check named it. Only a rule the check was given counts, and a quote only when it really stands in
// the text it is said to come from. What is named never changes the verdict.
import { providerOutputSchema } from "@lervo/schemas";

import { collapsedText, textsHold } from "./quoted-text.js";

const MAXIMUM_LATER_CONFLICTS = 4;
const MAXIMUM_CONFLICT_TEXT_CHARACTERS = 400;

/** The part of the provider's response schema that names the later rules. */
export const laterConflictsSchema = providerOutputSchema({
  type: "array",
  maxItems: MAXIMUM_LATER_CONFLICTS,
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      path: { type: "string", maxLength: 512 },
      laterText: { type: "string", maxLength: MAXIMUM_CONFLICT_TEXT_CHARACTERS },
      ruleText: { type: "string", maxLength: MAXIMUM_CONFLICT_TEXT_CHARACTERS },
    },
    required: ["path", "laterText", "ruleText"],
  },
} as const);

export interface LaterRuleConflict {
  /** The later rule, by the path the check was given it under. */
  path: string;
  /** Its text the proposed rule conflicts with; null when the quote is not in that rule. */
  laterText: string | null;
  /** The proposed rule's text that conflicts; null when the quote is not in the proposed rule. */
  ruleText: string | null;
}

/** What the check was given, as its request names it. */
export interface LaterConflictRequestTexts {
  laterRules?: ReadonlyArray<{ path: string; text: string | null }>;
  proposedRule: { title: string | null; statement: string | null; exceptions: readonly string[] };
}

function quoteIn(value: unknown, texts: ReadonlyArray<string | null>): string | null {
  if (typeof value !== "string" || value.length > MAXIMUM_CONFLICT_TEXT_CHARACTERS) return null;
  const quote = collapsedText(value);
  return quote !== "" && textsHold(texts, quote) ? quote : null;
}

/**
 * The later rules the check named, out of those it was given; it never throws. Empty when it named
 * none it was given: which rule conflicts is then unknown.
 */
export function readLaterConflicts(
  value: unknown,
  given: LaterConflictRequestTexts,
): LaterRuleConflict[] {
  if (!Array.isArray(value)) return [];
  const { title, statement, exceptions } = given.proposedRule;
  return value.slice(0, MAXIMUM_LATER_CONFLICTS).flatMap((item: unknown) => {
    const named = item as { path?: unknown; laterText?: unknown; ruleText?: unknown } | null;
    const later = given.laterRules?.find((rule) => rule.path === named?.path);
    if (later === undefined) return [];
    return [
      {
        path: later.path,
        laterText: quoteIn(named?.laterText, [later.text]),
        ruleText: quoteIn(named?.ruleText, [title, statement, ...exceptions]),
      },
    ];
  });
}
