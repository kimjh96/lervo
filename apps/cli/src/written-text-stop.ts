// ADR-0968: a `Stop`'s part in the check of written text, once its answer is decided: whether the
// breaks of the session's checkouts were corrected, and the check of commits no tool call followed.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { unfinishedDelivery } from "./hook-delivery.js";
import { keepHookDeliveryMisses } from "./hook-delivery-misses.js";
import { TERMINAL_HOOK_LIMITS } from "./terminal-hook-limits.js";
import { terminalRootsWithin, type TerminalRoots } from "./terminal-roots.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import type { CliIo } from "./types.js";
import { startWrittenCheck } from "./written-check.js";
import { unsettledWrittenBreaks } from "./written-break-words.js";
import {
  followUntoldBreaks,
  otherReachedCheckouts,
  type OtherReachedCheckout,
} from "./written-reached-checkouts.js";
import { settleWrittenBreaksAtStop } from "./written-send-back-delivery.js";

/**
 * Settles the breaks, and starts the check in a process that goes on after its answer: of this
 * checkout, of the session's others that still hold a break (ADR-1123), where no call may come any
 * more to review an answer, and of those its calls reached, where it may have committed. Of a
 * checkout it only passed through, it is asked nothing. A process that ends with its answer starts
 * none: the checkout's next served call finds the same commits. A look that did not finish is
 * recorded, and a later turn's end looks again. Never throws.
 */
export async function writtenTextAtStop(
  io: Pick<CliIo, "cwd" | "answer" | "stderr">,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  openAsk: OpenTurnJudgmentAsk | undefined,
  /** Whether this was the turn's first `Stop`, which may be held. */
  turnGoesOn: boolean,
): Promise<void> {
  let roots: TerminalRoots | null;
  try {
    roots = await terminalRootsWithin(io.cwd);
  } catch (error) {
    // Which repository keeps the breaks is unknown, so only the hook's error output can say it.
    io.stderr(`${unsettledWrittenBreaks(error)}\n`);
    return;
  }
  if (roots === null) return;
  const now = new Date();
  const session = { provider, providerSessionId };
  const { others, failures } = await settleWrittenBreaksAtStop(roots, session, turnGoesOn, now);
  for (const failure of failures) io.stderr(`${unsettledWrittenBreaks(failure)}\n`);
  await keepHookDeliveryMisses(
    async () => roots.evidenceRoot,
    failures.map((failure) => unfinishedDelivery("written_settle", failure)),
    { at: now, limits: TERMINAL_HOOK_LIMITS, tell: io.stderr },
  );
  if (io.answer === undefined || openAsk === undefined) return;
  const unsettled = (error: unknown) => io.stderr(`${unsettledWrittenBreaks(error)}\n`);
  // Notes that cannot be read leave the commits made there to the report's count of unjudged ones.
  const reached = await otherReachedCheckouts(roots, session).catch(
    (error: unknown): OtherReachedCheckout[] => {
      unsettled(error);
      return [];
    },
  );
  for (const checkout of reached)
    if (!checkout.passing) await followUntoldBreaks(checkout, session).catch(unsettled);
  // A checkout named twice is one it stands in or has breaks in, so it does not only pass there.
  const checkouts = new Map(
    [...reached, ...[...others, roots].map((checkout) => ({ ...checkout, passing: false }))].map(
      (checkout) => [checkout.executionRoot, checkout],
    ),
  );
  for (const { passing, ...checkout } of checkouts.values())
    void startWrittenCheck(Promise.resolve(checkout), { ...session, passing }, openAsk, io.stderr);
}
