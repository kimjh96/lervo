// The sweep's own marks on a conversation it removes (ADR-0695, "No race with a join"):
// `retiring` while its worktree goes, `retired` once it is gone. They live apart from the owner's
// `retiredAt` on the launch records, so a mention never brings back a conversation the owner
// removed, and they are keyed by workspace ID, so a join or open finds them with no lead record.
// Every write holds the launch records lock that join and open take.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** How long a `retired` mark stays, as long as the cleanup record that undoes it. */
export const RETIRED_MARK_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 1024 * 1024;

/** The workstream snapshot a removal kept: found in the project's store, or copied. */
export type MarkedWorkstream =
  { artifactId: string; contentHash: string } | { copy: string; contentHash: string };

/** One conversation's mark, with everything a restore needs. */
export interface SweepMark {
  workspaceId: string;
  state: "retiring" | "retired";
  /** When the mark took its state. */
  at: string;
  path: string;
  branch: string;
  head: string;
  workstream: MarkedWorkstream | null;
}

/** The marks file, beside the launch records in the user state directory. */
export function sweepMarksPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "conversation-sweep-marks.json");
}

function isMark(value: unknown): value is SweepMark {
  if (typeof value !== "object" || value === null) return false;
  const mark = value as Record<string, unknown>;
  return (
    ["workspaceId", "at", "path", "branch", "head"].every((key) => typeof mark[key] === "string") &&
    (mark.state === "retiring" || mark.state === "retired")
  );
}

async function readMarks(path: string): Promise<SweepMark[]> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status !== "read") return [];
  const marks = (file.value as { marks?: unknown }).marks;
  return Array.isArray(marks) ? marks.filter(isMark) : [];
}

/** Every mark, `retired` ones older than 30 days left out. */
export async function sweepMarks(path: string, now: Date = new Date()): Promise<SweepMark[]> {
  return (await readMarks(path)).filter(
    (mark) => mark.state === "retiring" || now.getTime() - Date.parse(mark.at) < RETIRED_MARK_MS,
  );
}

/** The mark of one conversation, which a join or open reads by workspace ID alone. */
export async function sweepMarkOf(path: string, workspaceId: string): Promise<SweepMark | null> {
  return (await sweepMarks(path)).find((mark) => mark.workspaceId === workspaceId) ?? null;
}

async function writeMarks(path: string, marks: readonly SweepMark[], now: Date): Promise<void> {
  const kept = marks.filter(
    (mark) => mark.state === "retiring" || now.getTime() - Date.parse(mark.at) < RETIRED_MARK_MS,
  );
  await writePrivateJsonFile(path, { schemaVersion: 1, marks: kept });
}

/** Where the marks and the lock they share with join and open live. */
export interface MarkPlaces {
  marks: string;
  launchRecords: string;
}

export function markPlaces(environment: NodeJS.ProcessEnv = process.env): MarkPlaces {
  return {
    marks: sweepMarksPath(environment),
    launchRecords: hostedLaunchRecordsPath(environment),
  };
}

/**
 * Under the launch records lock, asks `stillFree` once more (no launch prepared since the sweep
 * judged it, nothing runs or routes in it) and marks the conversation `retiring` when it is.
 * Answers whether it marked it.
 */
export async function markRetiring(
  places: MarkPlaces,
  mark: Omit<SweepMark, "state" | "at">,
  stillFree: () => Promise<boolean>,
  now: Date = new Date(),
): Promise<boolean> {
  return withPrivateFileLock(places.launchRecords, async () => {
    if (!(await stillFree())) return false;
    const marks = (await readMarks(places.marks)).filter(
      (other) => other.workspaceId !== mark.workspaceId,
    );
    marks.push({ ...mark, state: "retiring", at: now.toISOString() });
    await writeMarks(places.marks, marks, now);
    return true;
  });
}

/** Marks a conversation whose worktree is gone `retired`, under the same lock. */
export async function markRetired(
  places: MarkPlaces,
  workspaceId: string,
  now: Date = new Date(),
): Promise<void> {
  await withPrivateFileLock(places.launchRecords, async () => {
    const marks = (await readMarks(places.marks)).map((mark) =>
      mark.workspaceId === workspaceId
        ? { ...mark, state: "retired" as const, at: now.toISOString() }
        : mark,
    );
    await writeMarks(places.marks, marks, now);
  });
}

/** Clears a `retiring` mark whose worktree is still whole, so the conversation is judged again. */
export async function clearRetiring(
  places: MarkPlaces,
  workspaceId: string,
  now: Date = new Date(),
): Promise<void> {
  await withPrivateFileLock(places.launchRecords, async () => {
    const marks = (await readMarks(places.marks)).filter(
      (mark) => !(mark.workspaceId === workspaceId && mark.state === "retiring"),
    );
    await writeMarks(places.marks, marks, now);
  });
}
