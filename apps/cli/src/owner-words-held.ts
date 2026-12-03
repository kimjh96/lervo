// The owner's words that wait until the app says their agent got them (ADR-0700). Only then are they
// queued for the owner's rules: words no agent got are never queued, so nothing has to be taken out
// while the knowledge cycle reads the queue. Words given up unqueued, past seven days or 64 held, are
// counted for the owner's list, and so are words of a message of which nobody knows whether its
// agent got it. The app may say how a message went before its words are held, as
// when holding them outlasts the app's wait: that word is kept by the number, and the words follow it
// once they are held.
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
  /** When the owner pressed Send; absent on words held before it was kept. */
  readonly saidAt?: string;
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

/** How the app says a message went (`turns.report`). */
export type ReportOutcome = "written" | "returned" | "unknown";

/** What the app said of a message whose words were not held yet. */
interface Settled {
  readonly messageId: string;
  readonly outcome: ReportOutcome;
  readonly at: string;
}
/** Holding outlasts the app's wait by moments; a word older than this finds nothing to settle. */
const SETTLED_FOR_MS = 24 * 60 * 60_000;
const MAX_SETTLED = 256;

interface HeldFile {
  readonly held: HeldOwnerWords[];
  readonly dropped: Readonly<Record<string, Dropped>>;
  readonly settled: readonly Settled[];
}

export function heldOwnerWordsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "owner-words.json");
}

async function read(path: string): Promise<HeldFile> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return { held: [], dropped: {}, settled: [] };
  const value = file.status === "read" ? (file.value as Partial<HeldFile> | null) : null;
  if (!Array.isArray(value?.held)) throw new Error("The owner's held words could not be read.");
  return { held: value.held, dropped: value.dropped ?? {}, settled: value.settled ?? [] };
}

function change<T = void>(
  path: string,
  next: (file: HeldFile) => readonly [HeldFile, T] | HeldFile,
): Promise<T> {
  return withPrivateFileLock(path, async () => {
    const before = await read(path);
    const changed = next(before);
    const [after, result] = Array.isArray(changed) ? changed : [changed, undefined as T];
    if (after !== before) await writePrivateJsonFile(path, { schemaVersion: 1, ...after });
    return result;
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

/**
 * Holds them until the app says how the message went; the oldest go past the bound, counted. Answers
 * what the app said already, if it did: `written`, and the caller queues them; `returned`, and they
 * are not held; `unknown`, and they are not held but counted, as nobody knows whether they taught.
 */
export async function holdOwnerWords(
  path: string,
  words: HeldOwnerWords,
  now: Date,
): Promise<ReportOutcome | null> {
  const since = now.getTime() - HELD_FOR_MS;
  return change(path, (file) => {
    const said = file.settled.find(({ messageId }) => messageId === words.messageId);
    const settled = file.settled.filter((word) => word !== said);
    if (said?.outcome === "returned") return [{ ...file, settled }, said.outcome] as const;
    if (said?.outcome === "unknown")
      return [{ ...file, settled, dropped: counted(file.dropped, [words], now) }, said.outcome];
    const others = file.held.filter(({ messageId }) => messageId !== words.messageId);
    const fresh = others.filter(({ keptAt }) => Date.parse(keptAt) >= since);
    const held = [...fresh, words].slice(-MAX_HELD);
    const gone = others.filter((other) => !held.includes(other));
    return [{ held, dropped: counted(file.dropped, gone, now), settled }, said?.outcome ?? null];
  });
}

/**
 * The app said how a message went. True when its words are held and their agent got them, for the
 * caller to queue; words it did not get are forgotten, and words nobody knows of are counted. Before
 * the words are held, the word is kept by the number for them.
 */
export async function settleHeldOwnerWords(
  path: string,
  messageId: string,
  outcome: ReportOutcome,
  now: Date,
): Promise<boolean> {
  return change(path, (file) => {
    const words = file.held.find((held) => held.messageId === messageId);
    if (words !== undefined) {
      if (outcome === "written") return [file, true] as const;
      const held = file.held.filter((other) => other !== words);
      const dropped = outcome === "unknown" ? counted(file.dropped, [words], now) : file.dropped;
      return [{ ...file, held, dropped }, false] as const;
    }
    const since = now.getTime() - SETTLED_FOR_MS;
    const settled = [
      ...file.settled.filter(
        (word) => word.messageId !== messageId && Date.parse(word.at) >= since,
      ),
      { messageId, outcome, at: now.toISOString() },
    ].slice(-MAX_SETTLED);
    return [{ ...file, settled }, false] as const;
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

/** Takes them out; `lost` counts them for the owner's list, as words that taught no rule. */
export async function forgetOwnerWords(
  path: string,
  messageId: string,
  lost?: Date,
): Promise<void> {
  await change(path, (file) => {
    const words = file.held.find((held) => held.messageId === messageId);
    if (words === undefined) return file;
    const held = file.held.filter((other) => other !== words);
    return { ...file, held, dropped: lost ? counted(file.dropped, [words], lost) : file.dropped };
  });
}
