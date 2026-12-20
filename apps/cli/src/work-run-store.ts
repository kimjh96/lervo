// ADR-0851, ADR-0859: the store of runs recorded as evidence for work, one kind per directory. One
// file per work item under the main checkout's Lervo state, which every linked worktree shares;
// each run is one appended line, owner-only. A file past its bound keeps only its latest runs, and
// creating a file removes the files no run was added to within the retention, so the store stays
// bounded. Each kind says what one of its lines holds; the store only keeps and returns them.
import { createHash } from "node:crypto";
import { appendFile, chmod, lstat, readdir, readFile, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { ensurePrivateDirectory, writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import { ITEM_ID } from "./work-command-arguments.js";

/** Days a work item's runs are kept after its last run: a review can come long after the work. */
export const WORK_RUN_RETENTION_DAYS = 90;
/** A file past this many bytes keeps only its latest runs. */
const MAXIMUM_ITEM_BYTES = 64 * 1024;
/** The runs a file over its bound keeps. */
const KEPT_RUNS = 50;
/** A file past this many bytes was not written by this store, and is read as unreadable. */
const MAXIMUM_READ_BYTES = 2 * MAXIMUM_ITEM_BYTES;
const ITEM_FILE = /^pli_[a-f0-9]{24}\.jsonl$/u;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The command words a run keeps: lowercase words, as `knowledge query`, never a value. */
const COMMAND_WORD = /^[a-z][a-z0-9-]*$/u;
const MAXIMUM_COMMAND_WORDS = 3;

/** A role check's ID, as the role evaluation schema bounds it. */
export const CHECK_ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;
/** A full Git commit. */
export const FULL_COMMIT = /^[0-9a-f]{40}$/u;
export const isText = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

/**
 * The leading lowercase words of a run's arguments, up to three, stopping at the first other one.
 * A run keeps these and `argumentsDigestOf` the whole list, never the arguments, whose values may
 * be private.
 */
export function commandWordsOf(program: readonly string[]): string[] {
  const words: string[] = [];
  for (const word of program) {
    if (words.length === MAXIMUM_COMMAND_WORDS || !COMMAND_WORD.test(word)) break;
    words.push(word);
  }
  return words;
}

/** sha256 of the JSON argument list. */
export function argumentsDigestOf(program: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(program)).digest("hex");
}

/** One kind of run: where its files are, and how one line reads as a run of the item. */
export interface WorkRunKind<Run> {
  /** The directory of its files, relative to the main checkout. */
  readonly directory: string;
  /** The run a parsed line holds for the item, or null when it is not one. */
  parse(value: unknown, itemId: string): Run | null;
}

/** What one item's file holds that reads, and how many lines did not read. */
export interface WorkRuns<Run> {
  readonly runs: readonly Run[];
  readonly skipped: number;
}

function fileOf(root: string, kind: WorkRunKind<unknown>, itemId: string): string {
  if (!ITEM_ID.test(itemId)) throw new Error(`"${itemId}" is not the ID of work.`);
  return resolve(root, kind.directory, `${itemId}.jsonl`);
}

/** Removes the item files no run was added to within the retention, keeping any other file. */
async function prune(directory: string, now: number): Promise<void> {
  const oldest = now - WORK_RUN_RETENTION_DAYS * DAY_MS;
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!ITEM_FILE.test(name)) continue;
    const file = resolve(directory, name);
    const modified = await stat(file).then(
      (entry) => entry.mtimeMs,
      () => null,
    );
    if (modified !== null && modified < oldest) await rm(file, { force: true });
  }
}

/**
 * Appends one run to its item's file. Creating the file prunes the expired ones, as of `at`; a file
 * past its bound is rewritten with its latest runs, so a run appended by another writer in that
 * instant can be dropped, never a line split.
 */
export async function appendWorkRun(
  root: string,
  kind: WorkRunKind<unknown>,
  itemId: string,
  at: string,
  run: object,
): Promise<void> {
  const file = fileOf(root, kind, itemId);
  const directory = resolve(root, kind.directory);
  await ensurePrivateDirectory(directory);
  const existed = await lstat(file).then(
    (entry) => {
      if (!entry.isFile())
        throw Object.assign(new Error(`${file} is not a file.`), {
          code: "private_state_file_invalid",
        });
      return true;
    },
    () => false,
  );
  await appendFile(file, `${JSON.stringify(run)}\n`, { mode: 0o600 });
  if (!existed) {
    await chmod(file, 0o600);
    await prune(directory, Date.parse(at));
    return;
  }
  if ((await stat(file)).size <= MAXIMUM_ITEM_BYTES) return;
  const lines = (await readFile(file, "utf8")).split("\n").filter((line) => line !== "");
  await writePrivateTextFile(file, `${lines.slice(-KEPT_RUNS).join("\n")}\n`);
}

/**
 * The runs recorded for one item, oldest first; none when nothing was recorded. A file that cannot
 * be read whole throws, so a reader never judges on part of it; a line that does not read is
 * skipped and counted.
 */
export async function readWorkRuns<Run>(
  root: string,
  kind: WorkRunKind<Run>,
  itemId: string,
): Promise<WorkRuns<Run>> {
  const file = fileOf(root, kind, itemId);
  let text: string;
  try {
    const entry = await lstat(file);
    if (!entry.isFile() || entry.size > MAXIMUM_READ_BYTES)
      throw new Error(`${file} is not a file of at most ${MAXIMUM_READ_BYTES} bytes.`);
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { runs: [], skipped: 0 };
    throw error;
  }
  const runs: Run[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    let run: Run | null;
    try {
      run = kind.parse(JSON.parse(line), itemId);
    } catch {
      run = null;
    }
    if (run === null) skipped += 1;
    else runs.push(run);
  }
  return { runs, skipped };
}
