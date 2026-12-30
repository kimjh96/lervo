// ADR-0968: a `Stop`'s part in the check of written text, once its answer is decided: whether the
// breaks delivered in the checkout were corrected, and the check of commits no tool call followed.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { toldOf, type UnfinishedDelivery } from "./hook-delivery.js";
import { keepHookDeliveryMisses } from "./hook-delivery-misses.js";
import { TERMINAL_HOOK_LIMITS } from "./terminal-hook-limits.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import type { CliIo } from "./types.js";
import { startWrittenCheck } from "./written-check.js";
import { settleWrittenBreaksAtStop } from "./written-send-back-delivery.js";

/**
 * Settles the delivered breaks, and starts the check in a process that goes on after its answer. One
 * that ends with it starts none: the checkout's next served call finds the same commits. A look
 * that did not finish is recorded, and a later turn's end looks again. Never throws.
 */
export async function writtenTextAtStop(
  io: Pick<CliIo, "cwd" | "answer"> & Partial<Pick<CliIo, "stderr">>,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  openAsk: OpenTurnJudgmentAsk | undefined,
  /** Whether this was the turn's first `Stop`, which may be held. */
  turnGoesOn: boolean,
): Promise<void> {
  const roots = await resolveTerminalRoots(io.cwd).catch(() => null);
  if (roots === null) return;
  const now = new Date();
  const missed: UnfinishedDelivery[] = [];
  toldOf(await settleWrittenBreaksAtStop(roots, turnGoesOn, now), missed);
  await keepHookDeliveryMisses(async () => roots.evidenceRoot, missed, {
    at: now,
    limits: TERMINAL_HOOK_LIMITS,
    tell: io.stderr,
  });
  if (io.answer !== undefined && openAsk !== undefined)
    void startWrittenCheck(Promise.resolve(roots), { provider, providerSessionId }, openAsk);
}
