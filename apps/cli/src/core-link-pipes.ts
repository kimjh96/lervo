// The resident process's standard streams once the session host that reads them is gone.

/** A stream the resident process writes to, as far as its errors go. */
interface WrittenStream {
  on(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * Keeps the resident process serving after the session host that read `streams` went away. A
 * write to a closed pipe then fails with EPIPE, which unhandled ends the process at once, before
 * it records the turn usage and the room routing it holds. Such a write reaches no one, so it is
 * dropped; the process still ends when its input closes. Any other stream error ends it as before.
 */
export function dropWritesToClosedPipes(streams: readonly WrittenStream[]): void {
  for (const stream of streams)
    stream.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error;
    });
}
