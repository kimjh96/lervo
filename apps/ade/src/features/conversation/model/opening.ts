import { useRoomStore } from "./room-store";
import { FIRST_MESSAGE_ID } from "./stand-in";
import { useConversationStore } from "./store";

type Conversation = Pick<
  ReturnType<typeof useConversationStore.getState>,
  "sessionId" | "window" | "error"
>;

/**
 * Whether the conversation shows nothing yet: its lead session's rows are not read. The stand-in of
 * work just sent is already what it shows.
 */
export function showsNothing({ sessionId, window }: Conversation): boolean {
  return sessionId === null && window.items[0]?.itemId !== FIRST_MESSAGE_ID;
}

function opens(conversation: Conversation, joining: boolean): boolean {
  return conversation.error === null && (showsNothing(conversation) || joining);
}

/**
 * Whether the conversation still opens: its lead's rows, or those of the agents that had joined it
 * when it opened, are not read yet. Until then it shows none of them, so its first paint is final
 * (ADE motion, rule 5), and what a session says meanwhile is part of what opens, not an arrival. An
 * open that failed shows that at once.
 */
export function stillOpens(): boolean {
  return opens(useConversationStore.getState(), useRoomStore.getState().opening.size > 0);
}

/** `stillOpens` for the view. */
export function useStillOpens(): boolean {
  const joining = useRoomStore((store) => store.opening.size > 0);
  return useConversationStore((store) => opens(store, joining));
}
