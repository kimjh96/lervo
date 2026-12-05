// What a run wait's runner keeps on this host (ADR-0727): the request it was started with, its own
// process identity, the program's output, and how the program ended. The records hold only IDs and
// times; these files stay under the repository's Lervo state and are never published.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import { resolveProjectPaths } from "@lervo/project";
import { localProcessAlive, type LocalProcessIdentity } from "@lervo/project-storage";

/** What the runner is asked to run, written before it starts. */
export interface HandedRunRequest {
  readonly itemId: string;
  readonly since: string;
  readonly until: string;
  /** The program and its arguments, run without a shell. */
  readonly program: readonly string[];
  readonly cwd: string;
  /** The repository whose records hold the wait. */
  readonly root: string;
}

/** How the program ended, written before the record changes. */
export interface HandedRunExit {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly endedAt: string;
  /** The runner ended it at the wait's deadline. */
  readonly timedOut: boolean;
}

/** What the core reads of a run wait that holds. */
export interface HandedRunReading {
  readonly exit: HandedRunExit | null;
  /** Whether the runner is alive; null when this host cannot tell. */
  readonly alive: boolean | null;
}

/** The directory of one wait: its record and when it began. */
export const handedWaitDirectory = (root: string, itemId: string, since: string): string =>
  join(resolveProjectPaths(root).state, "work-waits", `${itemId}-${Date.parse(since)}`);

export const requestPath = (directory: string): string => join(directory, "request.json");
export const runnerPath = (directory: string): string => join(directory, "runner.json");
export const exitPath = (directory: string): string => join(directory, "exit.json");
export const outputPath = (directory: string): string => join(directory, "output.log");

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
  await replaceFile(path, `${JSON.stringify(value)}\n`);
}

/** The file's value; null when it is absent or does not read, which never counts as an end. */
export async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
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
  const exitOf = async () => {
    const exit = await readJson<HandedRunExit>(exitPath(directory));
    return isExit(exit) ? exit : null;
  };
  const exit = await exitOf();
  if (exit !== null) return { exit, alive: false };
  const runner = await readJson<{ identity: LocalProcessIdentity }>(runnerPath(directory));
  // A wait starts only after its runner wrote this, so a missing one means the files are gone.
  const alive = runner?.identity === undefined ? false : localProcessAlive(runner.identity);
  if (alive !== false) return { exit: null, alive };
  return { exit: await exitOf(), alive: false };
}
