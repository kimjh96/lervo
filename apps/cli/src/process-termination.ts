/**
 * Resolves on the first SIGINT or SIGTERM, then stops listening for both.
 *
 * The wait holds its process open until then. Node does not count signal listeners as work, and a
 * resident's file watches, presence connections and retry timers are unreferenced, so a command
 * whose residents all wait for a signal would otherwise end with exit code 13 (ADR-0602). A
 * referenced message port holds the event loop without waking it.
 */
export function untilTerminated(): Promise<void> {
  return new Promise<void>((resolve) => {
    const hold = new MessageChannel();
    hold.port1.on("message", () => undefined);
    const stopped = () => {
      process.removeListener("SIGINT", stopped);
      process.removeListener("SIGTERM", stopped);
      hold.port1.close();
      resolve();
    };
    process.once("SIGINT", stopped);
    process.once("SIGTERM", stopped);
  });
}
