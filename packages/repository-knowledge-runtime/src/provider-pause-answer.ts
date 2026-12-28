// An agent's answer as evidence about a paused provider (ADR-1082). It never clears the pause: the
// agent may use another account, so it only brings the native re-probe forward.
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { openSqliteDatabase } from "@lervo/sqlite-connection";

import {
  ADMISSION_DATABASE_NAME,
  admissionDirectory,
  openAdmissionDatabase as database,
} from "./provider-admission-database.js";
import { providerPauseTakesAnswer } from "./provider-pause-backoff.js";
import { sqliteRow } from "./sqlite-row.js";

/** A turn is ending, so another process's lock is not waited for. */
const LOCK_WAIT_MILLISECONDS = 0;

/** Whether the pause of `provider` has no known end and takes this answer. */
function takesAnswer(db: DatabaseSync, provider: "codex" | "claude", answeredAt: number): boolean {
  const pause = sqliteRow(
    db
      .prepare("SELECT * FROM provider_pauses WHERE provider = ? AND reset_at IS NULL")
      .get(provider),
  );
  return pause !== undefined && providerPauseTakesAnswer(pause, answeredAt);
}

/** The same without a write, so a host with no such pause is only read. */
async function wouldTakeAnswer(
  directory: string,
  provider: "codex" | "claude",
  answeredAt: number,
): Promise<boolean> {
  const path = resolve(directory, ADMISSION_DATABASE_NAME);
  try {
    await access(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const db = openSqliteDatabase(path, { readOnly: true, busyTimeoutMs: LOCK_WAIT_MILLISECONDS });
  try {
    return takesAnswer(db, provider, answeredAt);
  } finally {
    db.close();
  }
}

/**
 * Notes that a turn on `provider` ended as it should. Only a pause with no known end keeps it, and
 * only the first answer after each refusal while answers may still bring a try. It runs at a turn's
 * end, so it waits for no lock: a busy or unreadable store throws, and the next turn that ends says
 * the same. Returns whether the pause took it.
 */
export async function recordKnowledgeProviderAnswer(input: {
  provider: "codex" | "claude";
  answeredAt: Date;
  directory?: string;
}): Promise<boolean> {
  const directory = admissionDirectory(input.directory);
  const answeredAt = input.answeredAt.getTime();
  if (!(await wouldTakeAnswer(directory, input.provider, answeredAt))) return false;
  const db = await database(directory, LOCK_WAIT_MILLISECONDS);
  try {
    db.exec("BEGIN IMMEDIATE");
    const taken = takesAnswer(db, input.provider, answeredAt);
    if (taken)
      db.prepare("UPDATE provider_pauses SET answered_at = ? WHERE provider = ?").run(
        answeredAt,
        input.provider,
      );
    db.exec("COMMIT");
    return taken;
  } finally {
    db.close();
  }
}
