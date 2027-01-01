import type { CliIo } from "./types.js";

/** A command failure whose structured details must survive JSON output. */
export class CommandFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "CommandFailure";
  }
}

/** The code of a command line its command does not take, when the command names no code of its own. */
const COMMAND_ARGUMENTS_INVALID = "command_arguments_invalid";

/** The code of a failure that carries none, when the command names none of its own. */
const COMMAND_FAILED = "command_failed";

/** What Node's `parseArgs` puts before the name of each command-line fault it throws. */
const PARSE_ARGUMENTS_CODE_PREFIX = "ERR_PARSE_ARGS_";

/** A command line its command does not take. It is the one failure the usage text answers. */
export class CommandUsageError extends CommandFailure {
  constructor(message: string, options: ErrorOptions & { readonly code?: string } = {}) {
    super(options.code ?? COMMAND_ARGUMENTS_INVALID, message, {}, options);
    this.name = "CommandUsageError";
  }
}

interface CommandErrorEnvelope {
  schemaVersion: 1;
  status: "failed";
  error: {
    code: string;
    message: string;
    issues?: unknown[];
    [detail: string]: unknown;
  };
  /** What a text caller is told on stderr beside the failure; left out when there is nothing. */
  warnings?: readonly string[];
}

/** The code a failure carries itself, or undefined when it carries none. */
function ownErrorCode(error: unknown): string | undefined {
  return error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.length > 0
    ? error.code
    : undefined;
}

/** The stable code of a failure, or `fallback` when it carries none. */
export function errorCode(error: unknown, fallback: string = COMMAND_FAILED): string {
  return ownErrorCode(error) ?? fallback;
}

/** Whether the command line itself was wrong, so the usage is the next step. */
export function isUsageError(error: unknown): boolean {
  return (
    error instanceof CommandUsageError ||
    ownErrorCode(error)?.startsWith(PARSE_ARGUMENTS_CODE_PREFIX) === true
  );
}

/** A code that holds no path and no words: one Lervo names, or one of Node's such as `ENOENT`. */
const PUBLIC_CODE = /^[A-Za-z][A-Za-z0-9_]{0,127}$/u;

/** The code of a failure when it may be shown by itself, or `fallback`. */
export function publicErrorCode(error: unknown, fallback: string): string {
  const own = ownErrorCode(error);
  return own !== undefined && PUBLIC_CODE.test(own) ? own : fallback;
}

/**
 * The failure to write when `error` may name a private path or hold a provider's own words: its
 * code, or `code` when it carries none that may be shown, with `message` in place of its message.
 * A wrong command line keeps its own words, because they say only what the caller typed.
 */
export function withheldFailure(error: unknown, code: string, message: string): unknown {
  if (isUsageError(error)) return error;
  return new CommandFailure(publicErrorCode(error, code), message);
}

function commandErrorEnvelope(
  error: unknown,
  { fallbackCode, warnings = [] }: CommandErrorOptions,
): CommandErrorEnvelope {
  const issues =
    error !== null && typeof error === "object" && "issues" in error && Array.isArray(error.issues)
      ? { issues: [...error.issues] }
      : {};
  return {
    schemaVersion: 1,
    status: "failed",
    error: {
      code: errorCode(error, fallbackCode),
      message: error instanceof Error ? error.message : String(error),
      ...issues,
      ...(error instanceof CommandFailure ? error.details : {}),
    },
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/** `<code>: <prefix><message>`; a message that opens with its code, as Node's do, names it once. */
function failureLine(error: unknown, prefix: string, fallbackCode?: string): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = errorCode(error, fallbackCode);
  const words = message.startsWith(code)
    ? message.slice(code.length).replace(/^:\s*/u, "")
    : message;
  return `${prefix}${words}` === "" ? code : `${code}: ${prefix}${words}`;
}

interface CommandErrorOptions {
  /** Write the failure as JSON on stdout. */
  readonly json?: boolean;
  /** The command's usage, printed only after a wrong command line; a function is asked only then. */
  readonly usage?: string | (() => string);
  /** What the command was doing, said between the code and the message. */
  readonly prefix?: string;
  /** The command's own code for a failure that carries none. */
  readonly fallbackCode?: string;
  /** Lines said beside the failure, each with its own code first. */
  readonly warnings?: readonly string[];
}

function usageLines(usage: CommandErrorOptions["usage"]): string {
  if (usage === undefined) return "";
  return `${(typeof usage === "string" ? usage : usage()).trimEnd()}\n`;
}

/**
 * Writes a command failure; every command's failure leaves through here (ADR-1032). JSON callers
 * receive one parseable envelope on stdout and no unstructured stderr text. Text callers receive
 * the fixed code first, the same one JSON names, then the message. The usage follows only when
 * the command line was wrong, because it answers no other failure and buries its code. A warning
 * comes after the failure it is said beside, so the failure's code stays first.
 */
export function writeCommandError(
  io: Pick<CliIo, "stdout" | "stderr">,
  error: unknown,
  options: CommandErrorOptions,
): void {
  if (options.json === true) {
    io.stdout(`${JSON.stringify(commandErrorEnvelope(error, options), null, 2)}\n`);
    return;
  }
  const line = failureLine(error, options.prefix ?? "", options.fallbackCode);
  const usage = isUsageError(error) ? usageLines(options.usage) : "";
  const beside = (options.warnings ?? []).map((warning) => `${warning}\n`).join("");
  io.stderr(`${line}\n${beside}${usage}`);
}
