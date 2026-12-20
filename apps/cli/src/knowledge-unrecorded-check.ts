// A check whose record the knowledge store refused (pli_6de1981d). A Git hook's gate publishes its
// decision before it records it, so the hook may already have acted on a decision whose record then
// fails. The record is kept whole, one JSON line per check, in `lervo/unrecorded-checks` under the
// checkout's Git directory, which is not repository content; the next Lervo call there records each
// line as it was decided, at the time it was decided, and removes the marker. The failed-open
// marker (knowledge-failed-open-marker.ts) keeps what a hook that ran no check leaves; this one
// keeps what a check decided.
import { appendFile, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreWritable,
  recordKnowledgeActionCheck,
  type KnowledgeActionCheck,
} from "@lervo/repository-knowledge-runtime";

import { refusedByScreen } from "./event-screen-refusal.js";
import { claimMarkerFiles, gitMarkerPath, markerGone } from "./git-directory-markers.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";

const MARKER = "unrecorded-checks";
/** A marker larger than this is not read; it is set aside whole with the checks it held. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;

/** Where a check's record went: the store, or the checkout's marker for the next Lervo call. */
export type CheckRecordPlace = { place: "store" } | { place: "marker"; error: unknown };

/**
 * Records `check` in the store, or, when the store throws, keeps it in the checkout's marker. A
 * marker that cannot be written either rejects with that failure: the check then has no trace.
 */
export async function recordOrKeepCheck(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  check: KnowledgeActionCheck,
  now: Date,
): Promise<CheckRecordPlace> {
  try {
    recordKnowledgeActionCheck(storage, check, now);
    return { place: "store" };
  } catch (error) {
    const path = await gitMarkerPath(executionRoot, MARKER);
    if (path === null) throw error;
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${JSON.stringify({ occurredAt: now.toISOString(), check })}\n`, {
      mode: 0o600,
    });
    return { place: "marker", error };
  }
}

/** What a gate says of its check whose record the store refused and the marker keeps. */
export function keptCheckNotice(error: unknown): string {
  return `Lervo could not record the check it decided (knowledge_check_kept, ${failedOpenReplayKind(error)}); the next Lervo call in this checkout records it.`;
}

/**
 * Kept checks that could not be recorded: lines that do not read as a check and its time, lines
 * the store refuses, or a marker past its size bound. They are set aside in
 * `lervo/unrecorded-checks-unreadable`, which no replay reads, so one such line never stops the
 * checks after it. Every replay rejects with this error, once the others are recorded, while that
 * file is there: what is told is the set-aside state, not the replay that made it, so a call that
 * could not tell it (a held action, another marker's failure) leaves it for the next (pli_6972bab6).
 */
class UnreadableKeptChecksError extends Error {
  override readonly name = "UnreadableKeptChecksError";
  constructor(readonly path: string) {
    super("Lervo set aside kept checks it could not record.");
  }
}

/** What a gate or the pre-tool hook says when the kept checks could not all be recorded. */
export function keptChecksReplayNotice(error: unknown): string {
  return error instanceof UnreadableKeptChecksError
    ? "Lervo could not record checks earlier gates kept (knowledge_kept_checks_unreadable); they are set aside in lervo/unrecorded-checks-unreadable under the checkout's Git directory. Remove that file once its checks are looked at."
    : `Lervo could not record the checks earlier gates kept (knowledge_kept_checks_replay_failed, ${failedOpenReplayKind(error)}); their marker stays for a later call.`;
}

/**
 * Records each check the markers keep, then removes them. Each is recorded with the identity its
 * first attempt had, so a check the store did take before it threw, or a replay stopped before the
 * removal, is recorded once. A store that fails keeps the marker for a later call; a check that
 * cannot be recorded is set aside, and while any is, the replay rejects with
 * `UnreadableKeptChecksError`. Returns how many were recorded.
 */
export async function replayUnrecordedChecks(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
): Promise<number> {
  if (!knowledgeStoreWritable(storage)) return 0;
  const marker = await gitMarkerPath(executionRoot, MARKER);
  if (marker === null) return 0;
  const aside = `${marker}-unreadable`;
  let recorded = 0;
  for (const path of await claimMarkerFiles(dirname(marker), MARKER)) {
    const stats = await lstat(path).catch(markerGone);
    if (stats === null || !stats.isFile()) continue;
    const unreadable: string[] = [];
    if (stats.size > MAXIMUM_MARKER_BYTES) unreadable.push(await readFile(path, "utf8"));
    else
      for (const line of (await readFile(path, "utf8")).split("\n")) {
        if (line === "") continue;
        const kept = keptCheck(line);
        if (kept !== null && recordedUnlessRefused(storage, kept)) recorded += 1;
        else unreadable.push(`${line}\n`);
      }
    if (unreadable.length > 0) await appendFile(aside, unreadable.join(""), { mode: 0o600 });
    await rm(path, { force: true });
  }
  if ((await lstat(aside).catch(markerGone)) !== null) throw new UnreadableKeptChecksError(aside);
  return recorded;
}

/** Records a kept check; false when the store refuses the record itself, which no retry changes. */
function recordedUnlessRefused(
  storage: KnowledgeStoreStorage,
  kept: { check: KnowledgeActionCheck; occurredAt: Date },
): boolean {
  try {
    recordKnowledgeActionCheck(storage, kept.check, kept.occurredAt);
    return true;
  } catch (error) {
    if (refusedByScreen(error)) return false;
    throw error;
  }
}

/** One marker line read back as the check it kept and when it was decided, or null. */
function keptCheck(line: string): { check: KnowledgeActionCheck; occurredAt: Date } | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isRecord(value.check) || typeof value.occurredAt !== "string")
    return null;
  const occurredAt = new Date(value.occurredAt);
  // The store's event schema checks each field of the check when it records it.
  return !Number.isNaN(occurredAt.getTime()) && occurredAt.toISOString() === value.occurredAt
    ? { check: value.check as KnowledgeActionCheck, occurredAt }
    : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
