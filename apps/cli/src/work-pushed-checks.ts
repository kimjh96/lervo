// What a saved turn end does with the heads its checkout pushed: the commits are kept for their
// checks (ADR-0896), and the marker that named them is let go.
import type { WorkAgent } from "@lervo/repository-knowledge";

import type { ClaimedPushes } from "./work-pushed-marker.js";

/** Keeps the pushed heads of an agent's turn until their checks are read; it rejects when it cannot. */
export type KeepPushed = (
  root: string,
  pushed: { readonly agent: WorkAgent; readonly heads: ClaimedPushes["heads"] },
) => Promise<void>;

/**
 * Settles the claimed heads once the turn's end is saved. A marker whose heads were not kept stays
 * for the next end, which reads the same pushes again; keeping one twice changes nothing.
 */
export async function settlePushes(
  pushes: ClaimedPushes,
  at: { readonly root: string; readonly agent: WorkAgent },
  ports: { readonly keepPushed?: KeepPushed; readonly failed: (error: unknown) => void },
): Promise<void> {
  try {
    if (pushes.heads.length > 0)
      await ports.keepPushed?.(at.root, { agent: at.agent, heads: pushes.heads });
  } catch (error) {
    ports.failed(error);
    return;
  }
  await pushes.release().catch(() => undefined);
}
