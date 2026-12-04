// The host's own check slots (ADR-0717): the store in its default directory, with this host's
// parallelism for the default cap and its process table for liveness.
import { execFileSync } from "node:child_process";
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

/**
 * When a process started, as `ps` prints it, or null when `ps` cannot say. Two processes that
 * share an ID one after the other never share it, so it tells a shell from a reused ID.
 */
export function hostProcessStartedAt(pid: number): string | null {
  try {
    const started = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return started === "" ? null : started;
  } catch {
    return null;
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
