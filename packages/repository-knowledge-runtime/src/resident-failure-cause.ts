import { unclassifiedFailureCause } from "@lervo/repository-knowledge";

const SIGNAL = /^SIG[A-Z0-9]{2,10}$/u;
/** A named frame of a V8 stack: the function, then its place. */
const FRAME = /^\s+at (?:async )?(?:new )?([\w$.#<>]{1,80})(?: \[as [\w$.]+\])? \((.*)\)$/u;

/** The first named function of the stack outside Node; null when there is none. */
function thrownIn(error: Error): string | null {
  if (typeof error.stack !== "string") return null;
  // The stack repeats the message first, and a message may hold any line.
  const message = String(error.message);
  const start = message === "" ? 0 : error.stack.indexOf(message) + message.length;
  for (const line of error.stack.slice(start).split("\n")) {
    const [, name, place] = FRAME.exec(line) ?? [];
    if (name !== undefined && !/^(?:node:|native$|<anonymous>$)/u.test(place!)) return name;
  }
  return null;
}

function namesOf(error: unknown): string {
  const { name, code } = unclassifiedFailureCause(error);
  const { errcode, signal } = (error ?? {}) as { errcode?: unknown; signal?: unknown };
  const thrown = error instanceof Error ? thrownIn(error) : null;
  return [
    name,
    code,
    // SQLite's own result code: every error of node:sqlite has the one code ERR_SQLITE_ERROR.
    Number.isSafeInteger(errcode) ? String(errcode) : null,
    typeof signal === "string" && SIGNAL.test(signal) ? signal : null,
    thrown === null ? null : `in ${thrown}`,
  ]
    .filter((part) => part !== null)
    .join(" ");
}

/**
 * What an error that Lervo has no code for was, without its message: its name, its system codes,
 * and the function that threw it, then the same for the error it names as its cause. Null when it
 * tells none of these.
 */
export function residentFailureCause(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null | undefined)?.cause;
  const names = [namesOf(error), cause === undefined ? "" : namesOf(cause)].filter(Boolean);
  return names.length === 0 ? null : names.join(", caused by ");
}
