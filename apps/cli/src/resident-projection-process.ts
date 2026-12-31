// The resident's side of the projection process (pli_6f743315): the refresh runs in a process of
// its own, because a refresh that shares the residents' event loop waits for every step of every
// repository's cycle between two of its own reads.
import { spawn, type ChildProcess } from "node:child_process";

import { KNOWLEDGE_BACKGROUND_TEXT as TEXT } from "./knowledge-background-text.js";
import { residentProcess, residentWorkerProgram } from "./resident-process.js";
import { ResidentProcessError } from "./resident-process-error.js";
import { receivedFailure } from "./resident-process-failure.js";
import { projectionWorkerCall } from "./resident-projection-launch.js";
import { PROJECTION_WORKER_FLAG, type ProjectionAnswer } from "./resident-projection-worker.js";
import { slowProjectionWatch, type SlowProjection } from "./slow-projection-watch.js";

/** Refreshes one repository's projections; `signal` ends the wait, not a refresh under way. */
export type RefreshProjections = (
  root: string,
  movedAt: Date,
  signal: AbortSignal,
) => Promise<void>;

export interface ResidentProjectionProcess {
  refresh: RefreshProjections;
  /** Ends the process; a refresh still waited for fails with `health_refresh_stopped`. */
  stop(): void;
}

const stoppedRefresh = () =>
  new ResidentProcessError("health_refresh_stopped", TEXT.refreshStopped);

/** A process of this CLI that gets a core on a busy host, whose errors reach the resident's log. */
function startProjectionWorker(): ChildProcess {
  const program = residentWorkerProgram(PROJECTION_WORKER_FLAG);
  if (program === null)
    throw new ResidentProcessError("health_refresh_entry_unknown", TEXT.refreshWithoutCommand);
  const { command, args } = projectionWorkerCall(program);
  return spawn(command, args, { stdio: ["ignore", "ignore", "inherit", "ipc"] });
}

/** Starts the projection process of one resident, which hears of a refresh that holds it long. */
export type StartResidentProjections = (
  onSlow: (slow: SlowProjection) => void,
) => ResidentProjectionProcess;

/**
 * One process for all repositories of this resident, started by the first refresh and again by the
 * next one after it ended. It serves the refreshes in the order they were asked for.
 */
export function residentProjectionProcess(
  onSlow: (slow: SlowProjection) => void,
  start: () => ChildProcess = startProjectionWorker,
): ResidentProjectionProcess {
  const slow = slowProjectionWatch(onSlow);
  const worker = residentProcess<ProjectionAnswer>({
    start,
    // A refresh is not cut short, so nothing is gained by waiting for one nobody reads.
    abandonedMilliseconds: 0,
    errors: {
      stopped: stoppedRefresh,
      unstarted: (cause) =>
        new ResidentProcessError(
          "health_refresh_process_unstarted",
          TEXT.refreshUnstarted(cause.code),
          { cause },
        ),
      ended: (code, signal) =>
        new ResidentProcessError(
          "health_refresh_process_ended",
          TEXT.refreshProcessEnded(code, signal),
        ),
    },
    message: ({ id }) => slow.answered(id),
    lost: () => slow.cleared(),
  });
  return {
    refresh: (root, movedAt, signal) =>
      worker.ask<void>({
        request: { root, movedAt: movedAt.toISOString() },
        signal,
        asked: (id) => slow.asked(id, root),
        heard(answer) {
          // One that was skipped is one its resident no longer waits for.
          if ("skipped" in answer) return null;
          return answer.ok ? { value: undefined } : { error: receivedFailure(answer.failure) };
        },
      }),
    // A bundle that a stopped process leaves half written is ended by the next look (ADR-1139).
    stop: worker.stop,
  };
}
