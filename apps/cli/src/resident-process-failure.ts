// An error as it crosses from a resident's process to the resident: all that its log line reads.

export interface ProcessFailure {
  name: string;
  code: string | null;
  message: string;
  /** Where it was thrown. */
  stack: string | null;
  /** SQLite's result code. */
  errcode: number | null;
  /** The signal that ended a process it waited for. */
  signal: string | null;
  /** The error behind it, without the one behind that: the line names two at most. */
  cause: ProcessFailure | null;
}

/** The failure as the process that met it sends it. */
export function sentFailure(error: unknown, behind = false): ProcessFailure {
  const { name, message, code, stack, errcode, signal, cause } = (error ?? {}) as Partial<
    NodeJS.ErrnoException & { errcode: unknown; signal: unknown }
  >;
  return {
    name: typeof name === "string" ? name : "Error",
    code: typeof code === "string" ? code : null,
    message: typeof message === "string" ? message : "",
    stack: typeof stack === "string" ? stack : null,
    errcode: typeof errcode === "number" ? errcode : null,
    signal: typeof signal === "string" ? signal : null,
    cause: behind || cause === undefined || cause === null ? null : sentFailure(cause, true),
  };
}

/** The failure as it was met, for the resident's log line to read. */
export function receivedFailure(failure: ProcessFailure): Error {
  const { message, name, stack, code, errcode, signal, cause } = failure;
  const error = new Error(message, cause === null ? {} : { cause: receivedFailure(cause) });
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
