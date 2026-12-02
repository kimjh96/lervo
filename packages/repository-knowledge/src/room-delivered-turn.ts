// Telling a message delivered to a conversation from the owner's own turn (ADR-0467).

/**
 * Whether a session's prompt is a message another agent or Lervo sent to its conversation. Every
 * such message starts with the room mark (Lervo ADE rooms, "Routing"); the owner's own turn, even
 * one for an agent the owner mentions, arrives as the owner wrote it. Its words are never the
 * owner's, so no owner rule, plan item, or correction comes from it.
 */
export function roomDeliveredTurn(prompt: string): boolean {
  return prompt.trimStart().startsWith("[Lervo room] ");
}
