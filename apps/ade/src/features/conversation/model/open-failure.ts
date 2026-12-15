import { RequestFailure } from "../../../ports";

/** The reason a session host refuses a session that another session host runs. */
const HELD_ELSEWHERE = "session_held_elsewhere";

/**
 * What the open was for: the conversation's first open, or a reconnect of a conversation whose
 * live page had already shown, whose rows stay as they were and may miss newer messages.
 */
export type OpenStep = "open" | "reconnect";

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
  if (!held) return { code: failure.code, process: null, step };
  const process = failure.parameters.process;
  return { code: HELD_ELSEWHERE, process: typeof process === "string" ? process : null, step };
}
