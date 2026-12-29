import type { MessageDescriptor } from "react-intl";

/**
 * A room line that names another conversation, which it opens (Lervo ADE rooms, "How an agent
 * starts a conversation"): the one an agent started from here, the one this was started in, and
 * held work. A handoff between conversations has no line ("No handoff lines").
 */
export const startedMessages: Readonly<Record<string, MessageDescriptor>> = {
  conversation_started: { id: "room.conversationStarted" },
  conversation_started_by: { id: "room.conversationStartedBy" },
  work_held: { id: "room.workHeld" },
};
