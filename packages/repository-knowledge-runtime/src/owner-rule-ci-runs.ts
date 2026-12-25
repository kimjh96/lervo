// The workflow runs the resident has read for the daily owner rule report, and how the reading of a
// day ended (ADR-0959). Host-private and rebuildable: GitHub holds the runs, and this keeps what a
// reading learned, so a run that ended is asked about once. One file per UTC day the runs were
// created on, one appended line per reading of a run; the last line of a run stands. A line cut by
// a stop is skipped, so its run is read again.
import { readFileSync } from "node:fs";
import { appendFile, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { OwnerRuleCiJob } from "./owner-rule-ci-forge.js";
import { isOwnerRuleCiUnreadCode, type OwnerRuleCiUnreadCode } from "./owner-rule-ci-unread.js";
import { ensurePrivateDirectory, writePrivateJsonFile } from "./private-state-file.js";

export const OWNER_RULE_CI_RUNS_DIRECTORY = ".lervo/state/knowledge/rule-ci-runs";
const STATE_FILE = "state.json";
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/u;

export interface StoredCiRun {
  /** The workflow's path in the repository. */
  workflow: string;
  runId: number;
  attempt: number;
  completed: boolean;
  /** Its jobs that ended in success or failure; the others say nothing of a rule. */
  jobs: OwnerRuleCiJob[];
}

/** A day whose reading ended: every run listed is stored, or why the reader gave up. */
export type SettledCiReading =
  | { day: string; status: "read"; workflows: string[]; runs: number }
  | { day: string; status: "unread"; workflows: string[]; code: OwnerRuleCiUnreadCode };

/** A reading that keeps failing: since when with nothing new read, and why the last time. */
export interface FailingCiReading {
  day: string;
  since: string;
  failures: number;
  code: OwnerRuleCiUnreadCode;
}

export interface CiReadingState {
  settled: SettledCiReading | null;
  failing: FailingCiReading | null;
}

const directoryOf = (root: string) => resolve(root, OWNER_RULE_CI_RUNS_DIRECTORY);
const dayFile = (root: string, day: string) => resolve(directoryOf(root), `${day}.jsonl`);

function storedRun(line: string): StoredCiRun | null {
  try {
    const run = JSON.parse(line) as Partial<StoredCiRun> | null;
    return typeof run?.workflow === "string" &&
      typeof run.runId === "number" &&
      typeof run.attempt === "number" &&
      typeof run.completed === "boolean" &&
      Array.isArray(run.jobs) &&
      run.jobs.every(
        (job) =>
          typeof job?.id === "number" &&
          typeof job.name === "string" &&
          (job.conclusion === "success" || job.conclusion === "failure") &&
          typeof job.completedAt === "string",
      )
      ? (run as StoredCiRun)
      : null;
  } catch {
    return null;
  }
}

/** The runs stored for the UTC day they were created on, by run ID. No file is no run. */
export async function readStoredCiRuns(
  root: string,
  day: string,
): Promise<Map<number, StoredCiRun>> {
  const text = await readFile(dayFile(root, day), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const runs = new Map<number, StoredCiRun>();
  for (const line of text.split("\n")) {
    const run = line === "" ? null : storedRun(line);
    if (run !== null) runs.set(run.runId, run);
  }
  return runs;
}

/** Keeps one run as read now. It starts a line of its own, so a cut line before it costs nothing. */
export async function storeCiRun(root: string, day: string, run: StoredCiRun): Promise<void> {
  await ensurePrivateDirectory(directoryOf(root));
  const file = dayFile(root, day);
  await appendFile(file, `\n${JSON.stringify(run)}\n`, { mode: 0o600 });
}

/** Removes the runs of every day but `days`: a later report reads no earlier one. */
export async function keepCiRunsOf(root: string, days: readonly string[]): Promise<void> {
  const directory = directoryOf(root);
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    // No run was ever stored, so there is none to remove.
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names) {
    const day = DAY_FILE.exec(name)?.[1];
    if (day !== undefined && !days.includes(day))
      await rm(resolve(directory, name), { force: true });
  }
}

const isWorkflows = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((each) => typeof each === "string");

function settledReading(value: unknown): SettledCiReading | null {
  const settled = value as Record<string, unknown> | null | undefined;
  if (typeof settled?.day !== "string" || !isWorkflows(settled.workflows)) return null;
  const read = settled.status === "read" && typeof settled.runs === "number";
  const unread = settled.status === "unread" && isOwnerRuleCiUnreadCode(settled.code);
  return read || unread ? (settled as unknown as SettledCiReading) : null;
}

function failingReading(value: unknown): FailingCiReading | null {
  const failing = value as Record<string, unknown> | null | undefined;
  return typeof failing?.day === "string" &&
    typeof failing.since === "string" &&
    Number.isFinite(Date.parse(failing.since)) &&
    typeof failing.failures === "number" &&
    isOwnerRuleCiUnreadCode(failing.code)
    ? (failing as unknown as FailingCiReading)
    : null;
}

/**
 * How the last reading stands. Synchronous, since the change fence reads it beside its other file
 * identities. A state that is absent or does not read says nothing is settled, so the day is read
 * again over the runs already stored.
 */
export function readCiReadingState(root: string): CiReadingState {
  try {
    const state = JSON.parse(
      readFileSync(resolve(directoryOf(root), STATE_FILE), "utf8"),
    ) as Record<string, unknown> | null;
    return { settled: settledReading(state?.settled), failing: failingReading(state?.failing) };
  } catch {
    return { settled: null, failing: null };
  }
}

export async function writeCiReadingState(root: string, state: CiReadingState): Promise<void> {
  await writePrivateJsonFile(resolve(directoryOf(root), STATE_FILE), state);
}
