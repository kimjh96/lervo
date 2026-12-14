// Agent messages a later copy repeats, so the conversation shows the message once (pli_fa6680b3).
import type { ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";

/** Whether `item` is the session host's mark where a turn ended (#1194). */
const turnEnded = (item: ConversationItem): boolean =>
  item.kind === "lervo_notice" && item.code === "turn_ended";

/**
 * The agent messages that a later message of the same session repeats word for word before the
 * owner writes again, by item. Claude Code's Stop hook may hold a turn's end, as when a mention
 * in prose calls nobody, and the agent then sends the same text again; the owner saw it twice
 * (2026-12-05). The later copy stays, where the turn ended, and the earlier one gives its space
 * back. A message the agent is still writing repeats nothing until it is whole. A session's words
 * start over at its next turn: when the owner writes, when another agent's turn delivers it a
 * message, or at its `turn_ended` mark. A teammate's turns start with a delivered message, and a
 * room shows no copy of the owner's message in a teammate's session (Orin, #1205).
 */
export function repeatedMessages(items: readonly ConversationItem[]): ReadonlySet<string> {
  return readRepeats(items).repeated;
}

/**
 * The agent messages of `items` that a later item could still repeat, so they would give their
 * space back once it lands: the whole messages since their session's words last started over.
 */
export function stillRepeatable(items: readonly ConversationItem[]): ReadonlySet<string> {
  return readRepeats(items).open;
}

/** The repeated messages of `items`, and those a later item could still repeat. */
function readRepeats(items: readonly ConversationItem[]): {
  repeated: ReadonlySet<string>;
  open: ReadonlySet<string>;
} {
  const repeated = new Set<string>();
  const lanes = new Map<string, Map<string, string>>();
  for (const item of items) {
    const lane = laneOf(item.itemId);
    if (item.kind === "user_message") lanes.clear();
    if (item.kind === "peer_message" || turnEnded(item)) lanes.delete(lane);
    if (item.kind !== "agent_message" || item.state !== "complete") continue;
    const said = lanes.get(lane) ?? new Map<string, string>();
    lanes.set(lane, said);
    const text = item.text.trim();
    const earlier = said.get(text);
    if (earlier !== undefined) repeated.add(earlier);
    said.set(text, item.itemId);
  }
  const open = new Set([...lanes.values()].flatMap((said) => [...said.values()]));
  return { repeated, open };
}
