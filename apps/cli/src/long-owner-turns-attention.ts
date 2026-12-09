// The owner's turns that were too long to keep for quoting, or to assess for rules. Only their
// number and the largest size reach the list; nothing waits on the owner.
import type { OwnerTurnsTooLongAttentionItemV1 } from "@lervo/application-contract";
import type { LongOwnerTurnCount, LongOwnerTurns } from "@lervo/repository-knowledge-runtime";

const kibibytes = (bytes: number): string => `${Math.ceil(bytes / 1024)} KiB`;

function messages(entry: LongOwnerTurnCount): string {
  return `${entry.count} of your messages (the longest ${kibibytes(entry.largestBytes)})`;
}

export function ownerTurnsTooLongItem(turns: LongOwnerTurns): OwnerTurnsTooLongAttentionItemV1 {
  const sentences = [
    ...(turns.unkept === null
      ? []
      : [
          `${messages(turns.unkept)} were too long to keep, so no agent can record a rule by quoting them. If one set a rule that still holds, say it again in shorter messages.`,
        ]),
    ...(turns.unassessed === null
      ? []
      : [
          `${messages(turns.unassessed)} were kept, but too long for Lervo to read for rules itself. An agent records a rule from them with lervo knowledge instruction intake, quoting your sentences.`,
        ]),
  ];
  return {
    schemaVersion: 1,
    kind: "owner_turns_too_long",
    itemId: "owner_turns_too_long",
    state: "informational",
    unkept:
      turns.unkept === null
        ? null
        : { count: turns.unkept.count, largestBytes: turns.unkept.largestBytes },
    unassessed:
      turns.unassessed === null
        ? null
        : { count: turns.unassessed.count, largestBytes: turns.unassessed.largestBytes },
    since: [turns.unkept?.since, turns.unassessed?.since]
      .filter((at): at is string => at !== undefined)
      .sort()[0]!,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction: sentences.join(" "),
  };
}

export function ownerTurnsTooLongDescription(item: OwnerTurnsTooLongAttentionItemV1): string {
  const parts = [
    ...(item.unkept === null
      ? []
      : [`${item.unkept.count} not kept (longest ${kibibytes(item.unkept.largestBytes)})`]),
    ...(item.unassessed === null
      ? []
      : [
          `${item.unassessed.count} kept, not assessed (longest ${kibibytes(item.unassessed.largestBytes)})`,
        ]),
  ];
  return `${parts.join(", ")} · since ${item.since}`;
}
