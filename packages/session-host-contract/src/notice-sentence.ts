// The sentence a Lervo notice carries for an interface that does not know its code (ADE
// session-host protocol, "Conversation items").
import { MAX_PARAMETER_CHARACTERS } from "./primitives.js";

/** The parameter that holds the sentence. */
export const NOTICE_SENTENCE = "sentence";

/**
 * The sentence in a notice's `parameters`, or null when it carries none an interface can show: one
 * line of plain text, at most `MAX_PARAMETER_CHARACTERS` long.
 */
export function noticeSentence(
  parameters: Readonly<Record<string, string | number | boolean>>,
): string | null {
  if (!Object.hasOwn(parameters, NOTICE_SENTENCE)) return null;
  const value = parameters[NOTICE_SENTENCE];
  if (typeof value !== "string") return null;
  const sentence = value.trim();
  const fits = sentence !== "" && Array.from(sentence).length <= MAX_PARAMETER_CHARACTERS;
  // A line break, a control character, or a mark that reorders text never reaches the screen.
  return fits && !/[\p{Cc}\p{Zl}\p{Zp}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u.test(sentence)
    ? sentence
    : null;
}
