// The words a work call carries from the turn that changed its record, read from the session's
// transcript at that change and never from the transcript's start (pli_03e6289a).
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import type { ReadSessionTranscript } from "./room-session-transcript.js";
import { callWords, type Addressed } from "./room-turn.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";

/**
 * The words a call carries from the turn that ran at `sinceMs` ({@link callWords}): its earlier
 * messages that ended an answer or that `addressed` accepts, and the message that ends it, or else
 * the last before the next user message. A turn the owner's words joined may end early this way
 * when its provider does not mark the end. A message the provider worded is not among the words, but
 * it shows that the turn spoke, so the next user message ends the reading behind it too.
 */
async function lastAgentMessage(
  items: AsyncIterable<HostedTranscriptItem>,
  sinceMs: number,
  addressed: Addressed,
): Promise<string | null> {
  let last: string | null = null;
  let spoke = false;
  const said: string[] = [];
  const shown: string[] = [];
  for await (const { content, createdAtMs, endsTurn, endsAnswer, retold } of items) {
    if (createdAtMs < sinceMs) continue;
    if (content.kind === "agent_message") {
      spoke = true;
      if (retold !== true) {
        last = content.text;
        said.push(last);
        if (endsAnswer === true) shown.push(last);
      }
      if (endsTurn === true) break;
    } else if (spoke && content.kind === "user_message") break;
  }
  return callWords({ text: last, said, shown }, addressed);
}

/**
 * Reads a call's words from `transcript`, starting at the change `since` names; a change with no
 * readable time reads nothing.
 */
export function callWordsReader(transcript: ReadSessionTranscript): WorkRoomPorts["lastMessage"] {
  return async (sessionId, since, addressed) => {
    const sinceMs = Date.parse(since);
    if (Number.isNaN(sinceMs)) return null;
    const items = await transcript(sessionId, sinceMs).catch(() => null);
    return items === null ? null : lastAgentMessage(items, sinceMs, addressed).catch(() => null);
  };
}
