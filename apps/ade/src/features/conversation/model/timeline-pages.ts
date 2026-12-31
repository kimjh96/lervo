// Reads a conversation of several sessions as one history: at each end it reads the page of the
// session that keeps the timeline from showing more there (`timelineSpan`), and no other, so what is
// read grows with how far the reader goes and not with how many agents joined.
import type { RoomMembers } from "./room-members";
import { useRoomStore } from "./room-store";
import { hasRow } from "./row-begins";
import type { ConversationSource } from "./source";
import { useConversationStore } from "./store";
import { earlierEdge, laterEdge, placesIn, type SessionRead, timelineSpan } from "./timeline-span";

/** What the conversation's list asks of its history. */
export type TimelineReads = Pick<
  ConversationSource,
  "loadEarlier" | "retryEarlier" | "loadLater" | "readerAtLiveEnd" | "showLatest"
>;

/** What the timeline reads of the joined agents' sessions. */
type JoinedReads = Pick<RoomMembers, "pages" | "readerAtLiveEnd">;

/** The reads of a timeline whose joined agents' sessions `joined` answers, once `readWith` says. */
export interface RoomReads extends TimelineReads {
  readWith(joined: () => JoinedReads | null): void;
}

/** A session's read, by its ID, or null for the lead's. */
interface Read extends SessionRead {
  readonly sessionId: string | null;
}

/** Every session the open conversation shows, as far as each is read. */
function sessionsRead(): Read[] {
  const { window } = useConversationStore.getState();
  const members = Object.values(useRoomStore.getState().members);
  return [{ sessionId: null, window }, ...members];
}

/**
 * Whether `sessions` hold an item said in the times `within` accepts that shows in a row of its own.
 * What the team sent each other within the conversation shows in none, and a joined agent's copy of
 * the owner's turn may fold into another (`roomView`).
 */
function brings(sessions: readonly Read[], within: (at: number) => boolean): boolean {
  const span = timelineSpan(sessions);
  return sessions.some(({ sessionId, window: { items } }) => {
    const [start, end] = placesIn(items, span);
    return items.some(
      (item, at) =>
        at >= start &&
        at < end &&
        within(item.createdAtMs) &&
        (item.kind !== "peer_message" || item.origin !== undefined) &&
        (item.kind !== "user_message" || sessionId === null) &&
        hasRow(items, at),
    );
  });
}

/** Whether the session of `edge` holds another item at `place` than it did: its page was read. */
function moved(edge: Read, place: 0 | -1, now: readonly Read[]): boolean {
  const read = now.find(({ sessionId }) => sessionId === edge.sessionId);
  return read?.window.items.at(place)?.itemId !== edge.window.items.at(place)?.itemId;
}

/**
 * The reads of the timeline that `source`, the lead's session, and the joined agents' make up. One request of the list can take several pages: it asks again only once items came, and a
 * page can bring none that show while another session is read less far.
 */
export function timelineReads(source: TimelineReads): RoomReads {
  let room: () => JoinedReads | null = () => null;
  let readingEarlier = false;
  let readingLater = false;
  const earlier = async (again: boolean): Promise<void> => {
    if (readingEarlier) return;
    readingEarlier = true;
    try {
      for (let retry = again; ; retry = false) {
        const sessions = sessionsRead();
        const { from } = timelineSpan(sessions);
        const edge = earlierEdge(sessions);
        if (edge === undefined) return;
        if (edge.sessionId !== null) await room()?.pages.earlier(edge.sessionId, retry);
        else await (retry ? source.retryEarlier() : source.loadEarlier());
        const now = sessionsRead();
        if (!moved(edge, 0, now) || brings(now, (at) => at < from)) return;
      }
    } finally {
      readingEarlier = false;
    }
  };
  const later = async (): Promise<void> => {
    if (readingLater) return;
    readingLater = true;
    try {
      for (;;) {
        const sessions = sessionsRead();
        const { to } = timelineSpan(sessions);
        const edge = laterEdge(sessions);
        if (edge === undefined) return;
        if (edge.sessionId === null) await source.loadLater();
        else await room()?.pages.later(edge.sessionId);
        const now = sessionsRead();
        if (!moved(edge, -1, now) || brings(now, (at) => at > to)) return;
      }
    } finally {
      readingLater = false;
    }
  };
  return {
    readWith: (joined) => {
      room = joined;
    },
    loadEarlier: () => earlier(false),
    retryEarlier: () => earlier(true),
    loadLater: later,
    readerAtLiveEnd: (live) => {
      source.readerAtLiveEnd(live);
      room()?.readerAtLiveEnd(live);
    },
    showLatest: async () => {
      const reached = await Promise.all([source.showLatest(), room()?.pages.latest() ?? true]);
      return reached.every(Boolean);
    },
  };
}
