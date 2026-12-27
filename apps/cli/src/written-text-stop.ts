// ADR-0968: a `Stop`'s part in the check of written text, once its answer is decided: whether the
// breaks delivered in the checkout were corrected, and the check of commits no tool call followed.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { resolveTerminalRoots } from "./terminal-roots.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import type { CliIo } from "./types.js";
import { startWrittenCheck } from "./written-check.js";
import { settleWrittenBreaksAtStop } from "./written-send-back-delivery.js";

/**
 * Settles the delivered breaks, and starts the check in a process that goes on after its answer. One
 * that ends with it starts none: the checkout's next served call finds the same commits. Never
 * throws.
 */
export async function writtenTextAtStop(
  io: Pick<CliIo, "cwd" | "answer">,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  openAsk: OpenTurnJudgmentAsk | undefined,
  /** Whether this was the turn's first `Stop`, which may be held. */
  turnGoesOn: boolean,
): Promise<void> {
  const roots = await resolveTerminalRoots(io.cwd).catch(() => null);
  if (roots === null) return;
  await settleWrittenBreaksAtStop(roots, turnGoesOn, new Date());
  if (io.answer !== undefined && openAsk !== undefined)
    void startWrittenCheck(Promise.resolve(roots), { provider, providerSessionId }, openAsk);
}
