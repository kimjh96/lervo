// The words exchanged on each piece of work (ADR-0726 decision 1): what an agent said when its
// turn asked, answered, found a problem, sent back, or handed work over, kept with the record and
// its revision. The work room hands exactly these words to the receiver; this keeps them past the
// core's memory so a compacted or new session sees what was asked and answered, not only that it
// happened. Private host state beside the launch records, never the repository or the ledger,
// which holds no words (ADR-0700).
import { rmSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { WorkCause } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { PersistWords } from "./work-room-words.js";

/** The newest exchanges a record keeps; an older one leaves the state. */
export const KEPT_EXCHANGES = 8;
/** The most characters of one exchange's words. */
export const EXCHANGE_CHARACTERS = 8_000;
/** A record's words that no exchange touched for this long are removed when the core starts. */
const WORDS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** The most bytes a record's file holds: what `readWorkWords` reads, and what a write keeps to. */
export const WORDS_FILE_BYTES = 128 * 1024;

export interface WorkExchange {
  readonly revision: number;
  /** The record's change these words went with, such as `answered` or `problem`. */
  readonly cause: WorkCause | null;
  readonly by: { readonly agentId: string; readonly workspaceId: string };
  readonly at: string;
  readonly text: string;
  /**
   * The reason a `done --problem` gave for this record (pli_58e7f215): the verdict's own words,
   * which the call to the record's worker carries apart from the turn's words.
   */
  readonly reason?: true;
  /**
   * The words of `return --answer` for this record (pli_d1c21572): the answer itself, kept with the
   * move that answered, which its asker reads with the record at once.
   */
  readonly answer?: true;
  /**
   * The words of `ask --question` for this record (pli_eb6c143a): the question itself, kept with
   * the move that asked, which the asked agent reads with the record at once.
   */
  readonly question?: true;
  /**
   * The words of `--message` for this record (pli_50ee5baf): what the change says to the agent it
   * calls, kept with the move that called it, so the call never waits for the turn that made it.
   */
  readonly message?: true;
  /**
   * The conversation the words were written in, when it closed and its open work went on above
   * (ADR-0879): its title, and the branch its agent worked on. The words are then the only copy
   * Lervo reads, since a session's transcript cannot be read once its worktree is gone.
   */
  readonly closed?: { readonly title: string; readonly branch: string };
}

/** The folder of the kept words, in this host's Lervo state. */
const WORDS_FOLDER = "work-words";
/** Beside that folder, one name per project: what its changes lock while one of them is written. */
const MOVES_PREFIX = `${WORDS_FOLDER}-moves-`;

function besideLaunchRecords(name: string, environment: NodeJS.ProcessEnv): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), name);
}

export function workWordsDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return besideLaunchRecords(WORDS_FOLDER, environment);
}

export function workMovesPath(projectId: string, environment: NodeJS.ProcessEnv): string {
  return besideLaunchRecords(`${MOVES_PREFIX}${projectId}`, environment);
}

function wordsPath(directory: string, itemId: string): string | null {
  return /^pli_[0-9a-f]{24}$/u.test(itemId) ? resolve(directory, `${itemId}.json`) : null;
}

/** Whether the words came with the command that made the change, and not from its turn's end. */
export const isOwnWords = ({ reason, answer, question, message }: WorkExchange): boolean =>
  reason === true || answer === true || question === true || message === true;

function exchangesOf(value: unknown): WorkExchange[] {
  const entries = (value as { exchanges?: unknown } | null)?.exchanges;
  if (!Array.isArray(entries)) return [];
  return entries.filter(
    (entry): entry is WorkExchange =>
      typeof entry === "object" &&
      entry !== null &&
      Number.isInteger((entry as WorkExchange).revision) &&
      typeof (entry as WorkExchange).text === "string" &&
      typeof (entry as WorkExchange).at === "string" &&
      typeof (entry as WorkExchange).by?.agentId === "string",
  );
}

/** The same exchange kept again: one agent, one revision, and one kind of own words, or a turn's words. */
const sameExchange = (one: WorkExchange, other: WorkExchange): boolean =>
  one.revision === other.revision &&
  one.by.agentId === other.by.agentId &&
  one.reason === other.reason &&
  one.answer === other.answer &&
  one.question === other.question &&
  one.message === other.message;

/** A record's file as it is written, the one form whose size a write measures. */
export function wordsFile(itemId: string, exchanges: readonly WorkExchange[]): string {
  return `${JSON.stringify({ schemaVersion: 1, itemId, exchanges }, null, 2)}\n`;
}

/** The record's kept exchanges, oldest first; none when it has none or they cannot be read. */
export async function readWorkWords(
  itemId: string,
  directory: string = workWordsDirectory(),
): Promise<WorkExchange[]> {
  const path = wordsPath(directory, itemId);
  if (path === null) return [];
  const read = await readPrivateJsonFile(path, WORDS_FILE_BYTES);
  return read.status === "read" ? exchangesOf(read.value) : [];
}

