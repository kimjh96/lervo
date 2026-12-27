// The runner of a wait an agent handed Lervo (ADR-0730). It runs the agent's program apart from the
// agent's session, so the program outlives a provider that rests and ends. It carries Lervo's
// background mark, so the session host never ends it or what it starts. When the program ends, it
// writes how, and then the wait's end, which calls the worker. The core writes that end from the
// exit file when the runner could not.
//
// It lives for the whole wait, up to a day, once per wait, so the CLI's entry runs it before it
// loads the CLI, and it imports Node and these files only (pli_0a33418a: the whole CLI took 66 MB
// per wait). It writes the end through a short `lervo work wait-end`, which opens the store.
import { spawn, type ChildProcess } from "node:child_process";
import { open } from "node:fs/promises";

import { hostProcessStartedAt } from "./check-slot-host.js";
import {
  exitPath,
  outputPath,
  readJson,
  requestPath,
  runnerPath,
  writeJson,
  type HandedRunExit,
  type HandedRunRequest,
} from "./work-wait-run-files.js";

/** How long a program ended at its deadline gets before it is killed. */
export const RUN_KILL_GRACE_MS = 10_000;
/** Each try to write the end waits this long after the one before; the core then takes over. */
const END_RETRY_MS: readonly number[] = [0, 1_000, 3_000];

export interface RunnerPorts {
  now(): Date;
  /** Tells the process that started the runner one line: `started`, or `failed <code>`. */
  tell(line: string): void;
  /** Writes the wait's end; it throws when the records cannot take it. */
  end(request: HandedRunRequest, exit: HandedRunExit): Promise<void>;
  /** How long a program ended at its deadline gets before it is killed. */
  readonly killGraceMs?: number;
  /** How long each try to write the end waits after the one before. */
  readonly endRetryMs?: readonly number[];
  /**
   * Registers what stops the program when nobody waits for it any more: the core, or the command
   * whose wait could not be written, sends the runner `SIGTERM`, as often as it looks. Answers how
   * to stop listening. Tests call it themselves.
   */
  readonly onStop?: (stop: () => void) => () => void;
  /**
   * Arms the deadline: calls `fire` once `ms` have passed, and answers how to disarm it. Tests fire
   * it themselves once the program has started, since a real deadline races the program's start.
   */
  readonly atDeadline?: (fire: () => void, ms: number) => () => void;
}

function armDeadline(fire: () => void, ms: number): () => void {
  const timer = setTimeout(fire, ms);
  return () => clearTimeout(timer);
}

/** Signals the program's process group, which it leads; nothing when it is gone. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // It ended already.
  }
}

/** Takes every `SIGTERM` the runner gets as a request to stop its program. */
function listenForStop(stop: () => void): () => void {
  process.on("SIGTERM", stop);
  return () => process.off("SIGTERM", stop);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Writes the end, tried a few times; a miss is left to the core, which reads the exit file. */
async function writeEnd(ports: RunnerPorts, request: HandedRunRequest, exit: HandedRunExit) {
  for (const wait of ports.endRetryMs ?? END_RETRY_MS) {
    await pause(wait);
    try {
      return await ports.end(request, exit);
    } catch {
      // The store was busy or unreadable: try again, and then leave it to the core.
    }
  }
}

/**
 * Runs the program `directory`'s request names, and answers the runner's exit code. It tells its
 * starter `started` only once the program runs and its own identity is written, so a wait never
 * begins for a runner the core cannot find.
 */
export async function runHandedProgram(directory: string, ports: RunnerPorts): Promise<number> {
  const request = await readJson<HandedRunRequest>(requestPath(directory));
  const [program, ...args] = request?.program ?? [];
  if (request === null || program === undefined) {
    ports.tell("failed work_wait_request_unreadable");
    return 1;
  }
  // These times tell it from a later process of the same number, before anyone signals it.
  await writeJson(runnerPath(directory), {
    identity: { ...request.host, pid: process.pid },
    startedAt: ports.now().toISOString(),
    processStartedAt: hostProcessStartedAt(process.pid),
  });
  const output = await open(outputPath(directory), "a", 0o600);
  const child = spawn(program, args, {
    cwd: request.cwd,
    detached: true,
    stdio: ["ignore", output.fd, output.fd],
    env: process.env,
  });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const failed = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
    child.once("spawn", () => resolve(null));
    child.once("error", resolve);
  });
  if (failed !== null) {
    await output.close();
    ports.tell(`failed ${failed.code ?? "work_wait_spawn_failed"}`);
    return 1;
  }
  let timedOut = false;
  let kill: NodeJS.Timeout | undefined;
  // The program's whole group is asked to end, and killed if it is still there after the grace.
  const end = () => {
    if (kill !== undefined) return;
    signalGroup(child, "SIGTERM");
    kill = setTimeout(() => signalGroup(child, "SIGKILL"), ports.killGraceMs ?? RUN_KILL_GRACE_MS);
  };
  // Nobody waits for it any more: its wait ended, was replaced, or was never written (Bora, #1225).
  // Every `SIGTERM` is taken, not only the first: a second one would otherwise end the runner, and
  // with it the kill that follows, so a program that ignores `SIGTERM` would run on unwatched.
  const unlisten = (ports.onStop ?? listenForStop)(end);
  ports.tell("started");
  const disarm = (ports.atDeadline ?? armDeadline)(
    () => {
      timedOut = true;
      end();
    },
    Math.max(0, Date.parse(request.until) - ports.now().getTime()),
  );
  const { code, signal } = await exited;
  unlisten();
  disarm();
  clearTimeout(kill);
  await output.close();
  const exit: HandedRunExit = {
    exitCode: code,
    signal,
    endedAt: ports.now().toISOString(),
    timedOut,
  };
  await writeJson(exitPath(directory), exit);
  await writeEnd(ports, request, exit);
  return 0;
}

/**
 * Writes the wait's end through `lervo work wait-end`, the CLI that started this runner, which opens
 * the store for that one write and ends. It throws when that CLI is unknown or does not end with 0,
 * so the runner tries again and then leaves the end to the core.
 */
function endThroughCli(directory: string, cwd: string): Promise<void> {
  const entry = process.env.LERVO_CLI_ENTRY;
  if (entry === undefined) return Promise.reject(new Error("work_wait_entry_unknown"));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, "work", "wait-end", directory], {
      cwd,
      stdio: "ignore",
      env: process.env,
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`work_wait_end_failed ${code ?? "signal"}`)),
    );
  });
}

/** `lervo work wait-runner <directory>`: the runner's own process, started by `lervo work wait`. */
export async function runWaitRunnerProcess(directory: string): Promise<number> {
  return runHandedProgram(directory, {
    now: () => new Date(),
    tell: (line) => {
      process.stdout.write(`${line}\n`);
    },
    end: (request) => endThroughCli(directory, request.root),
  });
}
