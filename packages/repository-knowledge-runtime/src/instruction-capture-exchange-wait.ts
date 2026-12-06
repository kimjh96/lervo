// ADR-0727: whether an owner's messages wait for their open work record (ADR-0702), and until when.
// The capture stage writes it; the resident's fence reads it, so work records wake the resident only
// while a record holds messages, and the quiet-time release wakes it without any other change.
// ADR-0736: it also names the records the messages wait for, so only their change wakes it.
import { readFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";

import { INSTRUCTION_CAPTURE_ROOT } from "./instruction-capture-private-file.js";
import { writePrivateJsonFile } from "./private-state-file.js";
import { readWorkLedger } from "./work-record-store.js";

const FILE = "exchange-wait.json";
const RECORD = /^pli_[a-f0-9]{24}$/u;
/** The most waiting records the file names; more makes every record change count again. */
const MAXIMUM_RECORDS = 64;

export interface CaptureExchangeWait {
  /** True when a message waits for its open record, or the file cannot be read. */
  waiting: boolean;
  /** When the first waiting record's quiet time ends; null when none waits or it is unreadable. */
  releaseAt: number | null;
  /**
   * ADR-0736: the records the messages wait for, or null when unknown: an unreadable file, one an
   * earlier release wrote, or more than the bound. Null makes every record change count.
   */
  records: string[] | null;
}

function path(root: string): string {
  return resolve(root, INSTRUCTION_CAPTURE_ROOT, FILE);
}

function parse(text: string): CaptureExchangeWait {
  const value = JSON.parse(text) as {
    schemaVersion?: unknown;
    releaseAt?: unknown;
    records?: unknown;
  };
  if (value?.schemaVersion !== 1 || typeof value.releaseAt !== "string")
    throw new Error("Invalid capture exchange wait.");
  const releaseAt = Date.parse(value.releaseAt);
  if (!Number.isFinite(releaseAt)) throw new Error("Invalid capture exchange wait.");
  const records =
    Array.isArray(value.records) &&
    value.records.length <= MAXIMUM_RECORDS &&
    value.records.every((record) => typeof record === "string" && RECORD.test(record))
      ? (value.records as string[])
      : null;
  return { waiting: true, releaseAt, records };
}

/**
 * The fence's read. No file means no message waits. A file that cannot be read counts as waiting
 * with no release time, so work records keep waking the resident until the stage rewrites it.
 */
export function readCaptureExchangeWait(root: string): CaptureExchangeWait {
  let text: string;
  try {
    text = readFileSync(path(root), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { waiting: false, releaseAt: null, records: [] };
    return { waiting: true, releaseAt: null, records: null };
  }
  try {
    return parse(text);
  } catch {
    return { waiting: true, releaseAt: null, records: null };
  }
}

/** Records the stage's latest grouping; writes only when it changed, so a cycle leaves it alone. */
export async function writeCaptureExchangeWait(
  root: string,
  releaseAt: number | null,
  /** The records the messages wait for; null when unknown, so every record change counts. */
  records: readonly string[] | null,
): Promise<void> {
  const target = path(root);
  if (releaseAt === null) {
    await rm(target, { force: true });
    return;
  }
  const named = records === null ? null : [...new Set(records)].sort();
  const value = {
    schemaVersion: 1,
    releaseAt: new Date(releaseAt).toISOString(),
    ...(named === null || named.length > MAXIMUM_RECORDS ? {} : { records: named }),
  };
  const current = await readFile(target, "utf8").catch(() => null);
  if (current !== null && current === `${JSON.stringify(value, null, 2)}\n`) return;
  await writePrivateJsonFile(target, value);
}

/**
 * ADR-0736: what the fence observes of the waiting records. A record's change gives the capture
 * stage work only when it moves a waiting record out of `open`, so the fence reads those records'
 * states from the work ledger instead of the head of every record change. `recordChanges` is true
 * when the waiting records are unknown, and every record change counts, as under ADR-0727.
 */
export function captureExchangeFence(
  storage: Pick<ProjectStorage, "events"> & Partial<Pick<ProjectStorage, "paths">>,
  wait: CaptureExchangeWait,
): { recordChanges: boolean; records: [string, string | null][] } {
  if (!wait.waiting) return { recordChanges: false, records: [] };
  if (wait.records === null) return { recordChanges: true, records: [] };
  const ledger = readWorkLedger(storage);
  return {
    recordChanges: false,
    records: wait.records.map((record) => [record, ledger.records.get(record)?.state ?? null]),
  };
}
