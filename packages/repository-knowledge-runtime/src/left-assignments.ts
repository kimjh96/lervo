// The stage assignments that workforce retention could not cancel or archive in its last cycle, as
// the one record it leaves while there are any. Attention reads it.
import { rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";

import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

const FILE = "left-assignments.json";
const MAXIMUM_BYTES = 64 * 1024;
/** How many assignments the record names; `total` counts them all. */
const MAXIMUM_NAMED = 20;

/** An assignment that stays as it was until the next cycle, and why its transition was refused. */
export interface LeftAssignment {
  assignmentId: string;
  /** The workforce's failure code, such as `workforce_busy`. */
  code: string;
}

/** The record as attention shows it. */
export interface LeftAssignmentsNote {
  schemaVersion: 1;
  assignments: LeftAssignment[];
  total: number;
}

const pathOf = (root: string) => resolve(resolveProjectPaths(root).knowledgeState, FILE);

function isNote(value: unknown): value is LeftAssignmentsNote {
  const note = value as Partial<LeftAssignmentsNote> | null;
  return (
    note?.schemaVersion === 1 &&
    Number.isSafeInteger(note.total) &&
    Array.isArray(note.assignments) &&
    note.assignments.every(
      (item) => typeof item?.assignmentId === "string" && typeof item.code === "string",
    )
  );
}

/** What the last cycle left, null when it left nothing, or `unreadable`. */
export async function readLeftAssignments(
  root: string,
): Promise<LeftAssignmentsNote | "unreadable" | null> {
  const stored = await readPrivateJsonFile(pathOf(root), MAXIMUM_BYTES);
  if (stored.status === "absent") return null;
  return stored.status === "read" && isNote(stored.value) ? stored.value : "unreadable";
}

/** Replaces the record when this cycle left something else, and removes it when it left nothing. */
export async function reportLeftAssignments(
  root: string,
  left: readonly LeftAssignment[],
): Promise<void> {
  const note: LeftAssignmentsNote | null =
    left.length === 0
      ? null
      : { schemaVersion: 1, assignments: left.slice(0, MAXIMUM_NAMED), total: left.length };
  if (isDeepStrictEqual(await readLeftAssignments(root), note)) return;
  if (note === null) await rm(pathOf(root), { force: true });
  else await writePrivateJsonFile(pathOf(root), note);
}
