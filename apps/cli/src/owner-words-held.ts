// The owner's words that wait until the app says their agent got them (ADR-0700). Only then are they
// queued for the owner's rules: words no agent got are never queued, so nothing has to be taken out
// while the knowledge cycle reads the queue. Words given up unqueued, past seven days or 64 held, are
// counted for the owner's list.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** Everything the capture queue takes, read when the owner sent them. */
export interface HeldOwnerWords {
  readonly messageId: string;
  readonly repositoryRoot: string;
  readonly provider: "claude" | "codex";
  readonly ownerTurn: string;
  readonly precedingAgentTurn: string | null;
  readonly addressedAgentId: string | null;
  readonly keptAt: string;
}

const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** An app says within moments whether a message reached its agent; older words are given up. */
const HELD_FOR_MS = 7 * 24 * 60 * 60_000;
const MAX_HELD = 64;
/** The owner's list shows how many were given up until a day after the last. */
const DROPPED_SHOWN_MS = 24 * 60 * 60_000;

/** How many words of a repository were given up unqueued, from `since` on. */
export interface DroppedOwnerWords {
  readonly count: number;
  readonly since: string;
}

interface Dropped extends DroppedOwnerWords {
  readonly lastAt: string;
}

interface HeldFile {
  readonly held: HeldOwnerWords[];
  readonly dropped: Readonly<Record<string, Dropped>>;
}

export function heldOwnerWordsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "owner-words.json");
}

async function read(path: string): Promise<HeldFile> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return { held: [], dropped: {} };
  const value = file.status === "read" ? (file.value as Partial<HeldFile> | null) : null;
  if (!Array.isArray(value?.held)) throw new Error("The owner's held words could not be read.");
  return { held: value.held, dropped: value.dropped ?? {} };
}

function change(path: string, next: (file: HeldFile) => HeldFile): Promise<void> {
  return withPrivateFileLock(path, async () => {
    const before = await read(path);
    const after = next(before);
    if (after !== before) await writePrivateJsonFile(path, { schemaVersion: 1, ...after });
  });
}

/** Counts what was given up, so that no word of the owner's leaves without a trace. */
function counted(
  dropped: HeldFile["dropped"],
  gone: readonly HeldOwnerWords[],
  now: Date,
): HeldFile["dropped"] {
  const next = { ...dropped };
  for (const { repositoryRoot } of gone) {
    const last = next[repositoryRoot];
    const fresh = last !== undefined && Date.parse(last.lastAt) >= now.getTime() - DROPPED_SHOWN_MS;
    next[repositoryRoot] = {
      count: (fresh ? last.count : 0) + 1,
      since: fresh ? last.since : now.toISOString(),
      lastAt: now.toISOString(),
    };
  }
  return next;
}

/** Holds them until the app says how the message went; the oldest go past the bound, counted. */
export async function holdOwnerWords(
  path: string,
  words: HeldOwnerWords,
  now: Date,
): Promise<void> {
  const since = now.getTime() - HELD_FOR_MS;
  await change(path, ({ held, dropped }) => {
    const others = held.filter(({ messageId }) => messageId !== words.messageId);
    const fresh = others.filter(({ keptAt }) => Date.parse(keptAt) >= since);
    const kept = [...fresh, words].slice(-MAX_HELD);
    const gone = others.filter((other) => !kept.includes(other));
    return { held: kept, dropped: counted(dropped, gone, now) };
  });
}

/** What the owner's list shows of the words given up in a repository; null when none lately. */
export async function readDroppedOwnerWords(
  repositoryRoot: string,
  now: Date,
  path = heldOwnerWordsPath(),
): Promise<DroppedOwnerWords | null> {
  const dropped = (await read(path)).dropped[repositoryRoot];
  if (dropped === undefined || Date.parse(dropped.lastAt) < now.getTime() - DROPPED_SHOWN_MS)
    return null;
  return { count: dropped.count, since: dropped.since };
}

export async function heldOwnerWordsOf(
  path: string,
  messageId: string,
): Promise<HeldOwnerWords | null> {
  return (await read(path)).held.find((words) => words.messageId === messageId) ?? null;
}

export async function forgetOwnerWords(path: string, messageId: string): Promise<void> {
  await change(path, (file) =>
    file.held.some((words) => words.messageId === messageId)
      ? { ...file, held: file.held.filter((words) => words.messageId !== messageId) }
      : file,
  );
}
