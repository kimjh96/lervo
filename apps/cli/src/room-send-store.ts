// The files of sent work (ADR-0698): `room-sends/` beside the hosted launch records, owner-only.
// Each message is a file of its own, written before the index and removed after it, so a crash
// never loses one. Everything that changes the store does so under its lock.
import { lstat, readdir, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { writePrivateJsonFile, writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import { keepUnreadableRouting } from "./room-routing-unreadable.js";
import { readSendFile } from "./room-send-file.js";
import type { ImportSends } from "./room-send-import.js";
import { pruned } from "./room-send-index.js";
import {
  EMPTY_INDEX,
  type PendingSend,
  readIndex,
  readSend,
  type SendEntry,
  type SendIndex,
} from "./room-send-types.js";

const INDEX_BYTES = 16 * 1024 * 1024;
/** A message is at most 256 KiB of text; JSON can make each character six bytes. */
const FILE_BYTES = 4 * 1024 * 1024;
const SEND_FILE = /^(snd_[a-f0-9]{24})\.json$/u;
const BATCH_FILE = /^(dsn_[a-f0-9]{24})\.batch$/u;

/** Where sent work waits: beside the hosted launch records. */
export function roomSendsDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "room-sends");
}

export const sendIndexPath = (directory: string): string => resolve(directory, "index.json");
const sendPath = (directory: string, sendId: string): string =>
  resolve(directory, `${sendId}.json`);
const batchPath = (directory: string, deliveryId: string): string =>
  resolve(directory, `${deliveryId}.batch`);

/** The message as its file holds it, and that file's size. */
export function sendFile(send: PendingSend): { content: string; bytes: number } {
  const content = `${JSON.stringify(send)}\n`;
  return { content, bytes: Buffer.byteLength(content) };
}

/** A change to the store: the index as it becomes, and the files the change writes and removes. */
export interface SendChange<T> {
  readonly index: SendIndex;
  readonly result: T;
  /** Written before the index. */
  readonly messages?: readonly PendingSend[];
  readonly batches?: readonly { readonly deliveryId: string; readonly text: string }[];
  /** Removed after the index. */
  readonly goneSends?: readonly string[];
  readonly goneBatches?: readonly string[];
  /** Messages whose files cannot be read, kept under another name. */
  readonly setAside?: readonly string[];
}

/**
 * The messages and batches a change may read. Null is wrong content or no file; a failed read
 * rejects.
 */
export interface SendFiles {
  readonly message: (sendId: string) => Promise<PendingSend | null>;
  readonly batch: (deliveryId: string) => Promise<string | null>;
}

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
  );

/**
 * The index, set aside when its content is wrong. It is only ever replaced once the wrong one
 * stands under another name. A failed read rejects, so nothing changes and the next try may work.
 */
async function openIndex(directory: string, nowMs: number): Promise<SendIndex> {
  const path = sendIndexPath(directory);
  const file = await readSendFile(path, INDEX_BYTES);
  if (file.status === "absent") return EMPTY_INDEX;
  const index = file.status === "read" ? readIndex(file.value) : null;
  if (index !== null) return index;
  await keepUnreadableRouting(path, nowMs);
  if (await exists(path))
    throw new CommandFailure(
      "conversation_sends_unreadable",
      `Lervo cannot read ${path}, and cannot set it aside. Nothing was written.`,
    );
  return EMPTY_INDEX;
}

const queued = (send: PendingSend, bytes: number): SendEntry => ({
  sendId: send.sendId,
  workspaceId: send.workspaceId,
  sentBy: send.sentBy,
  ...(send.source === undefined ? {} : { source: send.source }),
  ...(send.from === undefined ? {} : { selfFrom: send.from.workspaceId }),
  preparedAt: send.preparedAt,
  bytes,
  state: "queued",
});

/**
 * The index and the files brought together, as after a crash: a message without an entry waits
 * again, a message that was received is removed, and an entry without its message is dropped. A
 * message that cannot be read is set aside under its own name.
 */
