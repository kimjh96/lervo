import type { EventStore } from "@lervo/storage-contract";

import type { DoctorInspection } from "./types.js";

/**
 * Verifies the local event hash chain without reading or rewriting any stored event. `null` is a
 * project that never made an event store: there is no chain to break, and the check says so.
 */
export function inspectDoctorEventChain(events: EventStore | null): DoctorInspection {
  if (events === null)
    return {
      check: {
        checkId: "event_chain",
        status: "healthy",
        observedCount: 0,
        source: "never_made",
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
