// What `lervo work assign` and `lervo workspace start` say when new work names no message of the
// owner's, or one Lervo does not know (ADR-0993).
import { messageText } from "@lervo/message-catalog";

/** One message a refusal offers. */
export interface OriginChoice {
  readonly message: string;
  /** When the owner said it, and its words; null when its words are not kept. */
  readonly saidAt: string | null;
  readonly words: string | null;
  /** The record that comes from it, or null for a message the owner wrote to the agent. */
  readonly record: string | null;
}

/** How much of a message's words one line shows, enough to tell the messages apart. */
const SHOWN_CHARACTERS = 200;

function lineOf({ message, saidAt, words, record }: OriginChoice): string {
  const characters = [...(words ?? "").replace(/\s+/gu, " ").trim()];
  return messageText("workOrigin.message", {
    message,
    ...(saidAt === null ? { said: "unknown" } : { said: "known", saidAt }),
    ...(record === null ? { record: "none" } : { record: "other", itemId: record }),
    words: words === null ? "lost" : "kept",
    text: characters.slice(0, SHOWN_CHARACTERS).join(""),
    cut: characters.length > SHOWN_CHARACTERS ? "yes" : "no",
  });
}

export function originNeededText(choices: readonly OriginChoice[] | null): string {
  const near = choices === null ? "unreadable" : choices.length === 0 ? "none" : "some";
  return [messageText("workOrigin.needed", { near }), ...(choices ?? []).map(lineOf)].join("\n");
}

/** For a `--from` that names a message Lervo does not know. */
export const originNotKeptText = (message: string): string =>
  messageText("workOrigin.notKept", { message });

/** For a `--from` that could not be looked up. */
export const originUnreadText = (message: string): string =>
  messageText("workOrigin.unread", { message });
