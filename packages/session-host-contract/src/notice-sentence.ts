// The sentence a Lervo notice carries for an interface that does not know its code (ADE
// session-host protocol, "Conversation items").
import { MAX_PARAMETER_CHARACTERS } from "./primitives.js";

/** The parameter that holds the sentence. */
export const NOTICE_SENTENCE = "sentence";

// A line break, a control character, half of a surrogate pair, or a mark that reorders text.
const REFUSED = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;
const READABLE = /[\p{L}\p{N}]/u;

/**
 * The sentence in a notice's `parameters`, or null when it carries none an interface can show: one
 * line of plain text with a letter or a digit. Its length counts before the trim, as the session
 * host counts it, so a sentence this accepts also passes the protocol.
 */
export function noticeSentence(
  parameters: Readonly<Record<string, string | number | boolean>>,
): string | null {
  if (!Object.hasOwn(parameters, NOTICE_SENTENCE)) return null;
  const value = parameters[NOTICE_SENTENCE];
  if (typeof value !== "string" || Array.from(value).length > MAX_PARAMETER_CHARACTERS) return null;
  if (REFUSED.test(value) || !READABLE.test(value.replace(INVISIBLE, ""))) return null;
  return value.trim();
}
