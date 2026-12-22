// ADR-0875: the sessions' usage scan over the event store of the project this checkout is in,
// opened read-only so a report writes nothing.
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import { scanSessionUsage } from "@lervo/repository-knowledge-runtime";

/** The hosted sessions' usage of a window, from the project's event store. */
export async function readSessionUsage(
  root: string,
  window: Parameters<typeof scanSessionUsage>[1],
): Promise<ReturnType<typeof scanSessionUsage>> {
  const storage = await openReadOnlyProjectStorage(root);
  try {
    return scanSessionUsage(storage, window);
  } finally {
    await storage.close().catch(() => undefined);
  }
}
