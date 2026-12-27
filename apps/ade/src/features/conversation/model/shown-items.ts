// Items the conversation records but does not show (Lervo ADE patterns, "A compaction").
import { ANSWER_HELD, TURN_ENDED, type ConversationItem } from "@lervo/session-host-contract";

/**
 * Codes that show nothing: a record of the core's, one that only takes another line back, the
 * backed names of the agent message before it (rule_5a63f674), which its mentions show, the
 * records a turn named as next steps, which an earlier session host asked for and history keeps
 * (pli_4d6789bf), where a turn ended, where a hook held an answer, and a handoff between
 * conversations, which the @mention in the message that made it shows, and whose delivered message
 * carries its origin (Lervo ADE rooms, "No handoff lines").
 */
const SILENT: ReadonlySet<string> = new Set([
  "context_compacted",
  "turns_waiting_over",
  "work_mentions",
  "work_next",
  TURN_ENDED,
  ANSWER_HELD,
  "work_sent",
  "work_sent_from",
  "reported_to",
  "reported_from",
  "answered_to",
  "answered_from",
]);

/** Whether `item` marks where the agent stopped. */
export const endsTurn = (item: ConversationItem | undefined): boolean =>
  item?.kind === "lervo_notice" && item.code === TURN_ENDED;
const NONE_OVER: ReadonlySet<string> = new Set();

/**
 * Whether `item` shows nothing in the conversation. A compaction is the core's record, and the
 * working line says "Compacting" while it runs; as a divider it read as a message about the
 * conversation rather than part of it (owner, 2026-12-02). `over` names the notices that say
 * nothing any more (`noticesOver`).
 */
export const showsNothing = (
  item: ConversationItem,
  over: ReadonlySet<string> = NONE_OVER,
): boolean => over.has(item.itemId) || (item.kind === "lervo_notice" && SILENT.has(item.code));

/**
 * Whether `item` is a reply that has no words yet. A provider opens a reply before its first words,
 * and the reply has no row until they come: a row that stood empty had opened its space already, so
 * its first words took their whole height in one frame (pli_e47fb490).
 */
export const unwritten = (item: ConversationItem): boolean =>
  item.kind === "agent_message" && item.text.trim() === "";

/**
 * The kind of the nearest item before `index` that shows, which sets the room above an item: a
 * reply after a run of tools keeps the room it keeps after any run, even with a compaction between
 * them, and a compaction inside a run leaves it one run (Mira, #942).
 */
export function followedKind(
  items: readonly ConversationItem[],
  index: number,
  over: ReadonlySet<string> = NONE_OVER,
): ConversationItem["kind"] | undefined {
  for (let before = index - 1; before >= 0; before -= 1) {
    const item = items[before];
    if (item !== undefined && !showsNothing(item, over)) return item.kind;
  }
  return undefined;
}
