// The owner's messages that left the full capture queue before Lervo read them for rules. Only
// their number reaches the list; nothing waits on the owner.
import type { OwnerTurnsUnreadAttentionItemV1 } from "@lervo/application-contract";
import type { UnreadOwnerTurns } from "@lervo/repository-knowledge-runtime";

export const OWNER_TURNS_UNREAD_RECOMMENDATION =
  "None: an agent quotes a kept message through intake; the owner says a rule again otherwise";

export function ownerTurnsUnreadItem({
  count,
  since,
}: UnreadOwnerTurns): OwnerTurnsUnreadAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "owner_turns_unread",
    itemId: "owner_turns_unread",
    state: "informational",
    count,
    since,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction: `Lervo did not read ${count} of your messages for rules, because too many messages were waiting to be read. While a message is kept, an agent can record a rule from it with lervo knowledge instruction intake, quoting your sentences. If one of them set a rule that still holds, say it again.`,
  };
}

export function ownerTurnsUnreadDescription(item: OwnerTurnsUnreadAttentionItemV1): string {
  return `${item.count} not read for rules · since ${item.since}`;
}
