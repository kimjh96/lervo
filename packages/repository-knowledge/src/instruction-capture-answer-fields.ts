/** Reads the fields of one capture assessment: each is what its limits allow, or a `TypeError`. */

import {
  MAXIMUM_RULE_EXCEPTION_BYTES,
  MAXIMUM_RULE_STATEMENT_BYTES,
  MAXIMUM_RULE_TITLE_BYTES,
} from "./durable-instruction-text.js";

/**
 * The longest rule texts an answer may give, in characters. They are the byte limits of a stored
 * rule, so a text with multibyte characters can pass here and still not fit; that rule is held.
 */
export const MAXIMUM_TITLE_CHARACTERS = MAXIMUM_RULE_TITLE_BYTES;
export const MAXIMUM_STATEMENT_CHARACTERS = MAXIMUM_RULE_STATEMENT_BYTES;
export const MAXIMUM_EXCEPTION_CHARACTERS = MAXIMUM_RULE_EXCEPTION_BYTES;

/** How many of each an answer may list, and how long a path or an identifier may be. */
export const MAXIMUM_EXCEPTIONS = 16;
export const MAXIMUM_SCOPE_PATHS = 16;
export const MAXIMUM_REASONS = 8;
export const MAXIMUM_PATH_CHARACTERS = 500;
export const MAXIMUM_IDENTIFIER_CHARACTERS = 160;

export const identifierPattern = "^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$";
export const IDENTIFIER = new RegExp(identifierPattern, "u");

export function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`The capture assessment ${field} must be an object.`);
  return value as Record<string, unknown>;
}

export function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): void {
  const actual = Object.keys(value);
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key)))
    throw new TypeError(`The capture assessment ${field} has unsupported or missing fields.`);
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value))
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value as T;
}

export function boundedText(value: unknown, maximum: number, field: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > maximum)
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value;
}

/** Outer whitespace is layout, not the rule's text, so it never keeps a rule from being stored. */
export function ruleText(value: unknown, maximum: number, field: string): string {
  return boundedText(typeof value === "string" ? value.trim() : value, maximum, field);
}

/** A title is one line, so a line break in it is layout too. */
export function ruleTitle(value: unknown, field: string): string {
  return ruleText(
    typeof value === "string" ? value.replace(/\s+/gu, " ") : value,
    MAXIMUM_TITLE_CHARACTERS,
    field,
  );
}

export function identifiers(value: unknown, maximum: number, field: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length > maximum ||
    value.some(
      (item) =>
        typeof item !== "string" ||
        item.length > MAXIMUM_IDENTIFIER_CHARACTERS ||
        !IDENTIFIER.test(item),
    ) ||
    new Set(value).size !== value.length
  )
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value as string[];
}

export function textList(
  value: unknown,
  maximumItems: number,
  maximum: number,
  field: string,
): string[] {
  if (!Array.isArray(value) || value.length > maximumItems)
    throw new TypeError(`The capture assessment ${field} is invalid.`);
  return value.map((item) => ruleText(item, maximum, field));
}
