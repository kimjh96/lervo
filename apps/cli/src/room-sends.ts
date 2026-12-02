// Recording work one conversation sends to another (ADR-0657, ADR-0698). A limit only holds a
// send; the check and the write happen under the store's one lock.
import { randomUUID } from "node:crypto";

import { CommandFailure } from "./command-error-output.js";
import { importOlderSends } from "./room-send-import.js";
import { added, fits, ownerSpoke } from "./room-send-index.js";
import { changeSends, sendFile } from "./room-send-store.js";
import type { PendingSend, SendHold } from "./room-send-types.js";

export { AGENT_SENDS_PER_HOUR } from "./room-send-index.js";
export { roomSendsDirectory } from "./room-send-store.js";
export type { PendingSend, SendHold, SendRelation } from "./room-send-types.js";

/** A send as it was recorded, and what holds it. */
export type RecordedSend = PendingSend & { readonly held?: SendHold };

/** Records a send. It fails only when the send cannot be stored. */
export async function recordPendingSend(
  directory: string,
  request: Omit<PendingSend, "sendId" | "preparedAt">,
  now = new Date(),
): Promise<RecordedSend> {
  const send: PendingSend = {
    ...request,
    sendId: `snd_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
    preparedAt: now.toISOString(),
  };
  const { bytes } = sendFile(send);
  try {
    return await changeSends(
      directory,
      now.getTime(),
      (before) => {
        if (!fits(before, send.sentBy, bytes))
          throw new CommandFailure(
            "conversation_send_not_stored",
            "Too much of your work is still waiting to be delivered, so this send was not recorded. Send it again once some has gone out.",
          );
        const { index, entry } = added(before, send, bytes, now.getTime());
        return {
          index,
          messages: [send],
          result: entry.hold === undefined ? send : { ...send, held: entry.hold },
        };
      },
      importOlderSends(directory),
    );
  } catch (error) {
    if (error instanceof CommandFailure) throw error;
    throw new CommandFailure(
      "conversation_send_not_stored",
      "Lervo could not write the send to disk, so it was not recorded. Send it again.",
      { cause: error instanceof Error ? error.message : String(error) },
    );
  }
}

/** The owner spoke in `workspaceId`, which ends the loop holds that touch it (ADR-0670). */
export function recordOwnerTurn(
  directory: string,
  workspaceId: string,
  now = new Date(),
): Promise<void> {
  return changeSends(
    directory,
    now.getTime(),
    (index) => ({ index: ownerSpoke(index, workspaceId, now.getTime()), result: undefined }),
    importOlderSends(directory),
  );
}
