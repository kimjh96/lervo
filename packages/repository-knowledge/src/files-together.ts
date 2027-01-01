/**
 * How many files of one write are at work at once. On macOS every changed file wakes the file event
 * service, changes made close together share one wake, and after enough wakes that service frees
 * nothing any more until it restarts (`pli_c5218330`). The bound keeps the open files few.
 */
const FILES_AT_ONCE = 16;

/**
 * Runs `work` for every item, several at once. After a failure it starts no other, waits for those
 * at work, so nothing of it still runs once it answers, and throws the first one.
 */
export async function forFilesTogether<T>(
  items: readonly T[],
  work: (item: T) => Promise<void>,
): Promise<void> {
  const rest = items.values();
  const failures: unknown[] = [];
  const worker = async () => {
    for (const item of rest) {
      try {
        await work(item);
      } catch (error) {
        failures.push(error);
      }
      if (failures.length > 0) return;
    }
  };
  await Promise.all(Array.from({ length: Math.min(FILES_AT_ONCE, items.length) }, worker));
  if (failures.length > 0) throw failures[0];
}
