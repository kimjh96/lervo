import type { EventStore } from "@lervo/storage-contract";

import type { DoctorInspection, MissingEventStore } from "./types.js";

/**
 * Verifies the local event hash chain without reading or rewriting any stored event. A folder with
 * no event store has no chain to break. Where a store may have been lost, or is somewhere else, the
 * chain was not checked, and the check is unknown.
 */
export function inspectDoctorEventChain(events: EventStore | MissingEventStore): DoctorInspection {
  if (typeof events === "string")
    return {
      check: {
        checkId: "event_chain",
        status: events === "missing" ? "healthy" : "unknown",
        observedCount: 0,
        source: events,
      },
      issues: [],
    };
  try {
    const { eventCount } = events.verifyIntegrity();
    return {
      check: { checkId: "event_chain", status: "healthy", observedCount: eventCount },
      issues: [],
    };
  } catch {
    return {
      check: { checkId: "event_chain", status: "unhealthy", observedCount: 0 },
      issues: [
        {
          code: "event_chain_invalid",
          eventId: null,
          message: "The local event hash chain is invalid.",
        },
      ],
    };
  }
}
