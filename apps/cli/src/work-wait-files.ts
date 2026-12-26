// What a run wait's runner keeps on this host (ADR-0730): the request it was started with, its own
// process identity, the program's output, and how the program ended. The records hold only IDs and
// times; these files stay under the repository's Lervo state and are never published.
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { localProcessAlive, type LocalProcessIdentity } from "@lervo/project-storage";

import { hostProcessStartedAt } from "./check-slot-host.js";
import { exitPath, readJson, runnerPath, type HandedRunExit } from "./work-wait-run-files.js";

export {
  exitPath,
  outputPath,
  readJson,
  requestPath,
  runnerPath,
  writeJson,
  type HandedRunExit,
  type HandedRunRequest,
  type RunnerHost,
} from "./work-wait-run-files.js";

/** What the core reads of a run wait that holds. */
export interface HandedRunReading {
  readonly exit: HandedRunExit | null;
  /** Whether the runner is alive; null when this host cannot tell. */
  readonly alive: boolean | null;
}

/** How long a wait's files stay after they last changed; a wait lasts 24 hours at most. */
export const HANDED_WAIT_KEPT_DAYS = 7;

const waitsDirectory = (root: string): string =>
  join(resolveProjectPaths(root).state, "work-waits");

/** The directory of one wait: its record and when it began. */
export const handedWaitDirectory = (root: string, itemId: string, since: string): string =>
  join(waitsDirectory(root), `${itemId}-${Date.parse(since)}`);

/**
 * Removes the files of waits that last changed more than {@link HANDED_WAIT_KEPT_DAYS} ago, so they
 * stay bounded. Such a wait ended days before: none lasts more than a day. A miss is left for the
 * next wait to remove.
 */
export async function pruneHandedWaits(root: string, now: Date): Promise<void> {
  const directory = waitsDirectory(root);
  const oldest = now.getTime() - HANDED_WAIT_KEPT_DAYS * 86_400_000;
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names) {
    const path = join(directory, name);
    const changed = await newestChange(path);
    if (changed !== null && changed < oldest)
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** When anything in a wait's directory last changed; null when it cannot be read. */
async function newestChange(path: string): Promise<number | null> {
  try {
    const names = await readdir(path);
    const times = await Promise.all(
      [path, ...names.map((name) => join(path, name))].map(
        async (each) => (await stat(each)).mtimeMs,
      ),
    );
    return Math.max(...times);
  } catch {
    return null;
  }
}

const isExit = (value: HandedRunExit | null): value is HandedRunExit =>
  value !== null &&
  (value.exitCode === null || Number.isInteger(value.exitCode)) &&
  (value.signal === null || typeof value.signal === "string") &&
  typeof value.endedAt === "string" &&
  typeof value.timedOut === "boolean";

interface RunnerRecord {
  readonly identity: LocalProcessIdentity;
  /** When the runner wrote this, just after it started. */
  readonly startedAt?: string;
  /** When the runner's process started, as this host gives it; null when it could not say. */
  readonly processStartedAt?: string | null;
}

/** `ps` gives whole seconds, so a start may read a little later than it was. */
const START_ROUNDING_MS = 2_000;

/**
 * Whether the process that started at `started` is the runner that wrote `runner`. The start the
 * runner kept of itself decides, also after the host's clock was set back. Without one, a process
 * that took the number later started after the file was written.
 */
function startedAsRunner(started: string, runner: RunnerRecord): boolean {
  if (typeof runner.processStartedAt === "string") return started === runner.processStartedAt;
  if (runner.startedAt === undefined) return true;
  return Date.parse(started) <= Date.parse(runner.startedAt) + START_ROUNDING_MS;
}

/**
 * Whether the runner that wrote `runner.json` is alive: its number runs on this boot, and the
 * process of that number started when the runner did, so a reused number reads as gone.
 * False without the file: a wait starts only after its runner wrote it. Null when this host cannot
 * tell.
 */
async function runnerAlive(
  directory: string,
): Promise<{ alive: boolean | null; pid: number | null }> {
  const runner = await readJson<RunnerRecord>(runnerPath(directory));
  if (runner?.identity === undefined) return { alive: false, pid: null };
  const { pid } = runner.identity;
  const alive = localProcessAlive(runner.identity);
  if (alive !== true) return { alive, pid };
  const started = hostProcessStartedAt(pid);
  if (started === null) return { alive: null, pid };
  return { alive: startedAsRunner(started, runner), pid };
}

async function exitOf(directory: string): Promise<HandedRunExit | null> {
  const exit = await readJson<HandedRunExit>(exitPath(directory));
  return isExit(exit) ? exit : null;
}

/**
 * What a run wait's runner left. The exit is read before the runner, and once more after a runner
 * found gone, so a runner that wrote its exit and then ended is never read as lost.
 */
export async function readHandedRun(
  root: string,
  itemId: string,
  since: string,
): Promise<HandedRunReading> {
  const directory = handedWaitDirectory(root, itemId, since);
  const exit = await exitOf(directory);
  if (exit !== null) return { exit, alive: false };
  const { alive } = await runnerAlive(directory);
  if (alive !== false) return { exit: null, alive };
  return { exit: await exitOf(directory), alive: false };
}

/** A run wait's directory on this host: its record and when its wait began. */
export interface HandedRunFiles {
  readonly itemId: string;
  readonly sinceMs: number;
}

const WAIT_DIRECTORY = /^(pli_[a-f0-9]{24})-(\d{1,15})$/u;

/** Every run wait whose files this host keeps, ended or not. */
export async function listHandedRuns(root: string): Promise<HandedRunFiles[]> {
  const names = await readdir(waitsDirectory(root)).catch(() => [] as string[]);
  return names.flatMap((name) => {
    const match = WAIT_DIRECTORY.exec(name);
    return match === null ? [] : [{ itemId: match[1]!, sinceMs: Number(match[2]) }];
  });
}

/**
 * What asking a runner to stop did: its program had `ended`, as its exit says, and the runner
 * never runs again; it was `signalled`; or it was `not_signalled`, not being known alive.
 */
export type HandedRunnerStop = "ended" | "signalled" | "not_signalled";

/**
 * Asks the runner of a wait nobody waits for any more to end its program, which it then ends with
 * its whole group, `SIGKILL` after the grace. Only a runner known alive, by number and start time,
 * and without an exit is signalled, so no other process is.
 */
export async function stopHandedRunner(
  root: string,
  files: HandedRunFiles,
): Promise<HandedRunnerStop> {
  const directory = join(waitsDirectory(root), `${files.itemId}-${files.sinceMs}`);
  if ((await exitOf(directory)) !== null) return "ended";
  const { alive, pid } = await runnerAlive(directory);
  if (alive !== true || pid === null) return "not_signalled";
  try {
    process.kill(pid, "SIGTERM");
    return "signalled";
  } catch {
    return "not_signalled";
  }
}
