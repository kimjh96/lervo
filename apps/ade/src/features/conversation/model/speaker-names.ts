// The names a conversation opens with (Lervo ADE rooms, "The ADE"). A speaker line shows only once
// the project's list of agents names its agent, and that list can arrive after the conversation's
// pages. The lines then came in all at once and carried every row above them up by their height, in
// one frame, a second after the conversation showed (pli_064d5f30).
import { listSettled, useAgentStore } from "../../agents/model";
import { showsNothing } from "./opening";
import { useRoomStore } from "./room-store";
import { useConversationStore } from "./store";

/** Whether the conversation can name a speaker: agents joined it, or a message crossed into it. */
function namesSpeakers(): boolean {
  const { members, opening } = useRoomStore.getState();
  if (opening.size > 0 || Object.keys(members).length > 0) return true;
  return useConversationStore.getState().window.items.some(({ kind }) => kind === "peer_message");
}

/** Whether the names no longer hold the conversation back. */
function decided(projectId: string): boolean {
  // A list that fails is asked again, and its names count until the last try failed too.
  const list = useAgentStore.getState();
  if (list.projectId === projectId && listSettled(list)) return true;
  const conversation = useConversationStore.getState();
  if (conversation.error !== null) return true;
  return !showsNothing(conversation) && !namesSpeakers();
}

/**
 * Counts the agent list of `projectId` among what the conversation opens with, until it answers or
 * the conversation turns out to name no one. One that shows its rows already goes on showing them.
 * Returns how to stop, as when the conversation closes.
 */
export function openWithNames(projectId: string): () => void {
  if (decided(projectId) || !showsNothing(useConversationStore.getState())) return () => undefined;
  const watching: (() => void)[] = [];
  const stop = (): void => {
    for (const unwatch of watching.splice(0)) unwatch();
    if (useRoomStore.getState().naming) useRoomStore.setState({ naming: false });
  };
  const look = (): void => {
    if (watching.length > 0 && decided(projectId)) stop();
  };
  useRoomStore.setState({ naming: true });
  watching.push(
    useAgentStore.subscribe(look),
    useConversationStore.subscribe(look),
    useRoomStore.subscribe(look),
  );
  return stop;
}
