// ADR-0928: whether a call was drafted after the agent read the refusal of an earlier one. Calls of
// one model message are drafted together, so the second of them answers nothing. The provider
// writes a call to its transcript shortly after its pre-tool hook starts, so this waits for the
// line a moment, and says "unknown" when it does not come.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import type { DraftRelation } from "@lervo/repository-knowledge-runtime";

/** How long the call's own line is waited for. */
const LINE_WAIT_MS = 300;
const LOOK_EVERY_MS = 20;
/** Where the two calls are looked for: the transcript's last part. */
const TAIL_BYTES = 1024 * 1024;

/** The transcript's last part in lines; the first may be cut, and then does not parse. */
async function lastLines(path: string): Promise<string[]> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const { size } = await handle.stat();
    const tail = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const { bytesRead } = await handle.read(tail, 0, tail.length, size - tail.length);
    return tail.toString("utf8", 0, bytesRead).split("\n");
  } finally {
    await handle.close();
  }
}

/** How the call `own` stands to the refused call `held`, while `waiting` holds. */
export async function draftRelation(
  { transcriptPath, held, own }: { transcriptPath: string; held: string; own: string },
  callMessages: KnowledgeDeliveryReading["callMessages"],
  waiting: () => boolean,
): Promise<DraftRelation> {
  if (callMessages === undefined) return "unknown";
  const until = performance.now() + LINE_WAIT_MS;
  while (waiting()) {
    const messages = callMessages(await lastLines(transcriptPath).catch(() => []));
    const [ownMessage, heldMessage] = [messages.get(own), messages.get(held)];
    // The held call's line comes before this one's, so it is not coming once this one's is there.
    if (ownMessage !== undefined && heldMessage === undefined) return "unknown";
    if (ownMessage !== undefined) return ownMessage === heldMessage ? "together" : "later";
    if (performance.now() + LOOK_EVERY_MS > until) return "unknown";
    await sleep(LOOK_EVERY_MS);
  }
  return "unknown";
}
