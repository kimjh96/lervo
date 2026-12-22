// The answers the context server writes for a run that failed or that answers after its hook ended.
import type { Socket } from "node:net";

import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";

import type { TerminalContextKind, TerminalContextRequest } from "./terminal-context-request.js";
import { parkTerminalWork } from "./terminal-parked-work.js";

/**
 * The answer to a run that failed. The in-process hook answers an internal failure with an empty
 * context; a claim's failure is no answer, so the launcher decides it in process (ADR-0652).
 */
export function failedRunAnswer(kind: TerminalContextKind): string {
  const answer =
    kind === "tool" ? { ok: false } : { ok: true, stdout: HOOK_NO_ANSWER, stderr: "", exitCode: 0 };
  return `${JSON.stringify(answer)}\n`;
}

/**
 * ADR-0799: writes an answer that is in only after the hook ended, a `Stop`'s that waits for its
 * turn judgment, once it settles. The slot does not wait for it: the wait is parked, so the
 * process finishes it before it exits, and it ends at the request's run limit from its commit,
 * when the launcher stops waiting too. A connection still open then closes without an answer.
 */
export function answerLater(
  socket: Socket,
  request: TerminalContextRequest,
  later: Promise<string>,
  respond: (stdout: string) => void,
  endsAt: number,
): void {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<"limit">((resolve) => {
    timer = setTimeout(() => resolve("limit"), Math.max(0, endsAt - performance.now()));
  });
  const delivered = Promise.race([
    later.then(
      (stdout) => ({ stdout }),
      () => null,
    ),
    limit,
  ]).then((settled) => {
    clearTimeout(timer);
    if (settled === "limit") socket.destroy();
    else if (settled !== null) respond(settled.stdout);
    else if (!socket.destroyed) socket.end(failedRunAnswer(request.kind));
  });
  parkTerminalWork(delivered, "turn_judgment");
}
