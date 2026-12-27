// Lervo notices that say nothing any more, so the conversation stops showing them (turns the core
// starts, "In the session host"): one event shows one line, and a line goes once it is over.
import type { ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";

type Notice = Extract<ConversationItem, { kind: "lervo_notice" }>;

/** Lines that say that a stop is not saved yet; the one that says the most stays. */
const UNSAVED = new Set(["stop_unsaved", "work_stop_unsaved", "stop_unkept"]);
const UNKEPT = "stop_unkept";
/** The line that the agent's next turn waits for the computer's memory. */
const MEMORY_WAIT = "work_waits_for_memory";
/** The core's line that nobody can tell whether a message of the owner's arrived. */
export const UNSURE_MESSAGE = "work_message_unsure";

/** Whether the conversation stops showing `item` once it is over. */
export const goesWhenOver = (item: ConversationItem): boolean =>
  item.kind === "lervo_notice" &&
  (UNSAVED.has(item.code) ||
    item.code === "turns_waiting" ||
    item.code === UNSURE_MESSAGE ||
    item.code === "work_inactive" ||
    item.code === MEMORY_WAIT);

/** What one session's items showed so far. */
interface Lane {
  /** The line that messages wait, until the core answers. */
  waiting: string | null;
  /** The line about the owner's last stop, and its code. */
  stop: { itemId: string; code: string } | null;
  /** The messages nobody can tell about since the owner last wrote, by their numbers. */
  readonly unsure: Map<unknown, string>;
  /** The line that the repository has no work records. */
  inactive: string | null;
  /** The line that the agent's next turn waits for memory, until a turn shows something. */
  memory: string | null;
}

/** The notices of `items` that are over, by item. */
export function noticesOver(items: readonly ConversationItem[]): ReadonlySet<string> {
  const over = new Set<string>();
  const lanes = new Map<string, Lane>();
  for (const item of items) {
    const name = laneOf(item.itemId);
    const lane = lanes.get(name) ?? {
      waiting: null,
      stop: null,
      unsure: new Map<unknown, string>(),
      inactive: null,
      memory: null,
    };
    lanes.set(name, lane);
    if (item.kind === "lervo_notice") follow(lane, item, over);
    else {
      // The core decoded it, so it answers.
      if (lane.waiting !== null) over.add(lane.waiting);
      lane.waiting = null;
      // A turn runs, so none waits to start: what waited goes to the turn that runs.
      if (lane.memory !== null) over.add(lane.memory);
      lane.memory = null;
      if (item.kind !== "user_message") continue;
      lane.stop = null;
      for (const itemId of lane.unsure.values()) over.add(itemId);
      lane.unsure.clear();
    }
  }
  return over;
}

function follow(lane: Lane, item: Notice, over: Set<string>): void {
  const { code, itemId } = item;
  if (code === "turns_waiting" || code === "turns_waiting_over") {
    if (lane.waiting !== null) over.add(lane.waiting);
    lane.waiting = code === "turns_waiting" ? itemId : null;
  } else if (UNSAVED.has(code)) {
    const says = lane.stop;
    if (says !== null && (code !== UNKEPT || says.code === UNKEPT)) over.add(itemId);
    else {
      if (says !== null) over.add(says.itemId);
      lane.stop = { itemId, code };
    }
  } else if (code === UNSURE_MESSAGE) {
    // One line for each message, by its number; a core without numbers names it by its words.
    const { message, text } = item.parameters;
    const key = message ?? `text:${String(text)}`;
    if (lane.unsure.has(key)) over.add(itemId);
    else lane.unsure.set(key, itemId);
  } else if (code === "work_inactive") {
    // Only the newest shows.
    if (lane.inactive !== null) over.add(lane.inactive);
    lane.inactive = itemId;
  } else if (code === MEMORY_WAIT) {
    // The core says it once for each call; the agent has one next turn, so the newest shows.
    if (lane.memory !== null) over.add(lane.memory);
    lane.memory = itemId;
  }
}
