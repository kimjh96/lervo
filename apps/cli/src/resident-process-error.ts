/** Why a process beside the resident gave no answer (ADR-1110, ADR-1147). */
export type ResidentProcessErrorCode =
  | "health_refresh_stopped"
  | "health_refresh_entry_unknown"
  | "health_refresh_process_unstarted"
  | "health_refresh_process_ended"
  | "resident_judgment_stopped"
  | "resident_judgment_entry_unknown"
  | "resident_judgment_process_unstarted"
  | "resident_judgment_process_ended";

/** Its message is Lervo's own, so the resident's log line shows it. */
export class ResidentProcessError extends Error {
  constructor(
    readonly code: ResidentProcessErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ResidentProcessError";
  }
}
