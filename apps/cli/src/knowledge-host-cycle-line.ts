import type { ResidentLogConditions } from "./resident-log-conditions.js";
import type { ResidentLogStamp } from "./resident-log-stamp.js";

/** The whole process's memory when a cycle line is written; see `cycle-cost.md`. */
export interface KnowledgeHostCycleMemory {
  heapUsed: number;
  rss: number;
}

/**
 * One host-resident cycle's output line: `{ at, pid, cliVersion, repositoryRoot, result, cost, memory, conditions }`,
 * led by the stamp of the process that wrote it. `memory` is the
 * V8 heap in use and the resident set size at the moment the line is written. It is read inside
 * the process, so a swapped-out page cannot hide heap growth, while the heap figure still holds
 * garbage not yet collected; the lowest values over many cycles approximate the retained heap.
 * `conditions` is what the failure lines carry too, so a slow run can be compared with a normal one.
 * Observation never fails a cycle: a memory read that throws leaves `memory` null.
 */
export function knowledgeHostCycleLine(input: {
  stamp: ResidentLogStamp;
  repositoryRoot: string;
  result: unknown;
  cost: unknown;
  readMemory: () => KnowledgeHostCycleMemory;
  conditions: ResidentLogConditions;
}): string {
  let memory: { heapUsedBytes: number; rssBytes: number } | null;
  try {
    const read = input.readMemory();
    memory = { heapUsedBytes: read.heapUsed, rssBytes: read.rss };
  } catch {
    memory = null;
  }
  return `${JSON.stringify({
    ...input.stamp,
    repositoryRoot: input.repositoryRoot,
    result: input.result,
    cost: input.cost,
    memory,
    conditions: input.conditions,
  })}\n`;
}
