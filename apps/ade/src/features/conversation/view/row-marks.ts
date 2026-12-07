// What a conversation row tells its styles about itself, so its room follows what it shows, what it
// follows, and whether its speaker changes there (ADE design patterns, "A run of tool lines").
import type { ConversationItem } from "@lervo/session-host-contract";

import { goesWhenOver } from "../model/notices-over";
import { followedKind, showsNothing } from "../model/shown-items";

/** The data attributes `Conversation.module.css` spaces a row by. */
export interface RowMarks {
  readonly "data-kind": ConversationItem["kind"];
  readonly "data-silent": "true" | undefined;
  readonly "data-ends": "true" | undefined;
  readonly "data-follows": ConversationItem["kind"] | undefined;
  readonly "data-speaks": "true" | undefined;
}

/**
 * The marks of the row of `items[index]`. `speaks` says the speaker changes at it, so it opens a
 * speaker line: only one speaker's consecutive tool lines sit close as a run, and a new speaker
 * keeps the room a run keeps from what follows it, wherever the change lands. On 2026-12-07 two
 * agents' runs back to back sat 16 px apart, half the 32 px every other change of speaker keeps,
 * since a row knew only the kind before it (pli_d9d48b16).
 */
export function rowMarks(
  items: readonly ConversationItem[],
  index: number,
  over: ReadonlySet<string>,
  speaks: boolean,
): RowMarks | undefined {
  const item = items[index];
  if (item === undefined) return undefined;
  return {
    "data-kind": item.kind,
    "data-silent": showsNothing(item, over) ? "true" : undefined,
    "data-ends": goesWhenOver(item) ? "true" : undefined,
    "data-follows": followedKind(items, index, over),
    "data-speaks": speaks ? "true" : undefined,
  };
}
