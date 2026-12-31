// A process a resident keeps beside itself for work its own event loop would hold (ADR-1110,
// ADR-1147): how it is started, asked, given up on, replaced after it ended, and ended with the
// resident. What is asked, and what an answer means, belongs to each process's own module.
import type { ChildProcess } from "node:child_process";

import type { ProgramCall } from "./resident-projection-launch.js";

/** The process's side of its channel to the resident: Node's own, when a resident started it. */
export type ResidentChannel = Pick<NodeJS.Process, "on" | "send">;

/** Every message of the process names the request it belongs to. */
interface ProcessMessage {
  id: number;
}

/** What a message means for the request it belongs to; null when more messages follow. */
export type Heard<Value> = { value: Value } | { error: Error } | null;

export interface ResidentProcess<Message extends ProcessMessage> {
  ask<Value>(input: {
    request: object;
    signal: AbortSignal;
    heard: (message: Message) => Heard<Value>;
    /** Told the request's number before the process gets it. */
    asked?: (id: number) => void;
  }): Promise<Value>;
  /** Ends the process; a request still waited for fails with `errors.stopped`. */
  stop(): void;
}

/** This CLI's own `knowledge worker` with `flag`; null when no `lervo` command started this one. */
export function residentWorkerProgram(flag: string): ProgramCall | null {
  const entry = process.env.LERVO_CLI_ENTRY;
  return entry === undefined
    ? null
    : { command: process.execPath, args: [entry, "knowledge", "worker", flag] };
}

/**
 * One process for every repository of a resident, started by the first request and again by the
 * next one after it ended. Every request waiting on a process that ended fails, and says why.
 */
export function residentProcess<Message extends ProcessMessage>(use: {
  start: () => ChildProcess;
  errors: {
    stopped: () => Error;
    unstarted: (cause: NodeJS.ErrnoException) => Error;
    ended: (code: number | null, signal: string | null) => Error;
  };
  /** How long a request whose signal aborted still waits for its answer; 0 waits for none. */
  abandonedMilliseconds: number;
  /** Told of every message, also one whose request nobody waits for any more. */
  message?: (message: Message) => void;
  /** Told once the process takes no more requests. */
  lost?: () => void;
}): ResidentProcess<Message> {
  const waiting = new Map<
    number,
    { hear: (message: Message) => void; fail: (error: Error) => void }
  >();
  let worker: ChildProcess | null = null;
  let lastId = 0;
  let stopped = false;

  const lose = (which: ChildProcess, failure: Error) => {
    if (worker !== which) return;
    worker = null;
    use.lost?.();
    for (const { fail } of [...waiting.values()]) fail(failure);
  };
  const running = (): ChildProcess => {
    if (worker !== null) return worker;
    const started = use.start();
    worker = started;
    started.on("message", (raw) => {
      const message = raw as Message;
      use.message?.(message);
      waiting.get(message.id)?.hear(message);
    });
    // Node gives a process it could not start no pid. Any other error leaves it running, and its
    // end is told by its exit alone, which says why; a closed channel comes before that exit.
    started.on("error", (error) => {
      if (started.pid === undefined) lose(started, use.errors.unstarted(error));
    });
    started.once("exit", (code, signal) => lose(started, use.errors.ended(code, signal)));
    return started;
  };

  return {
    ask: ({ request, signal, heard, asked }) =>
      new Promise((resolve, reject) => {
        if (stopped || signal.aborted) return reject(use.errors.stopped());
        const target = running();
        const id = (lastId += 1);
        // A request that finds the channel closed is one the process's exit answers.
        const send = (message: object) => target.send({ id, ...message }, () => undefined);
        let patience: ReturnType<typeof setTimeout> | undefined;
        const settle = (end: () => void) => {
          clearTimeout(patience);
          waiting.delete(id);
          signal.removeEventListener("abort", abandon);
          end();
        };
        const fail = (error: Error) => settle(() => reject(error));
        const abandon = () => {
          if (target.connected) send({ abandoned: true });
          if (use.abandonedMilliseconds === 0) fail(use.errors.stopped());
          else patience = setTimeout(() => fail(use.errors.stopped()), use.abandonedMilliseconds);
        };
        waiting.set(id, {
          fail,
          hear(message) {
            const end = heard(message);
            if (end === null) return;
            if ("error" in end) fail(end.error);
            else settle(() => resolve(end.value));
          },
        });
        signal.addEventListener("abort", abandon, { once: true });
        asked?.(id);
        send(request);
      }),
    stop() {
      stopped = true;
      const last = worker;
      if (last === null) return;
      // One that stands still would take no gentler signal and keep this resident from ending.
      last.kill("SIGKILL");
      lose(last, use.errors.stopped());
    },
  };
}
