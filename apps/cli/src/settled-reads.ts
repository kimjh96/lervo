/**
 * Awaits every read, then rejects with the first that failed. `Promise.all` rejects at the first
 * failure while the other reads still run, so a command that refuses could return while one of
 * them, such as the rule set build that writes `delivery/repository-rules.json`, keeps writing
 * under the state directory after it.
 */
export async function settledReads<T extends unknown[]>(reads: {
  [K in keyof T]: Promise<T[K]>;
}): Promise<T> {
  const results = await Promise.allSettled(reads);
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failed !== undefined) throw failed.reason;
  return results.map((result) => (result as PromiseFulfilledResult<unknown>).value) as T;
}
