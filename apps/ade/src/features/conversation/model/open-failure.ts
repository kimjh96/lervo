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

/**
 * The process that holds the session, when the session host found one without a claim, such as
 * a terminal's `claude --resume`, so the owner knows where to stop it. Null otherwise.
 */
export function openFailureProcess(failure: unknown): string | null {
  if (openFailureCode(failure) !== HELD_ELSEWHERE || !(failure instanceof RequestFailure))
    return null;
  const process = failure.parameters.process;
  return typeof process === "string" ? process : null;
}