async function reconciled(directory: string, index: SendIndex): Promise<SendIndex> {
  const names = await readdir(directory);
  const ids = new Set(names.flatMap((name) => SEND_FILE.exec(name)?.[1] ?? []));
  const entries: SendEntry[] = index.entries.filter((entry) => ids.has(entry.sendId));
  const known = new Set(index.entries.map((entry) => entry.sendId));
  const received = new Set(index.received);
  for (const sendId of ids) {
    if (known.has(sendId)) continue;
    const path = sendPath(directory, sendId);
    if (received.has(sendId)) {
      await rm(path, { force: true });
      continue;
    }
    // A failed read leaves the message as it is; the next change looks at it again.
    const file = await readSendFile(path, FILE_BYTES).catch(() => null);
    if (file === null || file.status === "absent") continue;
    const send = file.status === "read" ? readSend(file.value) : null;
    if (send === null || send.sendId !== sendId) await rename(path, `${path}.unreadable`);
    else entries.push(queued(send, sendFile(send).bytes));
  }
  const kept = new Set(entries.map((entry) => entry.sendId));
  const batches = index.batches.filter((batch) => batch.members.every((id) => kept.has(id)));
  const deliveries = new Set(batches.map((batch) => batch.deliveryId));
  for (const name of names) {
    const deliveryId = BATCH_FILE.exec(name)?.[1];
    if (deliveryId !== undefined && !deliveries.has(deliveryId))
      await rm(resolve(directory, name), { force: true });
  }
  const batched = new Set(batches.flatMap((batch) => batch.members));
  return {
    ...index,
    batches,
    entries: entries.map((entry) =>
      entry.state === "offered" && !batched.has(entry.sendId)
        ? { ...entry, state: "ready" as const }
        : entry,
    ),
  };
}

/** Changes the store under its lock. A change that answers the same index writes nothing. */
export function changeSends<T>(
  directory: string,
  nowMs: number,
  change: (index: SendIndex, files: SendFiles) => SendChange<T> | Promise<SendChange<T>>,
  imports?: ImportSends,
): Promise<T> {
  return withPrivateFileLock(sendIndexPath(directory), async () => {
    const opened = await openIndex(directory, nowMs);
    let index = await reconciled(directory, opened);
    const older = await imports?.take(
      nowMs,
      new Set([...index.entries.map((entry) => entry.sendId), ...index.received]),
    );
    if (older !== null && older !== undefined) {
      for (const send of older.sends)
        await writePrivateTextFile(sendPath(directory, send.sendId), sendFile(send).content);
      index = {
        ...index,
        entries: [
          ...index.entries,
          ...older.sends.map((send) => queued(send, sendFile(send).bytes)),
        ],
        places: [
          ...index.places,
          ...older.places.filter(
            (place) =>
              !index.places.some((known) => known.sentBy === place.sentBy && known.at === place.at),
          ),
        ],
      };
    }
    index = pruned(index, nowMs);
    const changed = await change(index, {
      message: async (sendId) => {
        const file = await readSendFile(sendPath(directory, sendId), FILE_BYTES);
        return file.status === "read" ? readSend(file.value) : null;
      },
      batch: async (deliveryId) => {
        const file = await readSendFile(batchPath(directory, deliveryId), FILE_BYTES);
        const text = file.status === "read" ? (file.value as { text?: unknown }).text : undefined;
        return typeof text === "string" ? text : null;
      },
    });
    for (const send of changed.messages ?? [])
      await writePrivateTextFile(sendPath(directory, send.sendId), sendFile(send).content);
    for (const batch of changed.batches ?? [])
      await writePrivateJsonFile(batchPath(directory, batch.deliveryId), { text: batch.text });
    if (JSON.stringify(changed.index) !== JSON.stringify(opened))
      await writePrivateJsonFile(sendIndexPath(directory), { schemaVersion: 2, ...changed.index });
    // The index is written, so the change stands whatever follows. What is left over is copied or
    // removed again by the next change.
    await older?.done().catch(() => undefined);
    for (const sendId of changed.setAside ?? [])
      await rename(sendPath(directory, sendId), `${sendPath(directory, sendId)}.unreadable`).catch(
        () => undefined,
      );
    for (const sendId of changed.goneSends ?? [])
      await rm(sendPath(directory, sendId), { force: true }).catch(() => undefined);
    for (const deliveryId of changed.goneBatches ?? [])
      await rm(batchPath(directory, deliveryId), { force: true }).catch(() => undefined);
    return changed.result;
  });
}

/** The index as it stands, for a look that changes nothing; null when it cannot be read. */
export async function readSendIndex(directory: string): Promise<SendIndex | null> {
  const file = await readSendFile(sendIndexPath(directory), INDEX_BYTES).catch(() => null);
  if (file === null) return null;
  if (file.status === "absent") return EMPTY_INDEX;
  return file.status === "read" ? readIndex(file.value) : null;
}
