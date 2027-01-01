import { CommandFailure } from "./command-error-output.js";
import type { CliIo } from "./types.js";

export interface CapturedCommand {
  code: number;
  value: Record<string, unknown> | null;
  error: string;
}

/** Runs a CLI command in this process and reads the JSON it printed. */
export async function capture(
  run: (io: CliIo) => Promise<number>,
  cwd: string,
): Promise<CapturedCommand> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await run({
    cwd,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  });
  const text = stdout.join("").trim();
  let value: Record<string, unknown> | null = null;
  if (text !== "") {
    try {
      value = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {
        code: 1,
        value: null,
        error: stderr.join("").trim() || "The command returned invalid JSON.",
      };
    }
  }
  return { code, value, error: stderr.join("").trim() };
}

/** Keeps a captured command's error code, such as a materialization marker refusal. */
export function capturedFailure(result: CapturedCommand, fallback: string): Error {
  const envelope = record(result.value?.error);
  const message =
    (typeof envelope?.message === "string" ? envelope.message : null) ?? (result.error || fallback);
  return typeof envelope?.code === "string"
    ? new CommandFailure(envelope.code, message)
    : new Error(message);
}

/** The value as a JSON object, or null when it is none. */
export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
