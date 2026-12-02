// Delivering Lervo's line about a commitment to its holder through the room link (ADR-0696), and how
// a delivery no session takes is tried again.
import {
  agentSessionRecords,
  conversationOf,
  latestHostedLaunchOfAgent,
} from "./hosted-launch-records.js";
import type { RoomLink } from "./room-link.js";

const FIRST_RETRY_MS = 60_000;
/** A failed look or delivery is tried again after 1, 2, 4, 8 minutes, then every 15. */
const RETRY_LIMIT_MS = 15 * 60_000;
/** Deliveries of one wake tried before its failure is shown to the owner, about 1.5 hours. */
export const DELIVERY_ATTEMPTS = 8;

/** How long to wait after the `failures`th failure in a row. */
export function retryDelayMs(failures: number): number {
  return Math.min(RETRY_LIMIT_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1));
}

/**
 * Delivery through the room link: to the agent's session in the commitment's conversation that
 * works now or worked last, else to its newest session anywhere, as any turn goes when the session
 * that held the work is gone (ADR-0696, "Events").
 */
export function roomCommitmentDelivery(
  rooms: Pick<RoomLink, "working" | "fromLervo">,
  launches: string,
): (
  commitment: { readonly agentId: string; readonly workspaceId: string | null },
  message: string,
  deliveryId: string,
) => Promise<boolean> {
  return async (commitment, message, deliveryId) => {
    let workspaceId = commitment.workspaceId;
    let sessions =
      workspaceId === null
        ? []
        : (await agentSessionRecords(launches, workspaceId, commitment.agentId)).map(
            (record) => record.sessionId,
          );
    if (workspaceId === null || sessions.length === 0) {
      const latest = await latestHostedLaunchOfAgent(launches, commitment.agentId);
      if (latest === null) return false;
      workspaceId = conversationOf(latest);
      sessions = [latest.sessionId];
    }
    const sessionId = rooms.working(workspaceId, commitment.agentId, sessions) ?? sessions.at(-1);
    return sessionId !== undefined && rooms.fromLervo(sessionId, message, deliveryId, true);
  };
}
