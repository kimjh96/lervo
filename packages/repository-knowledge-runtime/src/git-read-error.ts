import { stoppedAtLimit } from "@lervo/bounded-process";
import { messageText } from "@lervo/message-catalog";

/** Why a Git process gave no answer: its limit, its exit code, the system's code, or a signal. */
function whyUnread(error: unknown): string {
  const stop = stoppedAtLimit(error);
  if (stop !== null) {
    const limit = String(stop.limitMs);
    return stop.grantedMs === 0
      ? messageText("gitRead.stopped", { limit })
      : messageText("gitRead.stoppedAfterMore", { limit, granted: String(stop.grantedMs) });
  }
  const { code, signal } = (error ?? {}) as { code?: unknown; signal?: unknown };
  const how = [code, signal].find((name) => typeof name === "string" || typeof name === "number");
  return how === undefined
    ? messageText("gitRead.unexplained")
    : messageText("gitRead.ended", { code: String(how) });
}

/** A Git read that gave no answer. The message names the command and why, never its arguments. */
export class GitReadError extends Error {
  constructor(
    readonly code: string,
    command: string,
    cause: unknown,
  ) {
    super(messageText("gitRead.failed", { command, why: whyUnread(cause) }), { cause });
    this.name = "GitReadError";
  }
}
