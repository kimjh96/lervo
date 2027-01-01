// The messages the old room rules held (ADR-0700, "Moving old records"). They call nobody: each is
// kept on disk in the order it was sent, with its words as its sender's transcript held them when it
// moved, and shown once, as text, with its reader's next turn. Showing it reads nothing but this file,
// so the prompt hook needs no provider's transcript reader.
import { dirname, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import type { OldRoom } from "./old-room.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { ReadHeldMessage } from "./room-held-text.js";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** One turn shows at most this many, and at most this much of their words. */
const SHOWN_AT_ONCE = 3;
const SHOWN_CHARACTERS = 6_000;

export interface OldRoomMessage {
  readonly id: string;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly from: string;
  readonly role: string;
  readonly sentAt: string;
  /** Finds the words in the sender's transcript; null when the message was already lost. */
  readonly found: { readonly sessionId: string; readonly digest: string } | null;
  /** Its words as they were read when it moved, at most a turn's worth; null when none were. */
  readonly text?: string | null;
  /** More than one: that many were only counted, and their words were not kept. */
  readonly count: number;
  readonly shownAt: string | null;
}

export class OldRoomMessagesUnreadableError extends Error {
  readonly code = "old_messages_unreadable";
  constructor() {
    super("The kept old messages could not be read; none was added or shown.");
    this.name = "OldRoomMessagesUnreadableError";
  }
}

export function oldRoomMessagesPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "old-room-messages.json");
}

async function readKept(path: string): Promise<OldRoomMessage[]> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return [];
  const messages =
    file.status === "read" ? (file.value as { messages?: unknown } | null)?.messages : null;
  if (!Array.isArray(messages)) throw new OldRoomMessagesUnreadableError();
  return messages as OldRoomMessage[];
}

function keptCounted(counted: OldRoom["counted"][number]): OldRoomMessage {
  const { workspaceId, agentId, count, senders, oldestAtMs } = counted;
  return {
    id: `counted/${workspaceId}/${agentId}/${oldestAtMs}`,
    workspaceId,
    agentId,
    from: senders.join(", "),
    role: "",
    sentAt: new Date(oldestAtMs).toISOString(),
    found: null,
    count,
    shownAt: null,
  };
}

function keptHeld(message: OldRoom["held"][number]): OldRoomMessage {
  const { heldFor: held } = message;
  return {
    id: message.deliveryId,
    workspaceId: held.workspaceId,
    agentId: held.agentId,
    from: held.lostFrom ?? message.from,
    role: held.fromRole ?? "Agent",
    sentAt: new Date(held.lostAtMs ?? message.sentAtMs ?? message.atMs).toISOString(),
    found:
      held.digest === undefined || held.fromSessionId === undefined
        ? null
        : { sessionId: held.fromSessionId, digest: held.digest },
    count: 1,
    shownAt: null,
  };
}

/** Its words from its sender's transcript, read once, as it moves; null when they cannot be read. */
async function withWords(message: OldRoomMessage, read: ReadHeldMessage): Promise<OldRoomMessage> {
  const { found } = message;
  const text =
    found === null
      ? null
      : await read(found.sessionId, found.digest, Date.parse(message.sentAt)).catch(() => null);
  // One character more than a turn shows, so that showing it can tell that it was cut.
  return {
    ...message,
    text: text === null ? null : [...text.trim()].slice(0, SHOWN_CHARACTERS + 1).join(""),
  };
}

/** Keeps the held messages that are not kept yet, with their words, in the order they were sent. */
export async function keepOldRoomMessages(
  path: string,
  room: Pick<OldRoom, "held" | "counted">,
  read: ReadHeldMessage,
): Promise<number> {
  const found = [...room.held.map(keptHeld), ...room.counted.map(keptCounted)];
  if (found.length === 0) return 0;
  return withPrivateFileLock(path, async () => {
    const before = await readKept(path);
    const known = new Set(before.map(({ id }) => id));
    const fresh = found.filter(({ id }) => !known.has(id));
    if (fresh.length === 0) return 0;
    const added: OldRoomMessage[] = [];
    for (const message of fresh) added.push(await withWords(message, read));
    const messages = [...before, ...added].toSorted(
      (left, right) => inOneOrder(left.sentAt, right.sentAt) || inOneOrder(left.id, right.id),
    );
    await writePrivateJsonFile(path, { schemaVersion: 1, messages });
    return added.length;
  });
}

export interface ShownOldMessages {
  readonly ids: readonly string[];
  readonly text: string;
}

const minute = (sentAt: string) => `${sentAt.slice(0, 10)} ${sentAt.slice(11, 16)}Z`;

function words(message: OldRoomMessage, text: string | null, room: number): string {
  if (message.count > 1 || message.role === "")
    return `${message.count} more from ${message.from}, since ${minute(message.sentAt)}: their words were not kept. Ask for them if you need them.`;
  const from = `From ${message.from} (${message.role}), sent ${minute(message.sentAt)}:`;
  if (text === null)
    return `${from}\nLervo could not read this message back. Ask ${message.from} for it if you need it.`;
  const all = [...text.trim()];
  return all.length <= room
    ? `${from}\n${all.join("")}`
    : `${from}\n${all.slice(0, room).join("")}…\n(The rest is cut. Ask ${message.from} for it if you need it.)`;
}

/**
 * What an agent's next turn shows of the messages that waited for it, or null when none does. It
 * stays to be shown until {@link oldRoomMessagesShown} says it was.
 */
export async function oldRoomMessagesFor(
  path: string,
  reader: { readonly workspaceId: string; readonly agentId: string },
): Promise<ShownOldMessages | null> {
  const waiting = (await readKept(path)).filter(
    ({ workspaceId, agentId, shownAt }) =>
      workspaceId === reader.workspaceId && agentId === reader.agentId && shownAt === null,
  );
  if (waiting.length === 0) return null;
  const shown: OldRoomMessage[] = [];
  const parts: string[] = [];
  let room = SHOWN_CHARACTERS;
  for (const message of waiting.slice(0, SHOWN_AT_ONCE)) {
    const text = message.text ?? null;
    const length = text === null ? 0 : [...text.trim()].length;
    if (shown.length > 0 && length > room) break;
    parts.push(words(message, text, room));
    shown.push(message);
    room -= Math.min(length, room);
  }
  const rest = waiting.length - shown.length;
  return {
    ids: shown.map(({ id }) => id),
    text: [
      "[Lervo room] Messages that were held before work records. They ask nothing of you by themselves.",
      ...parts,
      ...(rest === 0 ? [] : [`${rest} more come with your next turns.`]),
    ].join("\n\n"),
  };
}

/** Marks messages as shown, so no later turn shows them again. */
export async function oldRoomMessagesShown(
  path: string,
  ids: readonly string[],
  now: string,
): Promise<void> {
  await withPrivateFileLock(path, async () => {
    const messages = (await readKept(path)).map((message) =>
      ids.includes(message.id) ? { ...message, shownAt: message.shownAt ?? now } : message,
    );
    await writePrivateJsonFile(path, { schemaVersion: 1, messages });
  });
}
