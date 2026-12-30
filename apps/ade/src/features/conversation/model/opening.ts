import { useRoomStore } from "./room-store";
import { FIRST_MESSAGE_ID } from "./stand-in";
import { useConversationStore } from "./store";

type Conversation = Pick<
  ReturnType<typeof useConversationStore.getState>,
  "sessionId" | "window" | "error"
>;

type Room = ReturnType<typeof useRoomStore.getState>;

/**
 * Whether the conversation shows nothing yet: its lead session's rows are not read. The stand-in of
 * work just sent is already what it shows.
 */
export function showsNothing({ sessionId, window }: Conversation): boolean {
  return sessionId === null && window.items[0]?.itemId !== FIRST_MESSAGE_ID;
}

function opens(conversation: Conversation, waits: boolean): boolean {
  return conversation.error === null && (showsNothing(conversation) || waits);
}

/** Whether what the room opens with is still read: its agents' pages, or their names. */
const roomWaits = ({ opening, naming }: Pick<Room, "opening" | "naming">): boolean =>
  opening.size > 0 || naming;

/**
 * Whether the conversation still opens: its lead's rows, those of the agents that had joined it
 * when it opened, or the names of who speaks in it are not read yet. Until then it shows none of them, so its first paint is final
 * (ADE motion, rule 5), and what a session says meanwhile is part of what opens, not an arrival. An
 * open that failed shows that at once.
 */
export function stillOpens(): boolean {
  return opens(useConversationStore.getState(), roomWaits(useRoomStore.getState()));
}

/** `stillOpens` for the view. */
export function useStillOpens(): boolean {
  const waits = useRoomStore(roomWaits);
  return useConversationStore((store) => opens(store, waits));
}
