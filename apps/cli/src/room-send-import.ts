// Work that a CLI before ADR-0698 recorded in `room-sends.json`. That CLI deletes waiting work, so
// what it recorded is copied into the store and then removed there. Its file stays, because an old
// core or an old `lervo workspace send` may still use it during an upgrade.
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";

import { writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { withPrivateFileLock } from "./private-file-lock.js";
import { keepUnreadableRouting } from "./room-routing-unreadable.js";
import { readSendFile } from "./room-send-file.js";
import { readSend, type PendingSend, type SendIndex } from "./room-send-types.js";

const FILE_BYTES = 4 * 1024 * 1024;
const HOUR_MS = 60 * 60 * 1000;
const SEND_ID = /^snd_[a-f0-9]{24}$/u;
/** The sender an old file names for the owner's own turns. */
const OWNER_TURN = "owner";

/** The older CLI's file beside the store. */
export const olderSendsPath = (directory: string): string =>
  resolve(dirname(directory), "room-sends.json");

/** What an older file held, copied before it is removed there. */
export interface OlderSends {
  readonly sends: readonly PendingSend[];
  readonly places: SendIndex["places"];
  /** Removes what was copied from the older file, once the copies are written. */
  readonly done: () => Promise<void>;
}

/** The store's one way in from outside. */
export interface ImportSends {
  /** Whether the older file holds anything; it changes nothing. */
  readonly waits: () => Promise<boolean>;
  readonly take: (nowMs: number, known: ReadonlySet<string>) => Promise<OlderSends | null>;
}

/** A number for a file's content, so one file is kept aside once however often it is met. */
const contentNumber = (value: unknown): number =>
  Number.parseInt(
    createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12),
    16,
  );

const listed = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const same = (value: unknown): string => JSON.stringify(value);

/** Takes the work in the older file beside `directory`. A failed read leaves it for later. */
export function importOlderSends(directory: string): ImportSends {
  const path = olderSendsPath(directory);
  const read = async () => {
    const file = await readSendFile(path, FILE_BYTES).catch(() => null);
    if (file === null || file.status === "absent") return null;
    if (file.status === "wrong") return file;
    const value = file.value as { sends?: unknown; sent?: unknown } | null;
    return { status: "read" as const, sends: listed(value?.sends), sent: listed(value?.sent) };
  };
  return {
    waits: async () => {
      const file = await read();
      if (file === null) return false;
      return file.status === "wrong" || file.sends.length > 0 || file.sent.length > 0;
    },
    take: async (nowMs, known) => {
      const file = await read();
      if (file === null) return null;
      if (file.status === "wrong") {
        await withPrivateFileLock(path, () => keepUnreadableRouting(path, nowMs));
        return null;
      }
      const { sends, sent } = file;
      if (sends.length === 0 && sent.length === 0) return null;
      const good = (value: unknown): PendingSend | null => {
        const send = readSend(value);
        return send !== null && SEND_ID.test(send.sendId) ? send : null;
      };
      const copied = sends.flatMap((value) => good(value) ?? []);
      const taken = new Set([...sends, ...sent].map(same));
      return {
        sends: copied.filter((send) => !known.has(send.sendId)),
        places: sent.flatMap((value) => {
          const place = value as { agentId?: unknown; at?: unknown } | null;
          const { agentId, at } = place ?? {};
          if (typeof agentId !== "string" || typeof at !== "string") return [];
          if (agentId === OWNER_TURN || !(nowMs - Date.parse(at) < HOUR_MS)) return [];
          return [{ sentBy: agentId, at }];
        }),
        done: () =>
          withPrivateFileLock(path, async () => {
            // A malformed entry keeps a copy of the file aside, and the others go on.
            if (copied.length < sends.length)
              await writePrivateJsonFile(`${path}.unreadable.${contentNumber({ sends, sent })}`, {
                sends,
                sent,
              });
            // What an old CLI added since, work or places, stays for the next time.
            const now = await read();
            const left = (values: readonly unknown[]) =>
              values.filter((value) => !taken.has(same(value)));
            if (now?.status === "read")
              await writePrivateJsonFile(path, {
                schemaVersion: 1,
                sends: left(now.sends),
                sent: left(now.sent),
              });
          }),
      };
    },
  };
}
