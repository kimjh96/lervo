// What a coordination lock says of its holder, and what is told of a lock nobody can judge.
import { ProjectStorageError } from "./types.js";

export const HOLDER_MESSAGES = {
  unnamedHolder: "a process it does not name",
  holder: (processId: number) => `process ${processId}`,
  left: (since: Date, holder: string, path: string) =>
    `A repository coordination lock from ${since.toISOString()} is still there, held by ${holder}, ` +
    `and Lervo cannot tell whether that is still at work. If no Lervo process is, remove ${path} and try again.`,
} as const;

/** The fields a lock was written with; none when it is empty or damaged. */
export function parseHolder(text: string): Record<string, unknown> {
  try {
    return (JSON.parse(text) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

export function holderProcess(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function holderTime(value: unknown): number | null {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : null;
}

/** Whether no process has this number now. One that belongs to another user still counts as there. */
export function processEnded(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The failure for a lock whose holder cannot be judged: who, since when, and the next step. */
export function lockLeft(since: number, holder: string, path: string): ProjectStorageError {
  const remedy = HOLDER_MESSAGES.left(new Date(since), holder, path);
  return new ProjectStorageError("coordination_lock_left", remedy, { remedy });
}
