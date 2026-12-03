// pli_e0cb9916: how far the project's work records go when a session is launched, so that session's
// first read of its agent's other records starts at a place in the store's order, never at a clock.
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

/**
 * The number of work-record changes the project's store holds now, or null when it cannot be read.
 * A launch that cannot read it records none, and its session's first read falls back to its time.
 */
export async function workChangesOf(repositoryRoot: string): Promise<number | null> {
  try {
    const storage = await openReadOnlyProjectStorage(repositoryRoot);
    try {
      return readWorkLedger(storage).changes;
    } finally {
      await storage.close();
    }
  } catch {
    return null;
  }
}
