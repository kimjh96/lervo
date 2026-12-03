// ADR-0693: how far agent memory capture is behind, read without changing the queue, so that a
// capture that stays behind is shown rather than left to be noticed by missing memory.
import { readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { readPrivate } from "./instruction-capture-private-file.js";
import {
  AGENT_MEMORY_ABANDONED,
  AGENT_MEMORY_QUEUE,
  AGENT_MEMORY_UNREADABLE,
} from "./agent-memory-queue.js";

const RECORD = /^evt_[\w-]+\.json$/u;

export interface AgentMemoryBacklog {
  /** Turns waiting for capture. */
  queued: number;
  /** When the oldest of them ended; null when none waits or none reads. */
  oldestEnqueuedAt: string | null;
  /** Records set aside since `setAsideSince`: ones that did not read, and turns no call settled. */
  unreadable: number;
  abandoned: number;
  /** When the newest of those was set aside; null when none was. */
  newestSetAsideAt: string | null;
}

async function names(root: string, directory: string): Promise<string[]> {
  try {
    return (await readdir(resolve(root, directory))).filter((name) => RECORD.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** When each record was set aside: the move stamps the record's modification time. */
async function setAsideTimes(root: string, directory: string, since: Date): Promise<Date[]> {
  const times: Date[] = [];
  for (const name of await names(root, directory)) {
    const at = await stat(resolve(root, directory, name)).then(
      (observed) => observed.mtime,
      () => null,
    );
    if (at !== null && at >= since) times.push(at);
  }
  return times;
}

/**
 * The capture queue as it stands, and the records set aside since `setAsideSince`. Records are
 * only read: one that does not read counts as queued with no known time, and the next cycle sets
 * it aside.
 */
export async function readAgentMemoryBacklog(
  root: string,
  setAsideSince: Date,
): Promise<AgentMemoryBacklog> {
  const queued = await names(root, AGENT_MEMORY_QUEUE);
  let oldest: string | null = null;
  for (const name of queued) {
    const record = (await readPrivate(resolve(root, AGENT_MEMORY_QUEUE, name))) as {
      enqueuedAt?: unknown;
    } | null;
    const at = record?.enqueuedAt;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    if (oldest === null || at < oldest) oldest = at;
  }
  const unreadable = await setAsideTimes(root, AGENT_MEMORY_UNREADABLE, setAsideSince);
  const abandoned = await setAsideTimes(root, AGENT_MEMORY_ABANDONED, setAsideSince);
  const newest = [...unreadable, ...abandoned].sort((a, b) => b.getTime() - a.getTime())[0];
  return {
    queued: queued.length,
    oldestEnqueuedAt: oldest,
    unreadable: unreadable.length,
    abandoned: abandoned.length,
    newestSetAsideAt: newest === undefined ? null : newest.toISOString(),
  };
}
