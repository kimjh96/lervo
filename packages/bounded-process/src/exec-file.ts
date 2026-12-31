// Node's `execFile`, with a time limit that never loses an answer the process already gave
// (ADR-0892).
import {
  execFile as nodeExecFile,
  type ChildProcess,
  type ExecFileOptions,
} from "node:child_process";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";

/** How long a stopped process may take to end and close its output before the output is cut. */
const STOPPED_PROCESS_CLOSE_MS = 1_000;
/**
 * The part of a limit this process may be busy for before the process it runs is given that time
 * again. A pipe holds little, 64 KB on macOS and Linux, so a process with more to say waits until
 * this one reads, and that wait is not its own.
 */
const BUSY_SHARE_OF_LIMIT = 0.5;

/** How long a process stopped at its limit had. */
export interface StoppedAtLimit {
  readonly limitMs: number;
  /** What it was given beyond the limit, for the time this process was too busy to read it. */
  readonly grantedMs: number;
}

const stopped = new WeakMap<Error, StoppedAtLimit>();

/** What a failure of `execFile` was given when its limit stopped it; null for any other failure. */
export function stoppedAtLimit(error: unknown): StoppedAtLimit | null {
  return error instanceof Error ? (stopped.get(error) ?? null) : null;
}

type Output = string | Buffer;
type Callback = (error: Error | null, stdout: Output, stderr: Output) => void;

interface Call {
  file: string;
  args: readonly string[];
  options: ExecFileOptions;
  callback: Callback;
}

/** Reads `execFile`'s overloads: the arguments, the options, and the callback are each optional. */
function readCall(file: string, rest: readonly unknown[]): Call {
  const callback = rest.find((value): value is Callback => typeof value === "function");
  const args = rest.find((value): value is readonly string[] => Array.isArray(value));
  const options = rest.find(
    (value): value is ExecFileOptions =>
      typeof value === "object" && value !== null && !Array.isArray(value),
  );
  return {
    file,
    args: args ?? [],
    options: options ?? {},
    callback: callback ?? (() => undefined),
  };
}

/**
 * Node's own `timeout` closes the output before it stops the process. When this process was
 * blocked past the limit, that timer runs before the output is read, so a process that had already
 * answered and exited 0 came back as a success with empty output. Here the limit only stops the
 * process: an answer already written is still read, and output that had to be cut is an error with
 * `killed` true, never an answer.
 *
 * A process with a long answer cannot finish it while this process does not read. When this process
 * was busy for half of the limit or more, the process gets that time once more, at most one limit.
 */
function runWithinLimit(call: Call, limitMs: number): ChildProcess {
  let cut = false;
  let stop: StoppedAtLimit | null = null;
  let closing: NodeJS.Timeout | undefined;
  const child = nodeExecFile(
    call.file,
    call.args,
    { ...call.options, timeout: 0 },
    (error, stdout, stderr) => {
      clearTimeout(limit);
      clearTimeout(closing);
      const lost =
        cut && error === null
          ? Object.assign(new Error(`${call.file} output was cut at its limit`), { killed: true })
          : error;
      if (lost !== null && stop !== null) stopped.set(lost, stop);
      call.callback(lost, stdout, stderr);
    },
  );
  const stopNow = (grantedMs: number) => {
    stop = { limitMs, grantedMs };
    child.kill(call.options.killSignal);
    // A process it started can keep the output open after it ended itself.
    closing = setTimeout(() => {
      cut = true;
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, STOPPED_PROCESS_CLOSE_MS);
  };
  const started = performance.eventLoopUtilization();
  let limit = setTimeout(() => {
    const busyMs = performance.eventLoopUtilization(started).active;
    if (busyMs < limitMs * BUSY_SHARE_OF_LIMIT) return stopNow(0);
    const grantedMs = Math.ceil(Math.min(busyMs, limitMs));
    limit = setTimeout(() => stopNow(grantedMs), grantedMs);
  }, limitMs);
  return child;
}

function run(file: string, ...rest: unknown[]): ChildProcess {
  const call = readCall(file, rest);
  const limitMs = call.options.timeout ?? 0;
  return limitMs > 0
    ? runWithinLimit(call, limitMs)
    : nodeExecFile(call.file, call.args, call.options, call.callback);
}

/** As Node's: the promise carries `child`, and a rejection carries `stdout` and `stderr`. */
function runAsPromise(file: string, ...rest: unknown[]) {
  let child: ChildProcess | undefined;
  const answer = new Promise<{ stdout: Output; stderr: Output }>((resolve, reject) => {
    child = run(file, ...rest, (error: Error | null, stdout: Output, stderr: Output) => {
      if (error === null) resolve({ stdout, stderr });
      else reject(Object.assign(error, { stdout, stderr }));
    });
  });
  return Object.assign(answer, { child });
}

/** Takes the place of `execFile` from `node:child_process`, its `promisify` form included. */
export const execFile = Object.assign(run, {
  [promisify.custom]: runAsPromise,
}) as unknown as typeof nodeExecFile;
