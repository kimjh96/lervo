import { useRoomStore } from "./room-store";
import { FIRST_MESSAGE_ID } from "./stand-in";
import { useConversationStore } from "./store";

type Conversation = Pick<
  ReturnType<typeof useConversationStore.getState>,
  "sessionId" | "window" | "error"
>;

/**
 * Whether the conversation still waits for its lead session's rows. The stand-in of work just sent
 * is already what it shows, and an open that failed waits for nothing.
 */
export function waitsForLead({ sessionId, window, error }: Conversation): boolean {
  return sessionId === null && error === null && window.items[0]?.itemId !== FIRST_MESSAGE_ID;
}

/**
 * Whether the conversation still opens: its lead's rows, or those of the agents that had joined it
 * when it opened, are not read yet. Until then it shows none of them, so its first paint is final
 * (ADE motion, rule 5), and what a session says meanwhile is part of what opens, not an arrival.
 */
export function stillOpens(): boolean {
  return waitsForLead(useConversationStore.getState()) || useRoomStore.getState().opening.size > 0;
}

/** `stillOpens` for the view. */
export function useStillOpens(): boolean {
  const waits = useConversationStore(waitsForLead);
  const joining = useRoomStore((store) => store.opening.size > 0);
  return waits || joining;
}
