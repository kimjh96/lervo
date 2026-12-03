// The conversation of a session, for the work records (ADR-0700). "No agent's conversation" is only a
// readable answer: what cannot be read may be one, and then a stop or a message must not be dropped.
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  HOSTED_LAUNCH_FILE_BYTES,
  hostedLaunchRecordsPath,
  latestHostedLaunchOfSession,
} from "./hosted-launch-records.js";
import { loadRoomContext } from "./room-context.js";
import type { RoomContext } from "./room-delivery.js";

export class ConversationUnreadableError extends Error {
  readonly code = "conversation_unreadable";

  constructor() {
    super("The conversation of a session could not be read.");
    this.name = "ConversationUnreadableError";
  }
}

/** The session's conversation; null when it has none, and a failure when that cannot be read. */
export async function readWorkContext(sessionId: string): Promise<RoomContext | null> {
  const path = hostedLaunchRecordsPath();
  const file = await readPrivateJsonFile(path, HOSTED_LAUNCH_FILE_BYTES);
  if (file.status === "absent") return null;
  const records =
    file.status === "read" ? (file.value as { records?: unknown } | null)?.records : null;
  if (!Array.isArray(records)) throw new ConversationUnreadableError();
  const context = await loadRoomContext(sessionId);
  if (context !== null) return context;
  const launch = await latestHostedLaunchOfSession(path, sessionId);
  if (launch?.agentId === undefined) return null;
  // Its project is not registered any more, or the list of repositories cannot be read, which throws.
  const registered = await listRegisteredRepositories(defaultRepositoryRegistryPath());
  if (registered.some(({ projectId }) => projectId === launch.projectId))
    throw new ConversationUnreadableError();
  return null;
}
