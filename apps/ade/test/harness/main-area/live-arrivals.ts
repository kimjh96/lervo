// What comes to the live end of the conversation shown: items from the session host, a message the
// person sends, and the text a reply grows by. It also holds every item the conversation has, as the
// session host's index does, so a jump to the latest reads what came.
import type { ConversationItem } from "@lervo/session-host-contract";
import { useEffect, useState } from "react";

import type { ReadPage } from "../../../src/features/conversation/model/history-reads";
import { appendLive, growLive } from "../../../src/features/conversation/model/live-append";
import { useConversationStore } from "../../../src/features/conversation/model/store";
import { forgetArrivals, withoutArrivals } from "../../../src/features/workspaces/model";
import { PAGE_ITEMS } from "../../../src/features/conversation/model/window";

import { ran, read, words } from "./conversation-items";

/** Every item of the conversation shown, as the session host's index keeps them. */
let index: readonly ConversationItem[] = [];

/** The item that comes to the live end `at`, by its ID. */
const liveItemId = (at: number): string => `live_${at}`;

/** Says which items the conversation shown holds. */
export function indexHolds(items: readonly ConversationItem[]): void {
  index = items;
}

/** Answers the newest page of `index`, the one page a jump reads. */
export const readIndex: ReadPage = () =>
  Promise.resolve({
    kind: "conversation.page",
    requestId: "req_harness",
    sessionId: "ses_harness",
    items: index.slice(-PAGE_ITEMS),
    hasEarlier: index.length > PAGE_ITEMS,
    hasLater: false,
  });

const nothing = () => undefined;

/** Counts a message the person sent, as the reply card does; the conversation goes to its end. */
let countSend: () => void = nothing;
/** What comes right after the conversation asked to go to its end, before it has gone there. */
let sentLands: () => void = nothing;

/** How many messages the person sent, for the conversation the calling workspace shows. */
export function useSends(): number {
  const [sends, setSends] = useState(0);
  useEffect(() => {
    countSend = () => setSends((count) => count + 1);
  }, []);
  // An effect here runs after the conversation's own of the same count.
  useEffect(() => {
    sentLands();
    sentLands = nothing;
  }, [sends]);
  return sends;
}

/** What arrives at the live end: a tool line, one that opens to its command, a whole reply, a message, a reply still growing, or one that has no words yet. */
type Arrival = "tool" | "command" | "reply" | "message" | "growing" | "wordless";

/**
 * Counts `itemIds` as arriving only until their rows have entered, as the app does. Counted for as
 * long as the page stood, a row that mounted again as the reader scrolled arrived again.
 */
function entered(itemIds: readonly string[]): void {
  forgetArrivals(itemIds, (done) =>
    useConversationStore.setState(({ arrived }) => ({ arrived: withoutArrivals(arrived, done) })),
  );
}

/** Appends one item to the conversation, as the session host's live append does. */
function arrive(kind: Arrival, at: number): void {
  const base = { itemId: liveItemId(at), createdAtMs: at };
  const item: ConversationItem =
    kind === "tool" || kind === "command"
      ? {
          ...base,
          kind: "tool_activity",
          state: "complete",
          tool: kind === "tool" ? read(at) : ran(at),
        }
      : kind === "message"
        ? { ...base, kind: "user_message", state: "complete", text: words(at) }
        : {
            ...base,
            kind: "agent_message",
            state: kind === "reply" ? "complete" : "streaming",
            text: kind === "wordless" ? "" : words(at),
          };
  index = [...index, item];
  const { window, arrived } = useConversationStore.getState();
  const next = appendLive(window, arrived, [item]);
  useConversationStore.setState({ window: next.window, arrived: next.arrived });
  entered(next.added);
}

/**
 * Sends a message the person wrote. It arrives once the jump has gone to the end and just before
 * the list hears of that scroll, which the document hears first.
 */
function send(at: number): void {
  document.addEventListener("scroll", () => arrive("message", at), { capture: true, once: true });
  countSend();
}

/** Sends a message that arrives between the jump's start and the commit that goes to the end. */
function sendAtOnce(at: number): void {
  sentLands = () => arrive("message", at);
  countSend();
}

/**
 * Sends the lines written in the message box, as Enter does: the box empties and the message arrives
 * in one frame.
 */
function sendWritten(at: number): void {
  arrive("message", at);
  document.querySelector("form")?.requestSubmit();
}

/** Whether the item sent or appended `at` has come, whatever the conversation shows of it. */
const came = (at: number): boolean => index.some((item) => item.itemId === liveItemId(at));

/** Adds `text` to the growing reply that arrived `at`, as a delta of the session host does. */
function grow(at: number, text = words(at)): void {
  const itemId = liveItemId(at);
  useConversationStore.setState(({ window, arrived, grownAt }) => {
    const next = growLive(window, arrived, new Map([[itemId, text]]), true);
    entered(next.added);
    return {
      window: next.window,
      arrived: next.arrived,
      grownAt: { ...grownAt, [itemId]: performance.now() },
    };
  });
}

/** What a driver does at the live end. */
export const liveArrivals = { arrive, send, sendAtOnce, sendWritten, came, grow };
