// A delivered room turn that reached the interface as a user message (Lervo ADE rooms, "Routing").
import type { ConversationItem } from "@lervo/session-host-contract";

/** The first line of a delivered turn, as the core writes it (`envelopeText`). */
const FIRST_LINE = /^\[Lervo room\] (?:From|Answer from) (.+) \((.+)\):$/u;
/** Where the delivered message ends and the recalled conversation or the guide begins. */
const TRAILER = "\n\n[Lervo room] ";
/** The longest sender name a peer message holds. */
const MAX_FROM = 128;
/** The closing line that names the conversation a turn crossed from (ADR-0670). */
const SOURCE_LINE = /^Sent from conversation ([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.$/u;
/** The closing line before it, which names the relation between one agent's own conversations. */
const RELATION_GUIDES: readonly (readonly [string, Relation])[] = [
  ["This work comes from your parent conversation ", "parent"],
  ["This work comes from your sub-conversation ", "sub"],
  ["This work comes from ", "own"],
];

type PeerMessage = Extract<ConversationItem, { kind: "peer_message" }>;
type Origin = NonNullable<PeerMessage["origin"]>;
type Relation = NonNullable<Origin["relation"]>;

/**
 * The conversation a delivered turn crossed from, as the core reads it back (`readEnvelope`): only
 * Lervo's last two closing lines count, so the same words inside the message never name one.
 */
function originOf(closing: string): Origin | undefined {
  const lines = closing.split(TRAILER);
  const workspaceId = SOURCE_LINE.exec(lines.at(-1)?.trimEnd() ?? "")?.[1];
  if (workspaceId === undefined) return undefined;
  const guide = lines.at(-2) ?? "";
  const relation = RELATION_GUIDES.find(([prefix]) => guide.startsWith(prefix))?.[1];
  return relation === undefined ? { workspaceId } : { workspaceId, relation };
}

/**
 * The item as the conversation shows it. The core shows a delivered turn as its sender's message,
 * but one it decoded unrouted, such as after its resident process restarted, arrives as a user
 * message and is kept that way in the session's index. Its first line still names the sender, so
 * it shows as that sender's message, never as the owner's, and keeps the conversation it crossed
 * from.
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
  const origin = end < 0 ? undefined : originOf(item.text.slice(end + TRAILER.length));
  return {
    kind: "peer_message",
    itemId: item.itemId,
    createdAtMs: item.createdAtMs,
    state: "complete",
    from: from.slice(0, MAX_FROM),
    text,
    ...(origin === undefined ? {} : { origin }),
  };
}
