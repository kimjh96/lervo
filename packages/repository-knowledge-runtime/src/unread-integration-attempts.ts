// ADR-0961: the integration attempts that checkout retention could not read, as the one record it
// leaves while such an attempt keeps a checkout from going. Attention reads it.
import { rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";

import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

const FILE = "unread-integration-attempts.json";
const MAXIMUM_BYTES = 64 * 1024;
/** How many record IDs the record names; `total` counts them all. */
const MAXIMUM_NAMED = 20;

/** What one look at the integrated checkouts could not read. */
export interface UnreadIntegrationAttempts {
  /** The coordination records of the attempts that did not read. */
  recordIds: readonly string[];
  /** Integrated checkouts whose attempt was among none of those that did. */
  keptCheckouts: number;
}

/** The record as attention shows it. */
export interface UnreadIntegrationAttemptsNote {
  schemaVersion: 1;
  /** The first of the record IDs. An ID names no content of the attempt. */
  recordIds: string[];
  total: number;
  keptCheckouts: number;
}

const pathOf = (root: string) => resolve(resolveProjectPaths(root).knowledgeState, FILE);

function noteOf(unread: UnreadIntegrationAttempts): UnreadIntegrationAttemptsNote | null {
  // An attempt no standing checkout asked for keeps nothing, so there is nothing to report here.
  if (unread.keptCheckouts === 0) return null;
  return {
    schemaVersion: 1,
    recordIds: unread.recordIds.slice(0, MAXIMUM_NAMED),
    total: unread.recordIds.length,
    keptCheckouts: unread.keptCheckouts,
  };
}

function isNote(value: unknown): value is UnreadIntegrationAttemptsNote {
  const note = value as Partial<UnreadIntegrationAttemptsNote> | null;
  return (
    note?.schemaVersion === 1 &&
    Array.isArray(note.recordIds) &&
    note.recordIds.every((id) => typeof id === "string") &&
    Number.isSafeInteger(note.total) &&
    Number.isSafeInteger(note.keptCheckouts)
  );
}

/** What retention last reported, null when no checkout stays for an unread attempt, or `unreadable`. */
export async function readUnreadIntegrationAttempts(
  root: string,
): Promise<UnreadIntegrationAttemptsNote | "unreadable" | null> {
  const stored = await readPrivateJsonFile(pathOf(root), MAXIMUM_BYTES);
  if (stored.status === "absent") return null;
  return stored.status === "read" && isNote(stored.value) ? stored.value : "unreadable";
}

/** Whether the record already says what this look found. */
export async function unreadIntegrationAttemptsReported(
  root: string,
  unread: UnreadIntegrationAttempts,
): Promise<boolean> {
  return isDeepStrictEqual(await readUnreadIntegrationAttempts(root), noteOf(unread));
}

/** Replaces the record when this look found something else, and removes it when none stays. */
export async function reportUnreadIntegrationAttempts(
  root: string,
  unread: UnreadIntegrationAttempts,
): Promise<void> {
  if (await unreadIntegrationAttemptsReported(root, unread)) return;
  const note = noteOf(unread);
  if (note === null) await rm(pathOf(root), { force: true });
  else await writePrivateJsonFile(pathOf(root), note);
}
