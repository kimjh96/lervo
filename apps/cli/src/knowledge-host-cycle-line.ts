/** The whole process's memory when a cycle line is written; see `cycle-cost.md`. */
export interface KnowledgeHostCycleMemory {
  heapUsed: number;
  rss: number;
}

/**
 * One host-resident cycle's output line: `{ repositoryRoot, result, cost, memory }`. `memory` is the
 * V8 heap in use and the resident set size at the moment the line is written. It is read inside
 * the process, so a swapped-out page cannot hide heap growth, while the heap figure still holds
 * garbage not yet collected; the lowest values over many cycles approximate the retained heap.
 * Observation never fails a cycle: a memory read that throws leaves `memory` null.
 */
export function knowledgeHostCycleLine(input: {
  repositoryRoot: string;
  result: unknown;
  cost: unknown;
  readMemory: () => KnowledgeHostCycleMemory;
}): string {
  let memory: { heapUsedBytes: number; rssBytes: number } | null;
  try {
    const read = input.readMemory();
    memory = { heapUsedBytes: read.heapUsed, rssBytes: read.rss };
  } catch {
    memory = null;
  }
  return `${JSON.stringify({
    repositoryRoot: input.repositoryRoot,
    result: input.result,
    cost: input.cost,
    memory,
  })}\n`;
}
