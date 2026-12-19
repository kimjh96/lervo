// ADR-0850: the runs of an installed release recorded as evidence for one piece of work. One file
// per work item under the main checkout's Lervo state, which every linked worktree shares; each run
// is one appended line, owner-only. A file past its bound keeps only its latest runs, and creating a
// file removes the files no run was added to within the retention, so the store stays bounded.
import { appendFile, chmod, lstat, readdir, readFile, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { ensurePrivateDirectory, writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import { ITEM_ID } from "./work-command-arguments.js";

export const WORK_INSTALLED_RUNS_DIRECTORY = ".lervo/state/work/installed-runs";
/** Days a work item's runs are kept after its last run: a review can come long after the work. */
export const WORK_INSTALLED_RUN_RETENTION_DAYS = 90;
/** A file past this many bytes keeps only its latest runs. */
const MAXIMUM_ITEM_BYTES = 64 * 1024;
/** The runs a file over its bound keeps. */
const KEPT_RUNS = 50;
/** A file past this many bytes was not written by this store, and is read as unreadable. */
const MAXIMUM_READ_BYTES = 2 * MAXIMUM_ITEM_BYTES;
const ITEM_FILE = /^pli_[a-f0-9]{24}\.jsonl$/u;
/** A role check's ID, as the role evaluation schema bounds it. */
const CHECK_ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One run of the installed CLI. It keeps the leading command words and a digest of the whole
 * argument list, never the arguments, whose values may be private; and no output.
 */
export interface InstalledRun {
  at: string;
  itemId: string;
  /** The `installed_app` check of the worker's role the run is evidence for. */
  checkId: string;
  agentId: string;
  product: "cli";
  version: string;
  tag: string;
  /** The full commit the installed release was built from. */
  revision: string;
  /** Up to three leading lowercase words of the arguments, such as `knowledge query`. */
  command: string[];
  /** sha256 of the JSON argument list. */
  argumentsDigest: string;
  /** The exit code, or null when a signal ended the run. */
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
}

/** What one item's file holds that reads, and how many lines did not read. */
export interface InstalledRuns {
  readonly runs: readonly InstalledRun[];
  readonly skipped: number;
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function runOf(value: unknown, itemId: string): InstalledRun | null {
  const entry = value as Record<string, unknown> | null;
  if (
    !isText(entry?.at) ||
    !Number.isFinite(Date.parse(entry.at)) ||
    entry.itemId !== itemId ||
    typeof entry.checkId !== "string" ||
    !CHECK_ID.test(entry.checkId) ||
    !isText(entry.agentId) ||
    entry.product !== "cli" ||
    !isText(entry.version) ||
    entry.tag !== `v${entry.version}` ||
    typeof entry.revision !== "string" ||
    !/^[0-9a-f]{40}$/u.test(entry.revision) ||
    !Array.isArray(entry.command) ||
    !entry.command.every(isText) ||
    !isText(entry.argumentsDigest) ||
    (entry.exitCode !== null && !Number.isInteger(entry.exitCode)) ||
    (entry.signal !== null && !isText(entry.signal)) ||
    typeof entry.durationMs !== "number"
  )
    return null;
  return entry as unknown as InstalledRun;
}

function fileOf(root: string, itemId: string): string {
  if (!ITEM_ID.test(itemId)) throw new Error(`"${itemId}" is not the ID of work.`);
  return resolve(root, WORK_INSTALLED_RUNS_DIRECTORY, `${itemId}.jsonl`);
}

/** Removes the item files no run was added to within the retention, keeping any other file. */
async function prune(directory: string, now: number): Promise<void> {
  const oldest = now - WORK_INSTALLED_RUN_RETENTION_DAYS * DAY_MS;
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
 * Appends one run to its item's file. Creating the file prunes the expired ones; a file past its
 * bound is rewritten with its latest runs, so a run appended by another writer in that instant can
 * be dropped, never a line split.
 */
export async function recordInstalledRun(root: string, run: InstalledRun): Promise<void> {
  const file = fileOf(root, run.itemId);
  const directory = resolve(root, WORK_INSTALLED_RUNS_DIRECTORY);
  await ensurePrivateDirectory(directory);
  const existed = await lstat(file).then(
    (entry) => {
      if (!entry.isFile())
        throw Object.assign(new Error("An installed run file is not a file."), {
          code: "private_state_file_invalid",
        });
      return true;
    },
    () => false,
  );
  await appendFile(file, `${JSON.stringify(run)}\n`, { mode: 0o600 });
  if (!existed) {
    await chmod(file, 0o600);
    await prune(directory, Date.parse(run.at));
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
export async function readInstalledRuns(root: string, itemId: string): Promise<InstalledRuns> {
  const file = fileOf(root, itemId);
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
  const runs: InstalledRun[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    let run: InstalledRun | null;
    try {
      run = runOf(JSON.parse(line), itemId);
    } catch {
      run = null;
    }
    if (run === null) skipped += 1;
    else runs.push(run);
  }
  return { runs, skipped };
}
