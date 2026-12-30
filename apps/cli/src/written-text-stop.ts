// ADR-0968: a `Stop`'s part in the check of written text, once its answer is decided: whether the
// breaks of the session's checkouts were corrected, and the check of commits no tool call followed.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { resolveTerminalRoots } from "./terminal-roots.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import type { CliIo } from "./types.js";
import { startWrittenCheck } from "./written-check.js";
import { unsettledWrittenBreaks } from "./written-break-words.js";
import { settleWrittenBreaksAtStop } from "./written-send-back-delivery.js";

/**
 * Settles the breaks, and starts the check in a process that goes on after its answer: of this
 * checkout, and of the session's others that still hold a break (ADR-1123), where no call may come
 * any more to review an answer. A process that ends with its answer starts none: the checkout's next
 * served call finds the same commits. Never throws.
 */
export async function writtenTextAtStop(
  io: Pick<CliIo, "cwd" | "answer" | "stderr">,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  openAsk: OpenTurnJudgmentAsk | undefined,
  /** Whether this was the turn's first `Stop`, which may be held. */
  turnGoesOn: boolean,
): Promise<void> {
  const roots = await resolveTerminalRoots(io.cwd).catch(() => null);
  if (roots === null) return;
  const session = { provider, providerSessionId };
  const { others, failures } = await settleWrittenBreaksAtStop(
    roots,
    session,
    turnGoesOn,
    new Date(),
  );
  for (const failure of failures) io.stderr(`${unsettledWrittenBreaks(failure)}\n`);
  if (io.answer === undefined || openAsk === undefined) return;
  for (const checkout of [roots, ...others])
    void startWrittenCheck(Promise.resolve(checkout), session, openAsk);
}
