// Why the work link could not save or read something (pli_6e2c6336, pli_bb8bbf91): one line for the
// core's error log, which the session host keeps. Before this, a line such as `work_turn_unrecorded`
// said that a turn's end was not saved, and nothing said why: on 2026-12-06 six ends went unrecorded
// with no trace, and the `valueOf` refusal of 2026-12-05 was found only after seven. A read failure
// such as `work_records_unreadable` said as little.

/** The most characters of one error's message the line keeps: its first line, cut. */
const MESSAGE_CHARACTERS = 200;
/** How many causes deep the line follows. */
const CAUSES = 3;

/** A name or code the line keeps as it is; anything else could carry a path or words, and is cut. */
const IDENTIFIER = /^[A-Za-z0-9_.-]{1,64}$/u;

/**
 * SQLite's own result code, which `node:sqlite` carries as `errcode`: its `code` is always
 * `ERR_SQLITE_ERROR`, so only this number tells a busy lock (5) from a missing table (1) or a file
 * that is no database (26) (Bora, pli_985efd86). A number carries no path or words.
 */
function sqliteResultCode(error: Error): number | undefined {
  const errcode = "errcode" in error ? error.errcode : undefined;
  return typeof errcode === "number" && Number.isSafeInteger(errcode) ? errcode : undefined;
}

/** `<name>[:<code>][:<SQLite result code>]`, each kept only as an identifier or a number. */
function errorKind(error: Error): string {
  const name = IDENTIFIER.test(error.name) ? error.name : "Error";
  const code =
    "code" in error && (typeof error.code === "string" || typeof error.code === "number")
      ? String(error.code)
      : "";
  const result = sqliteResultCode(error);
  return `${IDENTIFIER.test(code) ? `${name}:${code}` : name}${result === undefined ? "" : `:${result}`}`;
}

function oneError(error: unknown, withMessage: boolean): string {
  if (!(error instanceof Error)) return `thrown=${typeof error}`;
  if (!withMessage) return errorKind(error);
  const [first = ""] = error.message.split("\n");
  const message = [...first].slice(0, MESSAGE_CHARACTERS).join("");
  return `${errorKind(error)} ${JSON.stringify(message)}`;
}

/** `error=` the error, then `cause=` each cause it was thrown with, as deep as {@link CAUSES}. */
function errorParts(error: unknown, withMessage: boolean): string[] {
  const parts = [`error=${oneError(error, withMessage)}`];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < CAUSES; depth += 1) {
    parts.push(`cause=${oneError(cause, withMessage)}`);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return parts;
}

/** The first error along `error` and its causes, as deep as {@link CAUSES}, with an identifier code. */
function codedError(error: unknown): { readonly error: Error; readonly code: string } | null {
  let current = error;
  for (let depth = 0; current instanceof Error && depth <= CAUSES; depth += 1) {
    const code = "code" in current ? current.code : undefined;
    if (typeof code === "string" && IDENTIFIER.test(code)) return { error: current, code };
    current = current.cause;
  }
  return null;
}

/**
 * The fixed code of why something could not be saved, for the person's line (pli_c7cb2628): the
 * first `code` along the error and its causes, as deep as {@link CAUSES}, that is an identifier.
 * Null when none carries one, which the line then says. A number, such as SQLite's result code, is
 * no Lervo code and stays in the log.
 */
export function failureCode(error: unknown): string | null {
  return codedError(error)?.code ?? null;
}

/** What a stored record may keep of an error: names and numbers, never its message or a path. */
export interface FailureIdentity {
  /** Null when neither the error nor a cause under it carried one: the failure is unknown. */
  code: string | null;
  errorName?: string;
  /** SQLite's own result code, which tells apart errors that share `ERR_SQLITE_ERROR`. */
  resultCode?: number;
}

/** Where an error whose code many places share says it failed, or undefined when it does not. */
function faultOf(error: Error): string | undefined {
  const fault = "fault" in error ? error.fault : undefined;
  return typeof fault === "string" && IDENTIFIER.test(fault) ? fault : undefined;
}

/**
 * The identity of the first error that carries a code, or of `error` itself when none does. An
 * error that names its own place is known by it, since its code alone does not tell places apart.
 */
export function failureIdentity(error: unknown): FailureIdentity {
  const coded = codedError(error);
  const named = coded?.error ?? error;
  if (!(named instanceof Error)) return { code: null };
  const resultCode = sqliteResultCode(named);
  return {
    code: faultOf(named) ?? coded?.code ?? null,
    ...(IDENTIFIER.test(named.name) ? { errorName: named.name } : {}),
    ...(resultCode === undefined ? {} : { resultCode }),
  };
}

/** What a line that something was not saved shows: its fixed code, when the error carries one. */
export function failureShown(error: unknown): { readonly code: string } | undefined {
  const code = failureCode(error);
  return code === null ? undefined : { code };
}

/**
 * `work_save_failed notice=<code> try=<n> error=<name>[:<code>] "<message>"`, and `cause=` the same
 * for each cause it was thrown with. Session IDs and words stay out; the time is the log's.
 */
export function saveFailureLine(notice: string, tries: number, error: unknown): string {
  return [`work_save_failed notice=${notice} try=${tries}`, ...errorParts(error, true)].join(" ");
}

/**
 * `<code> error=<name>[:<code>]`, and `cause=` the same for each cause: why records or a registry
 * did not read. Messages stay out, as do the repository and its path (ADR-0768): a read error's
 * message names the file it read.
 */
export function readFailureLine(code: string, error: unknown): string {
  return [code, ...errorParts(error, false)].join(" ");
}
