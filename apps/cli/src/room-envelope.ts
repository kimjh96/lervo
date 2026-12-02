// The turn a mention delivers to an agent (Lervo ADE rooms, "Routing"), and reading it back.
import { createHash } from "node:crypto";

import type { SendRelation } from "./room-send-types.js";

/** One earlier turn of the conversation, as the delivered turn recalls it. */
export interface RoomTurn {
  readonly speaker: string;
  readonly text: string;
}

/** What a delivered turn carries: who mentioned the agent, the message, and what came before. */
export interface RoomEnvelope {
  readonly from: string;
  readonly role: string;
  readonly message: string;
  /**
   * When the sender sent it. The text waits unchanged in the session host's queue, so the time it
   * was sent is the only thing that tells a late message from a new one (GitHub issue 734).
   */
  readonly sentAtMs?: number;
  readonly recent: readonly RoomTurn[];
  /**
   * Why the turn came: a mention, the answer to the agent's own mention, or as `progress` the
   * turn of an agent that owes it an answer and asked another agent first; the first turn of a
   * conversation the agent started for its own work, or of one a teammate handed it (ADR-0657),
   * or work sent by a teammate or, as `sent_own`, by the agent's own session in another
   * conversation it leads (ADR-0670), or `lervo`: Lervo's own word about the agent's work.
   */
  readonly reason:
    | "mention"
    | "answer"
    | "progress"
    | "interrupted"
    | "start"
    | "handed"
    | "sent"
    | "sent_own"
    | "report"
    | "lervo";
  /** For `sent_own`: the conversation the work came from, and how it relates to this one. */
  readonly fromConversation?: { readonly title: string; readonly relation: SendRelation };
  /** The conversation a turn crossed from, named on its last line so it can be read back. */
  readonly source?: string;
  /** What Lervo says about the message itself, such as how long it was held (ADR-0698). */
  readonly notice?: string;
}

const MARK = "[Lervo room]";

function ownConversation(from: RoomEnvelope["fromConversation"]): string {
  if (from === undefined) return "another conversation you lead";
  const title = JSON.stringify(from.title);
  return from.relation === "sub"
    ? `your sub-conversation ${title}`
    : from.relation === "parent"
      ? `your parent conversation ${title}`
      : `${title}, another conversation you lead`;
}

/** What a message of sent work asks for, when `own` is the sender's other conversation or not. */
export function sentGuide(from: string, own: RoomEnvelope["fromConversation"]): string {
  return own === undefined
    ? `${from} sent you this work from another conversation. Do it here, in the conversation you lead; mention @${from} when you need it or when the work is done.`
    : `This work comes from ${ownConversation(own)}. Do it here. When it is done, send the result back there once with \`lervo workspace send\`: messages your conversations send back and forth are held for an hour each once they repeat, until the owner or another agent speaks in one of them.`;
}

/**
 * What the agent that waits for an answer reads in place of it when the answering turn was cut
 * off (Lervo ADE rooms, "A turn that was cut off"). It is Lervo's line, never the agent's words.
 */
export const interruptedMessage = (from: string): string =>
  `${from}'s session ended in the middle of the turn your mention started, before it answered.`;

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
const RECENT_TURNS = 8;
const RECENT_BYTES = 16 * 1024;
const FIRST_LINE = /^\[Lervo room\] (?:From|Answer from) (.+) \((.+)\):$/u;

/** The most recent turns that fit the bound, oldest first. */
export function recentWithin(turns: readonly RoomTurn[]): RoomTurn[] {
  const kept: RoomTurn[] = [];
  let bytes = 0;
  for (const turn of turns.slice(-RECENT_TURNS).toReversed()) {
    const size = Buffer.byteLength(turn.speaker) + Buffer.byteLength(turn.text);
    if (bytes + size > RECENT_BYTES) break;
    bytes += size;
    kept.unshift(turn);
  }
  return kept;
}

/**
 * When a message was sent, and which one holds when a newer one was read first. A saved time that
 * is no time leaves the line out: the message itself is never lost over it.
 */
function sentLine(envelope: RoomEnvelope): string {
  if (envelope.sentAtMs === undefined || !Number.isFinite(envelope.sentAtMs)) return "";
  const at = new Date(envelope.sentAtMs).toISOString();
  const sent = `\n\n${MARK} Sent ${at.slice(0, 10)} ${at.slice(11, 19)}Z.`;
  // Lervo's own word may carry the reader's own message back, which nothing newer overrules.
  if (envelope.reason === "lervo") return sent;
  return `${sent} If you already read a newer message from ${envelope.from}, the newer one holds where they conflict.`;
}

