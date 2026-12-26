// One workforce transition at a time (ADR-0986): what a transition answers when it cannot have it.
import { acquireTransitionLock } from "@lervo/project-storage";

import { AgentWorkforceError } from "./types.js";

const MESSAGES = {
  busy: "Another workforce transition is in progress.",
  unsafe: "The workforce lock file is unsafe.",
} as const;

/** Takes the lock at `path` or ends `workforce_busy` at once; the answer lets it go. */
export function acquireLock(path: string, now: Date): Promise<() => Promise<void>> {
  return acquireTransitionLock(path, now, {
    busy: (cause) => new AgentWorkforceError("workforce_busy", MESSAGES.busy, { cause }),
    unsafe: (cause) =>
      new AgentWorkforceError("workforce_state_invalid", MESSAGES.unsafe, { cause }),
    left: (remedy) => new AgentWorkforceError("workforce_lock_left", remedy, { remedy }),
  });
}
