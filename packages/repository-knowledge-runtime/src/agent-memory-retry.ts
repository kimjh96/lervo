/** When a judgment of an entry that did not finish runs again: after a wait that doubles. */
const RETRY_FIRST_MS = 10 * 60_000;
const RETRY_LONGEST_MS = 24 * 3_600_000;

export interface AgentMemoryRetry {
  attempts: number;
  retryAt: string;
}

export function failedOnceMore(before: AgentMemoryRetry | undefined, now: Date): AgentMemoryRetry {
  const attempts = (before?.attempts ?? 0) + 1;
  const wait = Math.min(RETRY_FIRST_MS * 2 ** (attempts - 1), RETRY_LONGEST_MS);
  return { attempts, retryAt: new Date(now.getTime() + wait).toISOString() };
}

export function waitsToRetry(failed: AgentMemoryRetry | undefined, now: Date): boolean {
  return failed !== undefined && Date.parse(failed.retryAt) > now.getTime();
}
