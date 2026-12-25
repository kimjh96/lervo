// The host's own check slots (ADR-0717): the store in its default directory, with this host's
// parallelism for the default cap and its process table for liveness.
import { availableParallelism } from "node:os";

import {
  type CheckSlotStore,
  defaultCheckSlotDirectory,
  openCheckSlotStore,
} from "./check-slot-store.js";

/** Whether a process runs on this host; one owned by another user still runs. */
export function hostProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function openHostCheckSlots(
  directory: string = defaultCheckSlotDirectory(),
): CheckSlotStore {
  return openCheckSlotStore({
    directory,
    parallelism: availableParallelism(),
    alive: hostProcessAlive,
  });
}
