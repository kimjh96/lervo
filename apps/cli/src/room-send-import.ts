// Work that a CLI before ADR-0698 recorded in `room-sends.json`. That CLI deletes waiting work, so
// what it recorded is copied into the store and then removed there. Its file stays, because an old
// core or an old `lervo workspace send` may still use it during an upgrade.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { withPrivateFileLock } from "./private-file-lock.js";
import { keepUnreadableRouting } from "./room-routing-unreadable.js";
import type { ImportSends } from "./room-send-store.js";
import { readSend } from "./room-send-types.js";

const FILE_BYTES = 4 * 1024 * 1024;
const HOUR_MS = 60 * 60 * 1000;
const SEND_ID = /^snd_[a-f0-9]{24}$/u;
/** The sender an old file names for the owner's own turns. */
const OWNER_TURN = "owner";

/** The older CLI's file beside the store. */
export const olderSendsPath = (directory: string): string =>
  resolve(dirname(directory), "room-sends.json");

interface OlderPlace {
  readonly agentId: string;
  readonly at: string;
}

const isPlace = (value: unknown): value is OlderPlace => {
  const place = value as Partial<OlderPlace> | null;
  return typeof place?.agentId === "string" && typeof place.at === "string";
};

const listed = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Takes the work in the older file beside `directory`; null when it holds none. */
export function importOlderSends(directory: string): ImportSends {
  const path = olderSendsPath(directory);
  return async (nowMs, known) => {
    const seen = await readPrivateJsonFile(path, FILE_BYTES);
    if (seen.status === "absent") return null;
    if (seen.status === "invalid") {
      await withPrivateFileLock(path, () => keepUnreadableRouting(path, nowMs));
      return null;
    }
    const value = seen.value as { sends?: unknown; sent?: unknown } | null;
    const entries = listed(value?.sends);
    const sent = listed(value?.sent).filter(isPlace);
    if (entries.length === 0 && sent.length === 0) return null;
    const read = entries.map(readSend);
    // One malformed entry keeps the whole file aside, and the others go on.
    if (read.some((send) => send === null || !SEND_ID.test(send.sendId)))
      await writePrivateJsonFile(`${path}.unreadable.${nowMs}`, value);
    const sends = read.flatMap((send) =>
      send === null || !SEND_ID.test(send.sendId) || known.has(send.sendId) ? [] : [send],
    );
    const taken = new Set(entries.map((entry) => (entry as { sendId?: unknown } | null)?.sendId));
    return {
      sends,
      places: sent
        .filter((place) => place.agentId !== OWNER_TURN && nowMs - Date.parse(place.at) < HOUR_MS)
        .map((place) => ({ sentBy: place.agentId, at: place.at })),
      done: () =>
        withPrivateFileLock(path, async () => {
          // What an old CLI added since stays for the next time.
          const now = await readPrivateJsonFile(path, FILE_BYTES);
          const left = now.status === "read" ? (now.value as { sends?: unknown }) : {};
          await writePrivateJsonFile(path, {
            schemaVersion: 1,
            sends: listed(left.sends).filter(
              (send) => !taken.has((send as { sendId?: unknown } | null)?.sendId),
            ),
            sent: [],
          });
        }),
    };
  };
}
