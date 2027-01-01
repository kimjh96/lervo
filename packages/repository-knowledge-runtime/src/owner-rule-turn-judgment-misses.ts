// ADR-0738, "The record": a `Stop` that could not record its judgment, because the record's lock
// was not free in time or the record could not be read (ADR-0757), notes the turn here instead.
// The notes are a separate append-only file: each note is one line written without the record's
// lock, so they reach the attention report even while the record itself is out of reach.
import { constants } from "node:fs";
import { lstat, mkdir, open, rename } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import {
  readTurnJudgmentStateFile,
  TURN_JUDGMENT_STATE_ROOT,
} from "./owner-rule-turn-judgments.js";

const MISSES_FILE = "turn-judgment-misses.jsonl";
const MISSES_KEPT = "turn-judgment-misses.1.jsonl";
/** A misses file is set aside past this size; the one set aside before it is dropped. */
const MAXIMUM_MISSES_BYTES = 64 * 1024;

/**
 * Notes a turn whose judgment could not even be recorded, because the record's lock was not free
 * in time or the record could not be read (owner rule `rule_71ba2fb394f82b0827829cd2`). It takes no lock: each note is one
 * appended line, so concurrent notes never undo each other, and the file is set aside once large.
 */
export async function noteUnrecordedTurnJudgment(
  root: string,
  note: { at: string; sessionDigest: string; agentId: string | null },
): Promise<void> {
  const directory = resolve(root, TURN_JUDGMENT_STATE_ROOT);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = resolve(directory, MISSES_FILE);
  const stats = await lstat(path).catch(() => null);
  if (stats !== null && stats.size > MAXIMUM_MISSES_BYTES)
    await rename(path, resolve(directory, MISSES_KEPT)).catch(() => undefined);
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    await handle.write(`${JSON.stringify(note)}\n`);
  } finally {
    await handle.close();
  }
}

async function readFileBounded(path: string): Promise<string | null> {
  const file = await readTurnJudgmentStateFile(path);
  return file.status === "read" ? file.text : null;
}

/** The notes of unrecorded judgments within `sinceMs` of `now`, oldest first. */
export async function readUnrecordedTurnJudgments(
  root: string,
  now: Date,
  sinceMs: number,
): Promise<{ at: string; sessionDigest: string; agentId: string | null }[]> {
  const notes = [];
  for (const name of [MISSES_KEPT, MISSES_FILE]) {
    const text = await readFileBounded(resolve(root, TURN_JUDGMENT_STATE_ROOT, name));
    for (const line of text?.split("\n") ?? []) {
      try {
        const note = JSON.parse(line) as {
          at?: unknown;
          sessionDigest?: unknown;
          agentId?: unknown;
        };
        const at = typeof note.at === "string" ? Date.parse(note.at) : NaN;
        if (
          Number.isFinite(at) &&
          now.getTime() - at <= sinceMs &&
          typeof note.sessionDigest === "string" &&
          (note.agentId === null || typeof note.agentId === "string")
        )
          notes.push({
            at: note.at as string,
            sessionDigest: note.sessionDigest,
            agentId: note.agentId as string | null,
          });
      } catch {
        // A line that does not read notes nothing.
      }
    }
  }
  return notes.sort((left, right) => inOneOrder(left.at, right.at));
}
