// A turn Lervo writes into an agent's session, and reading one back (Lervo ADE rooms). Its first line
// names the sender, so a transcript shows the turn as the sender's message, never the owner's.
import { createHash } from "node:crypto";

const MARK = "[Lervo room]";

/**
 * The summary request a paused exchange sent before 2026-12-02, when the budget latched. A stopped
 * loop's summary is now Lervo's delivered turn; transcripts from before still hold this line.
 */
export const LEGACY_PAUSED_SUMMARY = [
  `${MARK} Agents paused after reaching the exchange budget.`,
  "Summarize the exchange for the owner. Hand whatever is still open to the product owner as a decision; never wait on the owner.",
].join("\n");

/**
 * Whether `text` is a turn Lervo delivered into an agent's session, another agent's envelope or
 * Lervo's own paused-exchange summary: never the owner's words.
 */
export function isDeliveredTurn(text: string): boolean {
  return readEnvelope(text) !== null || text.trim() === LEGACY_PAUSED_SUMMARY;
}
const FIRST_LINE = /^\[Lervo room\] (?:From|Answer from) (.+) \((.+)\):$/u;

/** Lervo's own word about the agent's work; nobody waits on an answer. */
export function lervoEnvelope(role: string, message: string): string {
  return `${MARK} From Lervo (${role}):\n${message.trim()}\n\n${MARK} Lervo sent this about your own work here; nobody waits on an answer. Act on it.`;
}

/**
 * The digest that finds a delivered turn's own line in a transcript, whatever its white space
 * became there. The routing state keeps it in place of the text.
 */
export function deliveryDigest(text: string): string {
  return createHash("sha256").update(text.replace(/\s+/gu, " ").trim()).digest("hex");
}

/** A delivered turn's text digest as a work record keeps it: `sha256:` and {@link deliveryDigest}. */
export const deliveredTextDigest = (text: string): string => `sha256:${deliveryDigest(text)}`;

/**
 * The conversation a delivered turn crossed from, as its last closing line names it (ADR-0670). How
 * it relates to the receiving one comes from the conversations' links, not from the text (ADR-0763).
 */
export interface EnvelopeOrigin {
  readonly workspaceId: string;
}

const SOURCE_LINE = /^Sent from conversation ([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.$/u;

/** The sender and message of a delivered turn, or null for any other text. */
export function readEnvelope(
  text: string,
): { from: string; message: string; origin?: EnvelopeOrigin } | null {
  const newline = text.indexOf("\n");
  if (newline < 0) return null;
  const first = FIRST_LINE.exec(text.slice(0, newline));
  if (first === null) return null;
  const rest = text.slice(newline + 1);
  const end = rest.indexOf(`\n\n${MARK} `);
  const lines = end < 0 ? [] : rest.slice(end + MARK.length + 3).split(`\n\n${MARK} `);
  const source = SOURCE_LINE.exec(lines.at(-1) ?? "")?.[1];
  return {
    from: first[1] as string,
    message: end < 0 ? rest : rest.slice(0, end),
    ...(source === undefined ? {} : { origin: { workspaceId: source } }),
  };
}
