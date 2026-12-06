// Why the work link could not save something (pli_6e2c6336): one line for the core's error log, which
// the session host keeps. Before this, a line such as `work_turn_unrecorded` said that a turn's end
// was not saved, and nothing said why: on 2026-12-06 six ends went unrecorded with no trace, and the
// `valueOf` refusal of 2026-12-05 was found only after seven.

/** The most characters of one error's message the line keeps: its first line, cut. */
const MESSAGE_CHARACTERS = 200;
/** How many causes deep the line follows. */
const CAUSES = 3;

function oneError(error: unknown): string {
  if (!(error instanceof Error)) return `thrown=${typeof error}`;
  const code =
    "code" in error && (typeof error.code === "string" || typeof error.code === "number")
      ? `:${error.code}`
      : "";
  const [first = ""] = error.message.split("\n");
  const message = [...first].slice(0, MESSAGE_CHARACTERS).join("");
  return `${error.name}${code} ${JSON.stringify(message)}`;
}

/**
 * `work_save_failed notice=<code> try=<n> error=<name>[:<code>] "<message>"`, and `cause=` the same
 * for each cause it was thrown with. Session IDs and words stay out; the time is the log's.
 */
export function saveFailureLine(notice: string, tries: number, error: unknown): string {
  const parts = [`work_save_failed notice=${notice} try=${tries} error=${oneError(error)}`];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < CAUSES; depth += 1) {
    parts.push(`cause=${oneError(cause)}`);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return parts.join(" ");
}
