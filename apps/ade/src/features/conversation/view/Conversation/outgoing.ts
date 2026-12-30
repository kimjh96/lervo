// The replies on their way as the conversation shows them (ADE design patterns, "Sending").
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";

import { arrivedCopies, outgoingRows, standingRows } from "../../model/outgoing-rows";
import { NOTHING_SENT } from "../../model/outbox-state";
import type { ReplyOutbox } from "../../model/reply-outbox";
import type { RoomView } from "../../model/room";
import { goesToLead } from "../../model/room-mention-check";
import { type QueuedSince, queuedReplies } from "../../model/turns";

/**
 * The conversation's window with the replies on their way at its end, each until the session's own
 * copy takes its row (`sentRows`). They show only once the conversation opened and where its window
 * reaches the live end, so nothing lands under a reply that history belongs above.
 */
export function useOutgoing(
  outbox: ReplyOutbox | undefined,
  room: Pick<RoomView, "window" | "lanes" | "copies">,
  queuedSince: QueuedSince,
  /** Whether the conversation still opens, and so shows no row yet. */
  opening: boolean,
) {
  const { replies, rows: landed } = useStore(outbox?.store ?? NOTHING_SENT);
  const { window, lanes, copies } = room;
  const rows = useMemo(() => standingRows(landed, copies), [landed, copies]);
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
    () => (!opening && !window.hasLater ? outgoingRows(replies, found) : NO_ROWS),
    [opening, window.hasLater, replies, found],
  );
  const shown = useMemo(
    () => (pending.length === 0 ? window : { ...window, items: [...window.items, ...pending] }),
    [window, pending],
  );
  // A reply that names nobody goes to the lead, so while the lead's turn runs it waits for the
  // lead's next step from the press on. Whom one with a mention waits for is known once it lands.
  const queued = useMemo(() => {
    const toLead = pending.filter((reply) => goesToLead(reply.text));
    return queuedReplies({ lanes: [...lanes, ...toLead], copies }, queuedSince);
  }, [lanes, copies, pending, queuedSince]);
  // One sent before the view showed this conversation stands there without an arrival, as history.
  const [before] = useState(() => new Set(replies.map((reply) => reply.key)));
  const arriving = useMemo(
    () => new Set(replies.map((reply) => reply.key).filter((key) => !before.has(key))),
    [replies, before],
  );
  return { window: shown, sentRows, queued, arriving };
}

const NO_ROWS: ReturnType<typeof outgoingRows> = [];
