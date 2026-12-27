import { stableId } from "@lervo/repository-knowledge";

/** The text of a rule the owner's words did not confirm: how it is proposed, bounded, and named. */

/** Holds the longest rule an assessment gives whole: 2,000 characters and 16 exceptions of 512. */
const MAXIMUM_STATEMENT_BYTES = 32 * 1024;
const MAXIMUM_TITLE_CHARACTERS = 160;

/** One exception of a rule, as a line of the statement it is held with. */
export const heldExceptionText = (exception: string): string => `Except: ${exception}`;

/** The rule an agent asked for: its normalized text, or the request when none was written. */
export interface ProposedOwnerRule {
  title: string;
  statement: string;
}

/** A request's first line and its text, for a rule no model has normalized. */
export function proposedOwnerRule(request: string): ProposedOwnerRule {
  const text = request.trim();
  return {
    title: text.split("\n", 1)[0]!.slice(0, MAXIMUM_TITLE_CHARACTERS),
    statement: text,
  };
}

/** The start of a statement within its bound, without splitting a character. */
export function boundedStatement(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= MAXIMUM_STATEMENT_BYTES) return text;
  let end = MAXIMUM_STATEMENT_BYTES;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** A rule as it is held: its bounded text and the item ID that text names. */
export function heldText(proposed: ProposedOwnerRule): ProposedOwnerRule & { captureId: string } {
  const title = collapsed(proposed.title).slice(0, MAXIMUM_TITLE_CHARACTERS);
  const statement = boundedStatement(proposed.statement);
  const captureId = stableId("kcap", { heldRule: { title, statement: collapsed(statement) } });
  return { title, statement, captureId };
}
