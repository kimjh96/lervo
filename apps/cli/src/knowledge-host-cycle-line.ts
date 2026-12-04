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
 */
export function knowledgeHostCycleLine(input: {
  repositoryRoot: string;
  result: unknown;
  cost: unknown;
  memory: KnowledgeHostCycleMemory;
}): string {
  return `${JSON.stringify({
    repositoryRoot: input.repositoryRoot,
    result: input.result,
    cost: input.cost,
    memory: { heapUsedBytes: input.memory.heapUsed, rssBytes: input.memory.rss },
  })}\n`;
}
