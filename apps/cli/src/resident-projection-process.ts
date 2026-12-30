// The resident's side of the projection process (pli_6f743315): the refresh runs in a process of
// its own, because a refresh that shares the residents' event loop waits for every step of every
// repository's cycle between two of its own reads.
import { spawn, type ChildProcess } from "node:child_process";

import { KNOWLEDGE_BACKGROUND_TEXT as TEXT } from "./knowledge-background-text.js";
import { projectionWorkerCall } from "./resident-projection-launch.js";
import { PROJECTION_WORKER_FLAG } from "./resident-projection-worker.js";
import type {
  ProjectionAnswer,
  ProjectionFailure,
  ProjectionRequest,
} from "./resident-projection-worker.js";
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

/** Why a refresh got no answer. Its message is Lervo's own, so the resident's log line shows it. */
class HealthRefreshProcessError extends Error {
  constructor(
    readonly code:
      | "health_refresh_stopped"
      | "health_refresh_entry_unknown"
      | "health_refresh_process_unstarted"
      | "health_refresh_process_ended",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "HealthRefreshProcessError";
  }
}
const stoppedRefresh = () =>
  new HealthRefreshProcessError("health_refresh_stopped", TEXT.refreshStopped);
const unstartedProcess = (cause: NodeJS.ErrnoException) =>
  new HealthRefreshProcessError(
    "health_refresh_process_unstarted",
    TEXT.refreshUnstarted(cause.code),
    { cause },
  );
const endedProcess = (code: number | null, signal: string | null) =>
  new HealthRefreshProcessError(
    "health_refresh_process_ended",
    TEXT.refreshProcessEnded(code, signal),
  );

/** A process of this CLI that gets a core on a busy host, whose errors reach the resident's log. */
function startProjectionWorker(): ChildProcess {
  const entry = process.env.LERVO_CLI_ENTRY;
  if (entry === undefined)
    throw new HealthRefreshProcessError("health_refresh_entry_unknown", TEXT.refreshWithoutCommand);
  const { command, args } = projectionWorkerCall({
    command: process.execPath,
    args: [entry, "knowledge", "worker", PROJECTION_WORKER_FLAG],
  });
  return spawn(command, args, { stdio: ["ignore", "ignore", "inherit", "ipc"] });
}

/** The failure as the refresh met it, for the resident's log line to read. */
function failureOf(failure: ProjectionFailure): Error {
  const { message, name, stack, code, errcode, signal, cause } = failure;
  const error = new Error(message, cause === null ? {} : { cause: failureOf(cause) });
  error.name = name;
  // Its own stack names this function, which threw nothing.
  error.stack = stack ?? "";
  return Object.assign(
    error,
    code === null ? {} : { code },
    errcode === null ? {} : { errcode },
    signal === null ? {} : { signal },
  );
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
  const waiting = new Map<number, (failure: Error | null) => void>();
  const slow = slowProjectionWatch(onSlow);
  let worker: ChildProcess | null = null;
  let lastId = 0;
  let stopped = false;

  /** The process takes no more requests; each refresh waiting on it fails with `failure`. */
  const lose = (which: ChildProcess, failure: Error) => {
    if (worker !== which) return;
    worker = null;
    slow.cleared();
    for (const settle of [...waiting.values()]) settle(failure);
  };
  const running = (): ChildProcess => {
    if (worker !== null) return worker;
    const started = start();
    worker = started;
    started.on("message", (message) => {
      const answer = message as ProjectionAnswer;
      slow.answered(answer.id);
      // One that was skipped is one its resident no longer waits for.
      if (!("skipped" in answer))
        waiting.get(answer.id)?.(answer.ok ? null : failureOf(answer.failure));
    });
    // Node gives a process it could not start no pid. Any other error leaves it running, and its
    // end is told by its exit alone, which says why; a closed channel comes before that exit.
    started.on("error", (error) => {
      if (started.pid === undefined) lose(started, unstartedProcess(error));
    });
    started.once("exit", (code, signal) => lose(started, endedProcess(code, signal)));
    return started;
  };

  return {
    refresh: (root, movedAt, signal) =>
      new Promise((resolve, reject) => {
        if (stopped || signal.aborted) return reject(stoppedRefresh());
        const target = running();
        const id = (lastId += 1);
        // A request that finds the channel closed is one the process's exit answers.
        const send = (request: ProjectionRequest) => target.send(request, () => undefined);
        const abandon = () => {
          waiting.get(id)?.(stoppedRefresh());
          if (target.connected) send({ id, abandoned: true });
        };
        waiting.set(id, (failure) => {
          waiting.delete(id);
          signal.removeEventListener("abort", abandon);
          if (failure === null) resolve();
          else reject(failure);
        });
        signal.addEventListener("abort", abandon, { once: true });
        slow.asked(id, root);
        send({ id, root, movedAt: movedAt.toISOString() });
      }),
    stop: () => {
      stopped = true;
      const last = worker;
      if (last === null) return;
      // One that stands still would take no gentler signal and keep this resident from ending. A
      // bundle it leaves half written is ended by the next look (ADR-1139).
      last.kill("SIGKILL");
      lose(last, stoppedRefresh());
    },
  };
}
