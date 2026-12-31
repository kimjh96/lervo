import { randomUUID } from "node:crypto";
import { constants, lstatSync, readdirSync } from "node:fs";
import { link, lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { inspectPrivate } from "./instruction-capture-private-file.js";
import { requestKnowledgeResidentCycle } from "./knowledge-resident-request.js";
import { setAsidePrivateRecord } from "./private-record-set-aside.js";
import {
  validTranscriptPosition,
  type TranscriptPosition,
} from "./terminal-transcript-position.js";
export {
  terminalTranscriptPosition,
  validTranscriptPosition,
  type TranscriptPosition,
} from "./terminal-transcript-position.js";

export const TERMINAL_SKILL_QUEUE = ".lervo/state/knowledge/terminal-skills/queue";
const RETENTION_MS = 24 * 3_600_000;
const MAXIMUM_RECORDS = 128;
/** The most records the queue keeps; a drain that takes this many leaves none behind (ADR-0727). */
export const TERMINAL_SKILL_QUEUE_MAXIMUM = MAXIMUM_RECORDS;
const MAXIMUM_RECORD_BYTES = 12 * 1024;
const EVENT = /^evt_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;
const HASH = /^sha256:[a-f0-9]{64}$/u;

export interface QueuedTerminalSkillTurn {
  provider: "claude" | "codex";
  providerSessionDigest: string;
  providerTurnDigest: string | null;
  contextEventId: string;
  turnEventId: string;
  start: TranscriptPosition | null;
  end: TranscriptPosition | null;
  enqueuedAt: string;
  repositoryRevision: string | null;
}

async function directory(root: string, create: boolean): Promise<string> {
  let path = resolve(root);
  for (const part of TERMINAL_SKILL_QUEUE.split("/")) {
    path = resolve(path, part);
    if (create)
      await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    const metadata = await lstat(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink())
      throw new Error("Unsafe skill queue directory.");
  }
  return path;
}

function validRecord(value: unknown): value is QueuedTerminalSkillTurn {
  const item = value as QueuedTerminalSkillTurn | null;
  return (
    item !== null &&
    typeof item === "object" &&
    (item.provider === "claude" || item.provider === "codex") &&
    HASH.test(item.providerSessionDigest) &&
    (item.providerTurnDigest === null || HASH.test(item.providerTurnDigest)) &&
    EVENT.test(item.contextEventId) &&
    EVENT.test(item.turnEventId) &&
    (item.repositoryRevision === null ||
      (typeof item.repositoryRevision === "string" &&
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(item.repositoryRevision))) &&
    (item.start === null || validTranscriptPosition(item.start)) &&
    (item.end === null || validTranscriptPosition(item.end)) &&
    typeof item.enqueuedAt === "string" &&
    Number.isFinite(Date.parse(item.enqueuedAt))
  );
}

/** Whether JSON is the record of the turn its file is named for. */
const recordOf = (name: string) => (value: unknown) =>
  validRecord(value) && name === `${value.contextEventId}.json`;

/**
 * The turns waiting in the queue, oldest first. An expired record is deleted, by design a day old
 * and no longer evidence. One that does not read is not taken for an expired one: it is moved
 * aside whole with its reason, so it leaves the queue without being lost (pli_da04f0ef).
 */
export async function queuedTerminalSkillTurns(
  root: string,
  now: Date,
): Promise<QueuedTerminalSkillTurn[]> {
  let base: string;
  try {
    base = await directory(root, false);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const result: QueuedTerminalSkillTurn[] = [];
  for (const name of (await readdir(base)).sort()) {
    if (/^\.[a-f0-9-]+\.tmp$/u.test(name)) {
      const path = resolve(base, name);
      const metadata = await lstat(path).catch(() => null);
      if (metadata !== null && now.getTime() - metadata.mtimeMs >= RETENTION_MS)
        await rm(path, { force: true });
      continue;
    }
    if (!/^evt_[A-Za-z0-9_-]+\.json$/u.test(name)) continue;
    const path = resolve(base, name);
    const seen = await inspectPrivate(
      root,
      TERMINAL_SKILL_QUEUE,
      name,
      MAXIMUM_RECORD_BYTES,
      recordOf(name),
    );
    if (seen.state === "absent") continue;
    const turn = seen.state === "read" ? (seen.value as QueuedTerminalSkillTurn) : null;
    // A producer can finish after the resident captured `now`. Leave future records untouched.
    if (turn !== null && Date.parse(turn.enqueuedAt) > now.getTime()) continue;
    const metadata = await lstat(path).catch(() => null);
    if (metadata === null || metadata.mtimeMs > now.getTime()) continue;
    if (seen.state === "unreadable")
      await setAsidePrivateRecord({
        root,
        directory: TERMINAL_SKILL_QUEUE,
        name,
        reason: seen.reason,
        inode: seen.inode,
      });
    else if (now.getTime() - Date.parse(turn!.enqueuedAt) < RETENTION_MS) result.push(turn!);
    else await rm(path, { force: true });
  }
  result.sort(
    (a, b) =>
      inOneOrder(a.enqueuedAt, b.enqueuedAt) || inOneOrder(a.contextEventId, b.contextEventId),
  );
  for (const item of result.splice(0, Math.max(0, result.length - MAXIMUM_RECORDS)))
    await removeTerminalSkillTurn(root, item.contextEventId);
  return result;
}

/**
 * ADR-0727: how long a queued turn waits before the resident drains the queue. Turns end every few
 * seconds while a team works; assessing them in one batch costs one cycle instead of one per turn.
 */
export const TERMINAL_SKILL_BATCH_MILLISECONDS = 10 * 60_000;

/**
 * When the queue is due: the oldest record's write time plus the batch delay, or null when the
 * queue is empty or absent. Reads names and metadata only, so the fence can call it at every wake.
 * A record that does not read still counts, so the drain moves it aside on time.
 */
export function terminalSkillQueueDueAt(root: string): number | null {
  let names: string[];
  try {
    names = readdirSync(resolve(root, TERMINAL_SKILL_QUEUE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let oldest: number | null = null;
  for (const name of names) {
    if (!/^evt_[A-Za-z0-9_-]+\.json$/u.test(name)) continue;
    let written: number;
    try {
      written = lstatSync(resolve(root, TERMINAL_SKILL_QUEUE, name)).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    oldest = oldest === null ? written : Math.min(oldest, written);
  }
  return oldest === null ? null : oldest + TERMINAL_SKILL_BATCH_MILLISECONDS;
}

export async function removeTerminalSkillTurn(root: string, contextEventId: string): Promise<void> {
  if (!EVENT.test(contextEventId)) return;
  await rm(resolve(await directory(root, false), `${contextEventId}.json`), { force: true });
}

/** Best effort hook ingress; paths and offsets stay in private, ignored state for at most a day. */
export async function enqueueTerminalSkillTurn(
  root: string,
  record: QueuedTerminalSkillTurn,
): Promise<void> {
  let temporary: string | undefined;
  try {
    if (!validRecord(record)) return;
    const base = await directory(root, true);
    temporary = resolve(base, `.${randomUUID()}.tmp`);
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    try {
      await handle.writeFile(`${JSON.stringify(record)}\n`);
    } finally {
      await handle.close();
    }
    // ADR-0727: the queue is due by time, and nothing a turn writes wakes a resting resident, so
    // the record that starts a batch asks for a cycle; one that joins a batch does not.
    const startsBatch = !(await readdir(base)).some((name) =>
      /^evt_[A-Za-z0-9_-]+\.json$/u.test(name),
    );
    // Atomic publish without replacement. A concurrent duplicate cannot rewrite a queued turn.
    await link(temporary, resolve(base, `${record.contextEventId}.json`));
    if (startsBatch) await requestKnowledgeResidentCycle(root);
  } catch {
    /* Skill telemetry cannot fail Stop. */
  } finally {
    if (temporary) await rm(temporary, { force: true }).catch(() => {});
  }
}
