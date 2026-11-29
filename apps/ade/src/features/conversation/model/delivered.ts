// A delivered room turn that reached the interface as a user message (Lervo ADE rooms, "Routing").
import type { ConversationItem } from "@lervo/session-host-contract";

/** The first line of a delivered turn, as the core writes it (`envelopeText`). */
const FIRST_LINE = /^\[Lervo room\] (?:From|Answer from) (.+) \((.+)\):$/u;
/** Where the delivered message ends and the recalled conversation or the guide begins. */
const TRAILER = "\n\n[Lervo room] ";
/** The longest sender name a peer message holds. */
const MAX_FROM = 128;

/**
 * The item as the conversation shows it. The core shows a delivered turn as its sender's message,
 * but one it decoded unrouted, such as after its resident process restarted, arrives as a user
 * message and is kept that way in the session's index. Its first line still names the sender, so
 * it shows as that sender's message, never as the owner's.
 */
export function shownItem(item: ConversationItem): ConversationItem {
  if (item.kind !== "user_message") return item;
  const newline = item.text.indexOf("\n");
  if (newline < 0) return item;
  const first = FIRST_LINE.exec(item.text.slice(0, newline));
  const from = first?.[1];
  if (from === undefined) return item;
  const end = item.text.indexOf(TRAILER, newline);
  const text = item.text.slice(newline + 1, end < 0 ? undefined : end);
  if (text.trim() === "") return item;
  return {
    kind: "peer_message",
    itemId: item.itemId,
    createdAtMs: item.createdAtMs,
    state: "complete",
    from: from.slice(0, MAX_FROM),
    text,
  };
}
