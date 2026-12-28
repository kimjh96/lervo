import { failureCode, RequestFailure } from "../../../ports";

/** The reason a session host refuses a session that another session host runs. */
const HELD_ELSEWHERE = "session_held_elsewhere";

/**
 * What the open was for, by what the conversation shows when it fails: an open of a conversation
 * that shows none of its rows; a reconnect of one that shows rows its live session sent, here or
 * when it was last open, which stay as they were and may miss newer messages; or a resume of a
 * session that does not run, which shows the rows its index saved before it stopped.
 */
export type OpenStep = "open" | "reconnect" | "resume";

/** What the conversation shows: none of its rows, rows a live session sent, or saved rows. */
export type Shown = "nothing" | "live" | "saved";

/** The step a failure names over what the conversation shows. */
export function openStep(shown: Shown): OpenStep {
  if (shown === "live") return "reconnect";
  return shown === "saved" ? "resume" : "open";
}

/** An open that failed: its code, the process that holds the session, and the step that failed. */
export interface OpenFailed {
  readonly code: string;
  /**
   * The process that holds the session, when the session host found one without a claim, such as
   * a terminal's `claude --resume`, so the owner knows where to stop it. Null otherwise.
   */
  readonly process: string | null;
  readonly step: OpenStep;
}

/**
 * The failure an open shows. A session that another session host runs does not start here, and
 * the session host's reason says so (Lervo ADE sessions, "Reopening a conversation").
 */
export function openFailed(failure: unknown, step: OpenStep): OpenFailed {
  if (!(failure instanceof RequestFailure))
    return { code: "session_open_failed", process: null, step };
  const held =
    failure.code === "session_start_failed" && failure.parameters.reason === HELD_ELSEWHERE;
  if (!held) return { code: failureCode(failure), process: null, step };
  const process = failure.parameters.process;
  return { code: HELD_ELSEWHERE, process: typeof process === "string" ? process : null, step };
}
