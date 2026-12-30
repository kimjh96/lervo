// Where else than its working directory a session may have committed, for the check of what commits
// wrote (ADR-0968). The pre-tool hook notes each checkout a call may change before the call runs
// (ADR-0913), so the notes name the checkouts of a `cd` or a `git -C`, and since when they are the
// session's to look at.
import { realpath } from "node:fs/promises";

import type { SendBackSession } from "@lervo/repository-knowledge-runtime";

import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { reachedCheckouts, type ReachedCheckout } from "./terminal-turn-reached-checkouts.js";
import type { WrittenCheckout } from "./written-checkout.js";

/** The notes of the running turn and of the one before, whose last command may have ended after it. */
const EVERY_KEPT_TURN = new Date(0);

const reachedBy = (
  evidenceRoot: string,
  { provider, providerSessionId }: SendBackSession,
  except: readonly string[],
): Promise<ReachedCheckout[]> =>
  reachedCheckouts({
    evidenceRoot,
    providerSessionDigest: terminalProviderSessionDigest(provider, providerSessionId),
    turnStartedAt: EVERY_KEPT_TURN,
    except,
  });

/** When the session's kept turns first reached the checkout; null when no note names it. */
export async function reachedSince(
  { evidenceRoot, executionRoot }: WrittenCheckout,
  session: SendBackSession,
): Promise<Date | null> {
  const [root, reached] = await Promise.all([
    realpath(executionRoot),
    reachedBy(evidenceRoot, session, []),
  ]);
  return reached.find((checkout) => checkout.root === root)?.since ?? null;
}

/**
 * The checkouts the session's kept turns reached besides `own`. One that is gone is left out: it has
 * no log left to read. It throws when the notes are there and cannot be read.
 */
export async function otherReachedCheckouts(
  own: WrittenCheckout,
  session: SendBackSession,
): Promise<WrittenCheckout[]> {
  const reached = await reachedBy(own.evidenceRoot, session, [own.executionRoot]);
  const found = await Promise.allSettled(reached.map(({ root }) => resolveTerminalRoots(root)));
  return found.flatMap((roots) =>
    roots.status === "fulfilled"
      ? [{ evidenceRoot: own.evidenceRoot, executionRoot: roots.value.executionRoot }]
      : [],
  );
}
