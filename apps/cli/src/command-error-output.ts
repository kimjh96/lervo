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

/** The code a failure carries itself, never the `command_failed` fallback. */
function ownErrorCode(error: unknown): string | undefined {
  return error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.length > 0
    ? error.code
    : undefined;
}

/** The stable code of a failure, or `command_failed` when it carries none. */
export function errorCode(error: unknown): string {
  return ownErrorCode(error) ?? "command_failed";
}

function commandErrorEnvelope(error: unknown, warnings: readonly string[]): CommandErrorEnvelope {
  const issues =
    error !== null && typeof error === "object" && "issues" in error && Array.isArray(error.issues)
      ? { issues: [...error.issues] }
      : {};
  return {
    schemaVersion: 1,
    status: "failed",
    error: {
      code: errorCode(error),
      message: error instanceof Error ? error.message : String(error),
      ...issues,
      ...(error instanceof CommandFailure ? error.details : {}),
    },
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Writes a command failure. JSON callers receive one parseable envelope on
 * stdout and no unstructured stderr text; text callers receive the failure's
 * own code first, then the message, which already lists any structured
 * issues. A failure without a code prints its message alone, and a message
 * that already starts with its code (as Node's system errors do) is not
 * given it twice.
 */
export function writeCommandError(
  io: CliIo,
  error: unknown,
  options: { json: boolean; prefix?: string; warnings?: readonly string[] },
): void {
  if (options.json) {
    io.stdout(`${JSON.stringify(commandErrorEnvelope(error, options.warnings ?? []), null, 2)}\n`);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  const code = ownErrorCode(error);
  const lead = code === undefined || message.startsWith(code) ? "" : `${code}: `;
  io.stderr(`${lead}${options.prefix ?? ""}${message}\n`);
}
