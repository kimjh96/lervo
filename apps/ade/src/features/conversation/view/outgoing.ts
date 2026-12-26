// The replies on their way as the conversation shows them (ADE design patterns, "Sending").
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";

import { arrivedCopies, outgoingRows } from "../model/outgoing-rows";
import { NOTHING_SENT, type ReplyOutbox } from "../model/reply-outbox";
import type { RoomView } from "../model/room";
import { MENTION_SIGN } from "../model/room-mention-check";
import { useConversationStore } from "../model/store";
import { type QueuedSince, queuedReplies } from "../model/turns";

/**
 * The conversation's window with the replies on their way at its end, each until the session's own
 * copy takes its row (`sentRows`). They show only once the conversation opened and where its window
 * reaches the live end, so nothing lands under a reply that history belongs above.
 */
export function useOutgoing(
  outbox: ReplyOutbox | undefined,
  room: Pick<RoomView, "window" | "lanes" | "copies">,
  queuedSince: QueuedSince,
) {
  const { replies, rows } = useStore(outbox?.store ?? NOTHING_SENT);
  const opened = useConversationStore(
    (store) => store.sessionId !== null || store.window.items.length > 0 || store.error !== null,
  );
  const { window, lanes, copies } = room;
  const found = useMemo(
    () => arrivedCopies(window.items, replies, rows),
    [window.items, replies, rows],
  );
  useEffect(() => outbox?.land(found), [outbox, found]);
  const sentRows = useMemo(
    () => (found.size === 0 ? rows : new Map([...rows, ...found])),
    [rows, found],
  );
  const pending = useMemo(
    () => (opened && !window.hasLater ? outgoingRows(replies, found) : NO_ROWS),
    [opened, window.hasLater, replies, found],
  );
  const shown = useMemo(
    () => (pending.length === 0 ? window : { ...window, items: [...window.items, ...pending] }),
    [window, pending],
  );
  // A reply that names nobody goes to the lead, so while the lead's turn runs it waits for the
  // lead's next step from the press on. Whom one with a mention waits for is known once it lands.
  const queued = useMemo(() => {
    const toLead = pending.filter((reply) => !reply.text.includes(MENTION_SIGN));
    return queuedReplies({ lanes: [...lanes, ...toLead], copies }, queuedSince);
  }, [lanes, copies, pending, queuedSince]);
  // One the app held when it ended was sent before, so its row stands there without an arrival.
  const arriving = useMemo(
    () => new Set(replies.filter((reply) => !reply.held).map((reply) => reply.key)),
    [replies],
  );
  return { window: shown, sentRows, queued, arriving };
}

const NO_ROWS: ReturnType<typeof outgoingRows> = [];