/**
 * The text a mention delivers. Its first line names the sender, so a transcript read back shows
 * the turn as the sender's message, never the owner's; the rest recalls the conversation since the
 * agent last spoke and says how answers and mentions work.
 */
export function envelopeText(envelope: RoomEnvelope): string {
  const head =
    envelope.reason === "answer" || envelope.reason === "progress"
      ? `${MARK} Answer from ${envelope.from} (${envelope.role}):`
      : `${MARK} From ${envelope.from} (${envelope.role}):`;
  const recent = recentWithin(envelope.recent);
  const recalled =
    recent.length === 0
      ? ""
      : `\n\n${MARK} Earlier in this conversation:\n${recent
          .map((turn) => `- ${turn.speaker}: ${turn.text.replace(/\s+/gu, " ").trim()}`)
          .join("\n")}`;
  const guide =
    envelope.reason === "answer"
      ? `\n\n${MARK} Continue your work with this answer.`
      : envelope.reason === "progress"
        ? `\n\n${MARK} ${envelope.from} asked another agent before finishing what you asked. Its answer to you is still owed and comes with a later turn; continue with what this one says. What you say now answers no one who waits for you, unless you mention them.`
        : envelope.reason === "interrupted"
          ? `\n\n${MARK} The line above is Lervo's, not ${envelope.from}'s words: ${envelope.from} gave no answer and owes you none now. If ${envelope.from} goes on with that work later, its answer will not come to you by itself. Mention @${envelope.from} again to pick it up: ${
              envelope.source === undefined
                ? "your mention starts a new turn there, and its answer returns to you."
                : `your mention reaches ${envelope.from} in the conversation named below, and it reports to you when it mentions you.`
            }`
          : envelope.reason === "start"
            ? `\n\n${MARK} You started this conversation for this work, and you lead it. Work here; mention @Name only when your work needs that agent's role or knowledge.`
            : envelope.reason === "lervo"
              ? `\n\n${MARK} Lervo sent this about your own work here; nobody waits on an answer. Act on it, and mention @Name only when your work needs that agent.`
              : envelope.reason === "report"
                ? `\n\n${MARK} ${envelope.from} reports from a sub-conversation it works in for you. Answer here; mention @${envelope.from} to answer it there.`
                : envelope.reason === "sent"
                  ? `\n\n${MARK} ${sentGuide(envelope.from, undefined)}`
                  : envelope.reason === "sent_own"
                    ? `\n\n${MARK} ${sentGuide(envelope.from, envelope.fromConversation)}`
                    : envelope.reason === "handed"
                      ? `\n\n${MARK} ${envelope.from} started this conversation for your work and handed it to you: you lead it and change the files here. Do the work yourself; mention @${envelope.from} when you need it or when the work is done, and @Name for another agent's role or knowledge.`
                      : `\n\n${MARK} Answer here; your answer returns to ${envelope.from}. Mention @Name only when your work needs that agent's role or knowledge.`;
  const source =
    envelope.source === undefined ? "" : `\n\n${MARK} Sent from conversation ${envelope.source}.`;
  const notice = envelope.notice === undefined ? "" : `\n\n${MARK} ${envelope.notice}`;
  return `${head}\n${envelope.message.trim()}${sentLine(envelope)}${notice}${recalled}${guide}${source}`;
}

/**
 * The digest that finds a delivered turn's own line in a transcript, whatever its white space
 * became there. The routing state keeps it in place of the text.
 */
export function deliveryDigest(text: string): string {
  return createHash("sha256").update(text.replace(/\s+/gu, " ").trim()).digest("hex");
}

/** The conversation a delivered turn crossed from, as its closing lines name it (ADR-0670). */
export interface EnvelopeOrigin {
  readonly workspaceId: string;
  readonly relation?: SendRelation;
}

const SOURCE_LINE = /^Sent from conversation ([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.$/u;
const OWN_GUIDES: readonly (readonly [string, SendRelation])[] = [
  ["This work comes from your parent conversation ", "parent"],
  ["This work comes from your sub-conversation ", "sub"],
  ["This work comes from ", "own"],
];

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
  const guide = lines.at(-2) ?? "";
  const relation = OWN_GUIDES.find(([prefix]) => guide.startsWith(prefix))?.[1];
  return {
    from: first[1] as string,
    message: end < 0 ? rest : rest.slice(0, end),
    ...(source === undefined
      ? {}
      : { origin: { workspaceId: source, ...(relation === undefined ? {} : { relation }) } }),
  };
}
