// ADR-0727: whether an owner's messages wait for their open work record (ADR-0702), and until when.
// The capture stage writes it; the resident's fence reads it, so work records wake the resident only
// while a record holds messages, and the quiet-time release wakes it without any other change.
import { readFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { INSTRUCTION_CAPTURE_ROOT } from "./instruction-capture-private-file.js";
import { writePrivateJsonFile } from "./private-state-file.js";

const FILE = "exchange-wait.json";

export interface CaptureExchangeWait {
  /** True when a message waits for its open record, or the file cannot be read. */
  waiting: boolean;
  /** When the first waiting record's quiet time ends; null when none waits or it is unreadable. */
  releaseAt: number | null;
}

function path(root: string): string {
  return resolve(root, INSTRUCTION_CAPTURE_ROOT, FILE);
}

function parse(text: string): CaptureExchangeWait {
  const value = JSON.parse(text) as { schemaVersion?: unknown; releaseAt?: unknown };
  if (value?.schemaVersion !== 1 || typeof value.releaseAt !== "string")
    throw new Error("Invalid capture exchange wait.");
  const releaseAt = Date.parse(value.releaseAt);
  if (!Number.isFinite(releaseAt)) throw new Error("Invalid capture exchange wait.");
  return { waiting: true, releaseAt };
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
      return { waiting: false, releaseAt: null };
    return { waiting: true, releaseAt: null };
  }
  try {
    return parse(text);
  } catch {
    return { waiting: true, releaseAt: null };
  }
}

/** Records the stage's latest grouping; writes only when it changed, so a cycle leaves it alone. */
export async function writeCaptureExchangeWait(
  root: string,
  releaseAt: number | null,
): Promise<void> {
  const target = path(root);
  if (releaseAt === null) {
    await rm(target, { force: true });
    return;
  }
  const value = { schemaVersion: 1, releaseAt: new Date(releaseAt).toISOString() };
  const current = await readFile(target, "utf8").catch(() => null);
  if (current !== null && current === `${JSON.stringify(value, null, 2)}\n`) return;
  await writePrivateJsonFile(target, value);
}
