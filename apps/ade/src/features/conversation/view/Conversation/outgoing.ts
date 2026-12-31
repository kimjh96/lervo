// The replies on their way as the conversation shows them (ADE design patterns, "Sending").
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";

import { outgoingRows } from "../../model/outgoing-rows";
import { NOTHING_SENT } from "../../model/outbox-state";
import type { OutgoingReply } from "../../model/outgoing-reply";
import type { ReplyOutbox } from "../../model/reply-outbox";
import type { RoomView } from "../../model/room";
import { goesToLead } from "../../model/room-mention-check";
import { type QueuedSince, queuedReplies } from "../../model/turns";

/**
 * The conversation's window with the replies on their way at its end, each until the session's own
 * copy takes its row (`sentRows`). One sent before a message whose copy came is in the window
 * already, over that message (`standing`). They show only once the conversation opened and where its window
 * reaches the live end, so nothing lands under a reply that history belongs above.
 */
export function useOutgoing(
  outbox: ReplyOutbox | undefined,
  room: Pick<RoomView, "window" | "lanes" | "copies" | "sentRows" | "landed" | "standing"> & {
    /** The replies on their way that are not history yet (`passedReplies`). */
    readonly inReach: readonly OutgoingReply[];
  },
  queuedSince: QueuedSince,
  /** Whether the conversation still opens, and so shows no row yet. */
  opening: boolean,
) {
  const { replies } = useStore(outbox?.store ?? NOTHING_SENT);
  const { window, lanes, copies, sentRows, landed: found, standing, inReach } = room;
  useEffect(() => outbox?.land(found), [outbox, found]);
  const pending = useMemo(
    () => (!opening && !window.hasLater ? outgoingRows(inReach, found) : NO_ROWS),
    [opening, window.hasLater, inReach, found],
  );
  const shown = useMemo(() => {
    const last = pending.filter(({ itemId }) => !standing.has(itemId));
    return last.length === 0 ? window : { ...window, items: [...window.items, ...last] };
  }, [window, pending, standing]);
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
