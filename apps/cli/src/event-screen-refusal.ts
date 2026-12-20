// Whether a store append failed because the record itself was refused, which no retry changes, as
// opposed to a store that could not write it now: the event screen (redaction) refused its payload,
// or the envelope's schema refused the event.
import { RedactionError } from "@lervo/event-contract";

/** Whether an append failed because the event screen or the envelope refused the record. */
export function refusedByScreen(error: unknown): boolean {
  return (
    error instanceof RedactionError ||
    (error instanceof Error &&
      error.name === "EventStoreError" &&
      (error as { code?: unknown }).code === "invalid_event")
  );
}
