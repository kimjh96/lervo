// ADR-0669: the deadline for a turn whose session never returned, as after a crash. A prepared
// prompt of any session in the repository records each turn open past six hours as expired, with
// its change unobserved, and removes its marker. It never fires before the deadline, so it never
// settles another session's turn that could still end on its own.
import { unobservedTurnEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";

import {
  expiredOpenTerminalTurns,
  OPEN_TERMINAL_TURN_EXPIRY_MS,
  removeOpenTerminalTurn,
} from "./terminal-open-turns.js";
import { markedTurnKnowledgeLink } from "./terminal-turn-knowledge-link.js";
import { appendUnobservedTerminalTurnEnd } from "./terminal-unobserved-turn-end.js";

/**
 * Records and removes every expired open turn of the repository. Below writer schema 17 the
 * markers are only removed, as before. Returns how many turns it recorded.
 */
export async function expireAbandonedTerminalTurns(
  root: string,
  storage: Pick<ProjectStorage, "events" | "manifest" | "writableEventSchemaVersion">,
  now: Date,
): Promise<number> {
  const expired = await expiredOpenTerminalTurns(root, now);
  if (expired.length === 0) return 0;
  const recordable =
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    unobservedTurnEventSchemaVersion;
  let recorded = 0;
  for (const marker of expired) {
    if (recordable)
      storage.events.transact((transaction) => {
        if (
          appendUnobservedTerminalTurnEnd(storage, transaction, {
            provider: marker.provider,
            providerSessionDigest: marker.providerSessionDigest,
            contextEventId: marker.contextEventId,
            end: { ending: "expired", reason: "no_end_snapshot" },
            knowledgeLink: markedTurnKnowledgeLink(marker),
            // The deadline, not the sweep's time, so every sweep records the same turn alike.
            occurredAt: new Date(
              Date.parse(marker.openedAt) + OPEN_TERMINAL_TURN_EXPIRY_MS,
            ).toISOString(),
          })
        )
          recorded += 1;
      });
    await removeOpenTerminalTurn(root, marker.providerSessionDigest, marker.contextEventId, now);
  }
  return recorded;
}
