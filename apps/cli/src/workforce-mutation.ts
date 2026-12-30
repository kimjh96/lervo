import type { WorkforceEvent } from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";

import { resolveCommandRoots } from "./terminal-roots.js";
import { recordWorkforceEvent } from "./workforce-events.js";

/**
 * Runs `operation` on the workforce of the checkout at `root`. Its records live in the coordination
 * home every checkout of the repository shares, so their events go to the repository's own store,
 * also from a linked worktree: a store there is deleted with it, and nothing reads it.
 */
export async function mutateWorkforceState<T>(
  root: string,
  operation: (recordEvent: (event: WorkforceEvent) => void) => Promise<T>,
): Promise<T> {
  const { evidenceRoot } = await resolveCommandRoots(root);
  const storage = await openProjectStorage(evidenceRoot);
  try {
    return await operation((event) => recordWorkforceEvent(storage, event));
  } finally {
    await storage.close();
  }
}
