// The files of one run wait that its runner reads and writes (ADR-0730): the request, the runner's
// identity, the program's output, and its exit. The runner is its own small bundle that holds no
// store (pli_0a33418a), so this module imports Node and the durable file write only.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import type { LocalProcessIdentity } from "@lervo/project-storage";

/** The host, boot, and process namespace of the runner's starter, which are the runner's too. */
export type RunnerHost = Omit<LocalProcessIdentity, "pid">;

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
  /** Where the runner runs, so it writes its own identity without opening the store. */
  readonly host: RunnerHost;
}

/** How the program ended, written before the record changes. */
export interface HandedRunExit {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly endedAt: string;
  /** The runner ended it at the wait's deadline. */
  readonly timedOut: boolean;
}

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
