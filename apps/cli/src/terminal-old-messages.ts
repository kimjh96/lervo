// The messages the old room rules held, with their reader's next turn (ADR-0700): the prompt hook
// shows them, whoever started the turn, and marks them once the turn has its context.
import {
  oldRoomMessagesFor,
  oldRoomMessagesPath,
  OldRoomMessagesUnreadableError,
  oldRoomMessagesShown,
  type ShownOldMessages,
} from "./old-room-messages.js";
import { readHeldMessage } from "./room-held-text.js";
import type { SessionAgent } from "./session-agent.js";

export async function promptOldMessages(
  session: SessionAgent | null,
  environment: NodeJS.ProcessEnv,
): Promise<ShownOldMessages | null> {
  if (session === null || session.conversationId === null) return null;
  try {
    return await oldRoomMessagesFor(
      oldRoomMessagesPath(environment),
      { workspaceId: session.conversationId, agentId: session.agentId },
      readHeldMessage,
    );
  } catch (error) {
    if (!(error instanceof OldRoomMessagesUnreadableError)) throw error;
    return { ids: [], text: `${error.message} (${error.code})` };
  }
}

export function promptOldMessagesShown(
  shown: ShownOldMessages | undefined,
  now: string,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  return shown === undefined || shown.ids.length === 0
    ? Promise.resolve()
    : oldRoomMessagesShown(oldRoomMessagesPath(environment), shown.ids, now);
}
