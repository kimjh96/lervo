// The single-flight lease of the turn settlement worker, its launch from hooks, and the requests it
// drops without a record (event schema 12; context, reference, and turn evidence, "Turns that end
// without a Stop hook"). One worker runs at a time, so a request that keeps failing never stacks
// workers, and every drop is counted by reason.
import { terminalIntegrationDirectory } from "./terminal-integration-directory.js";
import { constants } from "node:fs";
import { open, readFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { launchDetachedKnowledgeWorker } from "./detached-knowledge-worker.js";
import {
  hasTerminalTurnSettlements,
  MAXIMUM_SETTLEMENT_ATTEMPTS,
  removeTerminalTurnSettlement,
  rewriteTerminalTurnSettlement,
  type TerminalTurnSettlementRequest,
} from "./terminal-turn-settlement.js";

const LEASE = ".worker-lease.json";
const DROPS = ".drops.json";
/** A lease older than this belongs to a worker that died without releasing it. */
const LEASE_MAXIMUM_AGE_MS = 10 * 60 * 1000;

/** Why a request was dropped without a record, as `.drops.json` counts them. */
export type TerminalTurnSettlementDrop = "writer_below_schema_12" | "attempts_exhausted";

/**
 * Starts the detached worker when any request waits, from the hook runtime only. A prompt, a
 * session start, and a Stop each call it, so a request whose worker never ran is picked up later.
 */
export async function launchTerminalTurnSettlements(
  root: string,
  executionRoot: string,
): Promise<boolean> {
  const entry = process.env.LERVO_TERMINAL_HOOK_RUNTIME;
  if (entry === undefined || !(await hasTerminalTurnSettlements(root))) return false;
  if (await liveSettlementLease(root, new Date())) return false;
  return launchDetachedKnowledgeWorker({ root: executionRoot, entry, args: ["settle-turns"] });
}

interface SettlementLease {
  pid: number;
  startedAt: string;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The lease file, or null when there is none. `lease` is null when its bytes are not a lease, such
 * as the empty file a worker leaves when it dies between creating the lease and writing it; its age
 * is then the file's own (pli_5b5e70e6). Any failure other than a missing file is thrown, so the
 * worker keeps it instead of reading the lease as held.
 */
async function readLease(
  directory: string,
): Promise<{ lease: SettlementLease | null; modifiedAt: number } | null> {
  let handle;
  try {
    handle = await open(
      resolve(directory, LEASE),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const modifiedAt = (await handle.stat()).mtimeMs;
    return { lease: parseLease(await handle.readFile("utf8")), modifiedAt };
  } finally {
    await handle.close();
  }
}

function parseLease(text: string): SettlementLease | null {
  let value: Partial<SettlementLease> | null;
  try {
    value = JSON.parse(text) as Partial<SettlementLease> | null;
  } catch {
    return null;
  }
  return value !== null &&
    Number.isSafeInteger(value.pid) &&
    typeof value.startedAt === "string" &&
    Number.isFinite(Date.parse(value.startedAt))
    ? { pid: value.pid!, startedAt: value.startedAt }
    : null;
}

/**
 * Whether a worker holds the lease that `readLease` found: its process runs and the lease is not
 * too old. A file that is not a lease is held only while younger than a lease may be, by its own
 * age, since a worker writes the lease right after creating it; older, it is stale like any other.
 */
function leaseHeld(found: NonNullable<Awaited<ReturnType<typeof readLease>>>, now: Date): boolean {
  const { lease } = found;
  if (lease === null) return now.getTime() - found.modifiedAt < LEASE_MAXIMUM_AGE_MS;
  return (
    now.getTime() - Date.parse(lease.startedAt) < LEASE_MAXIMUM_AGE_MS && processAlive(lease.pid)
  );
}

/**
 * Whether a worker holds the lease, for the launch only. A lease that does not read launches the
 * worker, whose own acquire then keeps that failure for the attention report.
 */
async function liveSettlementLease(root: string, now: Date): Promise<boolean> {
  try {
    const found = await readLease(
      await terminalIntegrationDirectory(root, "turn-settlements", false),
    );
    return found !== null && leaseHeld(found, now);
  } catch {
    return false;
  }
}

/**
 * Takes the single-flight lease for this process, or returns null when a live worker holds it. A
 * stale lease, including a file that is not a lease and is older than a lease may be, is replaced;
 * of two workers replacing it at once, the exclusive create admits one, and the other finds it
 * held. Any other failure, such as a directory it cannot create or a lease it cannot read or write,
 * is thrown: the worker keeps it for the attention report (pli_47954897), where reading it as held
 * would leave every request unsettled with no sign why. The returned function releases the lease if
 * it is still this process's.
 */
export async function acquireTerminalTurnSettlementLease(
  root: string,
  now = new Date(),
): Promise<(() => Promise<void>) | null> {
  const directory = await terminalIntegrationDirectory(root, "turn-settlements", true);
  const path = resolve(directory, LEASE);
  const found = await readLease(directory);
  if (found !== null) {
    if (leaseHeld(found, now)) return null;
    await rm(path, { force: true });
  }
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw error;
  }
  try {
    await handle.writeFile(
      `${JSON.stringify({ pid: process.pid, startedAt: now.toISOString() })}\n`,
    );
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await handle.close();
  }
  return async () => {
    if ((await readLease(directory))?.lease?.pid === process.pid) await rm(path, { force: true });
  };
}

/** Replaces `request` with one more failed attempt, or drops and counts it at the limit. */
export async function recordTerminalTurnSettlementFailure(
  root: string,
  request: TerminalTurnSettlementRequest,
): Promise<void> {
  const attempts = request.attempts + 1;
  if (attempts >= MAXIMUM_SETTLEMENT_ATTEMPTS) {
    await removeTerminalTurnSettlement(root, request.contextEventId);
    await countTerminalTurnSettlementDrops(root, "attempts_exhausted", 1);
    return;
  }
  await rewriteTerminalTurnSettlement(root, { ...request, attempts }).catch(() => {
    /* The request stays as it was; it is retried and still expires. */
  });
}

/** Requests dropped without a record, by reason, since the directory was created. */
export async function readTerminalTurnSettlementDrops(
  root: string,
): Promise<Record<TerminalTurnSettlementDrop, number>> {
  const empty = { writer_below_schema_12: 0, attempts_exhausted: 0 };
  try {
    const value = JSON.parse(
      await readFile(
        resolve(await terminalIntegrationDirectory(root, "turn-settlements", false), DROPS),
        "utf8",
      ),
    ) as Partial<Record<TerminalTurnSettlementDrop, unknown>>;
    return {
      writer_below_schema_12: Number.isSafeInteger(value.writer_below_schema_12)
        ? Number(value.writer_below_schema_12)
        : 0,
      attempts_exhausted: Number.isSafeInteger(value.attempts_exhausted)
        ? Number(value.attempts_exhausted)
        : 0,
    };
  } catch {
    return empty;
  }
}

/** Adds `count` drops for `reason`. Only the lease holder writes, so updates do not race. */
export async function countTerminalTurnSettlementDrops(
  root: string,
  reason: TerminalTurnSettlementDrop,
  count: number,
): Promise<void> {
  if (count <= 0) return;
  let temporary: string | undefined;
  try {
    const directory = await terminalIntegrationDirectory(root, "turn-settlements", true);
    const drops = await readTerminalTurnSettlementDrops(root);
    drops[reason] += count;
    temporary = resolve(directory, `.drops-${randomUUID()}.tmp`);
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(`${JSON.stringify(drops)}\n`);
    } finally {
      await handle.close();
    }
    await rename(temporary, resolve(directory, DROPS));
    temporary = undefined;
  } catch {
    /* A count is diagnostic only. */
  } finally {
    if (temporary !== undefined) await rm(temporary, { force: true }).catch(() => undefined);
  }
}
