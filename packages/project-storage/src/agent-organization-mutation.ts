// One change of the agent organization at a time, whichever surface makes it.
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import { openProjectStorage } from "./bootstrap.js";
import { resolveRepositoryCoordinationHome } from "./coordination-home.js";
import { COORDINATION_DIRECTORY_MODE } from "./coordination-marker.js";
import { acquireTransitionLock, type TransitionLockFailures } from "./transition-file-lock.js";
import { ProjectStorageError } from "./types.js";

const ORGANIZATION_LOCK = "agent-organization.lock";

const MESSAGES = {
  busy: "Another organization transition is in progress. Try again when it ends.",
  unsafe: (path: string) =>
    `The organization lock is not a plain file that Lervo wrote. Look at ${path}, remove it, and try again.`,
} as const;

const failuresOf = (path: string): TransitionLockFailures => ({
  busy: (cause) => new ProjectStorageError("coordination_busy", MESSAGES.busy, { cause }),
  unsafe: (cause) =>
    new ProjectStorageError("coordination_home_invalid", MESSAGES.unsafe(path), {
      cause,
      remedy: MESSAGES.unsafe(path),
    }),
  left: (remedy) => new ProjectStorageError("coordination_lock_left", remedy, { remedy }),
});

export async function mutateAgentOrganization<T>(
  root: string,
  operation: (storage: Awaited<ReturnType<typeof openProjectStorage>>) => Promise<T>,
): Promise<T> {
  const home = await resolveRepositoryCoordinationHome(root);
  await mkdir(home.locks, { recursive: true, mode: COORDINATION_DIRECTORY_MODE });
  const path = resolve(home.locks, ORGANIZATION_LOCK);
  const release = await acquireTransitionLock(path, new Date(), failuresOf(path));
  let storage: Awaited<ReturnType<typeof openProjectStorage>> | undefined;
  try {
    storage = await openProjectStorage(root);
    return await operation(storage);
  } finally {
    await storage?.close();
    await release();
  }
}