/**
 * Drops the oldest exchange that may leave. The newest question may still be open, and its reader
 * has these words only, so it stays with the exchange just kept. False when nothing may leave.
 */
function dropOldest(exchanges: WorkExchange[]): boolean {
  const question = exchanges.findLastIndex((exchange) => exchange.question === true);
  const oldest = exchanges.findIndex(
    (_, index) => index !== question && index < exchanges.length - 1,
  );
  if (oldest === -1) return false;
  exchanges.splice(oldest, 1);
  return true;
}

/**
 * Rewrites these records' files while no other process rewrites any: commands and the core's turn
 * ends keep words of the same record, and a file read before another's write loses what it wrote.
 */
async function oneWriter(
  directory: string,
  itemIds: ReadonlySet<string>,
  rewrite: (itemId: string) => Promise<void>,
): Promise<void> {
  if (itemIds.size === 0) return;
  await withPrivateFileLock(directory, async () => {
    for (const itemId of itemIds) await rewrite(itemId);
  });
}

/**
 * Keeps one exchange's words with each of these records. The same agent's words at the same
 * revision are kept once, and a verdict's reason beside them; only the newest `KEPT_EXCHANGES` stay,
 * the newest question among them.
 * A turn's end waits for this, so it reads and writes these records' files only, never the folder:
 * old ones leave by `removeOldWorkWords`.
 */
export async function keepWorkWords(
  itemIds: Iterable<string>,
  exchange: (itemId: string) => WorkExchange | null,
  directory: string = workWordsDirectory(),
): Promise<void> {
  await oneWriter(directory, new Set(itemIds), async (itemId) => {
    const path = wordsPath(directory, itemId);
    const next = exchange(itemId);
    if (path === null || next === null) return;
    const kept = (await readWorkWords(itemId, directory)).filter(
      (earlier) => !sameExchange(earlier, next),
    );
    const text = [...next.text].slice(0, EXCHANGE_CHARACTERS).join("");
    const exchanges = [...kept, { ...next, text }];
    while (exchanges.length > KEPT_EXCHANGES && dropOldest(exchanges));
    // Long Korean words take three bytes a character: the oldest leave until the file fits what a
    // read accepts, so a full file never reads as empty and loses every exchange (Bora, #1237).
    // The bytes measured are the bytes written.
    let content = wordsFile(itemId, exchanges);
    while (Buffer.byteLength(content) > WORDS_FILE_BYTES && dropOldest(exchanges))
      content = wordsFile(itemId, exchanges);
    await writePrivateTextFile(path, content);
  });
}

/**
 * Takes back the own words `by` kept with these records at `at`, when the move they were kept for
 * was not written after all, or was decided again.
 */
export async function forgetOwnWords(
  itemIds: Iterable<string>,
  { by, at }: Pick<WorkExchange, "by" | "at">,
  directory: string = workWordsDirectory(),
): Promise<void> {
  await oneWriter(directory, new Set(itemIds), async (itemId) => {
    const path = wordsPath(directory, itemId);
    if (path === null) return;
    const all = await readWorkWords(itemId, directory);
    const left = all.filter(
      (exchange) =>
        !isOwnWords(exchange) || exchange.at !== at || exchange.by.agentId !== by.agentId,
    );
    if (left.length < all.length) await writePrivateTextFile(path, wordsFile(itemId, left));
  });
}

/**
 * Removes the words of the records no exchange touched for 30 days, and answers how many. It looks
 * at every file, so nothing that someone waits for runs it (pli_8dca1c5b): with 7,917 files, each
 * looked at in a turn of a busy event loop, a turn's end took up to 41 seconds.
 */
export async function removeOldWorkWords(
  now: number,
  directory: string = workWordsDirectory(),
): Promise<number> {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    // No turn has kept any words on this host yet.
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const old = (found: { readonly mtimeMs: number } | undefined) =>
    found !== undefined && now - found.mtimeMs > WORDS_RETENTION_MS;
  let removed = 0;
  for (const name of names) {
    const path = resolve(directory, name);
    if (!old(await stat(path).catch(() => undefined))) continue;
    // A turn's end may have kept new words since: looked at again and removed with nothing between.
    if (!old(statSync(path, { throwIfNoEntry: false }))) continue;
    rmSync(path, { force: true });
    removed += 1;
  }
  return removed;
}

/** The room's `PersistWords`: each record's revision, last change, and when it changed. */
export function persistWorkWords(directory?: string): PersistWords {
  return async ({ ledger, agent, itemIds, text }) =>
    keepWorkWords(
      itemIds,
      (itemId) => {
        const record = ledger.records.get(itemId);
        if (record === undefined) return null;
        return {
          revision: record.revision,
          cause: ledger.causes.get(itemId) ?? null,
          by: { agentId: agent.agentId, workspaceId: agent.workspaceId },
          at: ledger.changedAt.get(itemId) ?? new Date().toISOString(),
          text,
        };
      },
      directory,
    );
}
