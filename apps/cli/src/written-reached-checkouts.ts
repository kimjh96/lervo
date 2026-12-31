// Where else than its working directory a session may have committed, for the check of what commits
// wrote (ADR-0968). The pre-tool hook notes each checkout a call may change before the call runs
// (ADR-0913), so the notes name the checkouts of a `cd` or a `git -C`, and whether the call was to
// commit there.
import {
  noteWrittenCheckout,
  readWrittenRecord,
  SEND_BACK_LOCK_WAIT_MS,
  untoldWrittenBreaks,
  type SendBackSession,
} from "@lervo/repository-knowledge-runtime";

import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { reachedCheckouts } from "./terminal-turn-reached-checkouts.js";
import type { WrittenCheckout } from "./written-checkout.js";

/** The notes of the running turn and of the one before, whose last command may have ended after it. */
const EVERY_KEPT_TURN = new Date(0);

/** A checkout the session's calls reached from another one. */
export interface OtherReachedCheckout extends WrittenCheckout {
  /** No call of the session was to commit there, so a commit found there is taken for another's. */
  passing: boolean;
}

/**
 * The checkouts the session's kept turns reached besides `own`; one that was removed since has no
 * `HEAD` left to look at. It throws when the notes are there and cannot be read.
 */
export async function otherReachedCheckouts(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  { provider, providerSessionId }: SendBackSession,
): Promise<OtherReachedCheckout[]> {
  const reached = await reachedCheckouts({
    evidenceRoot,
    providerSessionDigest: terminalProviderSessionDigest(provider, providerSessionId),
    turnStartedAt: EVERY_KEPT_TURN,
    except: [executionRoot],
  });
  return reached.map(({ root, committed }) => ({
    evidenceRoot,
    executionRoot: root,
    passing: !committed,
  }));
}

/**
 * Has the session follow the breaks of a checkout it committed in that no call was told yet: the
 * check of another session, which only passed there, may have found them first.
 */
export async function followUntoldBreaks(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  session: SendBackSession,
): Promise<void> {
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  if (record === null || untoldWrittenBreaks(record).length === 0) return;
  await noteWrittenCheckout(evidenceRoot, session, executionRoot, {
    waitMs: SEND_BACK_LOCK_WAIT_MS,
  });
}
