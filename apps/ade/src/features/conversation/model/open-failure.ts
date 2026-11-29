import { RequestFailure } from "../../../ports";

/** The reason a session host refuses a session that another session host runs. */
const HELD_ELSEWHERE = "session_held_elsewhere";

/**
 * The code a conversation that could not open shows. A session that another session host runs
 * does not start here, and the session host's reason says so (Lervo ADE sessions, "Reopening a
 * conversation").
 */
export function openFailureCode(failure: unknown): string {
  if (!(failure instanceof RequestFailure)) return "session_open_failed";
  const held =
    failure.code === "session_start_failed" && failure.parameters.reason === HELD_ELSEWHERE;
  return held ? HELD_ELSEWHERE : failure.code;
}
