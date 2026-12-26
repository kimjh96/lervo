// The owner's messages that left the full capture queue before Lervo read them for rules. Only
// their number reaches the list; nothing waits on the owner.
import type { OwnerTurnsUnreadAttentionItemV1 } from "@lervo/application-contract";
import {
  UNREAD_OWNER_TURNS_PATH,
  type UnreadOwnerTurns,
} from "@lervo/repository-knowledge-runtime";

export const OWNER_TURNS_UNREAD_RECOMMENDATION =
  "None: an agent quotes a kept message through intake; the owner says a rule again otherwise";

/** What the reader says when the count is there and cannot be read. */
export const UNREAD_COUNT_UNREADABLE = "unread_owner_turns_unreadable" as const;

const countedText = (count: number) =>
  `Lervo did not read ${count} of your messages for rules, because too many messages were waiting to be read. While a message is kept, an agent can record a rule from it with lervo knowledge instruction intake, quoting your sentences. If one of them set a rule that still holds, say it again.`;

const UNREADABLE_TEXT = `${UNREAD_COUNT_UNREADABLE}: Lervo could not read how many of your messages it left unread for rules, so the number is unknown. Make ${UNREAD_OWNER_TURNS_PATH} readable for your user; the count then shows again.`;

export function ownerTurnsUnreadItem(
  turns: UnreadOwnerTurns | typeof UNREAD_COUNT_UNREADABLE,
): OwnerTurnsUnreadAttentionItemV1 {
  const counted = turns === UNREAD_COUNT_UNREADABLE ? null : turns;
  return {
    schemaVersion: 1,
    kind: "owner_turns_unread",
    itemId: "owner_turns_unread",
    state: "informational",
    count: counted?.count ?? null,
    since: counted?.since ?? null,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction: counted === null ? UNREADABLE_TEXT : countedText(counted.count),
  };
}

export function ownerTurnsUnreadDescription(item: OwnerTurnsUnreadAttentionItemV1): string {
  return item.count === null
    ? `unknown number not read for rules · ${UNREAD_COUNT_UNREADABLE}`
    : `${item.count} not read for rules · since ${item.since}`;
}
