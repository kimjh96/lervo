// The form of what a hook says on its error output about something it could not do:
// `code (name, name): words`. The words are for whoever reads the hook's output. The host's log
// keeps only the code and the names (terminal-context-late-error.ts), so a path, a session, or an
// error's own message stands in the words and never before them.
import { TerminalHookFailure } from "./terminal-hook-budget.js";
import { failureIdentity } from "./work-save-failures.js";

/** The name a failure gets when neither the error nor a cause under it carries a code. */
const UNNAMED_FAILURE = "unknown";

const leadingCode = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?=:| \()/u;
/** What stands between the code and the words, when it is nothing or only code names. */
const leadingNames = /^(?: \((\w{1,64}(?:, \w{1,64}){0,3})\))?:/u;

/**
 * Says that a hook could not do something: its fixed `code`, `names` and the failure's own code in
 * parentheses, then `words` and the error's message.
 */
export function codedFailureMessage(
  code: string,
  names: readonly string[],
  words: string,
  error: unknown,
): string {
  // A stage's failure only names the stage's boundary; what went wrong is the error under it.
  const failure =
    error instanceof TerminalHookFailure && error.cause !== undefined ? error.cause : error;
  const cause = failureIdentity(failure).code ?? UNNAMED_FAILURE;
  const message = failure instanceof Error ? failure.message : String(failure);
  return `${code} (${[...names, cause].join(", ")}): ${words}: ${message}\n`;
}

/** What a log may keep of a hook's message: code names, never its words. */
export interface CodedMessageNames {
  /** The code the message starts with, or null for one that names none. */
  code: string | null;
  /** The names in the parentheses after the code; null when what stands there is not all names. */
  causes: string[] | null;
}

export function codedMessageNames(message: string): CodedMessageNames {
  const code = leadingCode.exec(message)?.[1] ?? null;
  if (code === null) return { code, causes: [] };
  const names = leadingNames.exec(message.slice(code.length));
  return { code, causes: names === null ? null : (names[1]?.split(", ") ?? []) };
}
