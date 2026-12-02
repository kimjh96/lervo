import { workRecordEventSchemaVersion } from "@lervo/event-contract";

/**
 * The writer version repository upgrades converge on: the newest one a Lervo writer needs
 * (ADR-0692, ADR-0693). Schema 22 is the writer of work records (ADR-0700), without which
 * no agent is called. Schema 21 is agent memory's writer: the `agent_memory` item kind and the
 * memory fields of delivery, observation, and acknowledgement. Schema 20 is the knowledge store's
 * writer: its versions, deliveries with their adapter and decision, and observed deliveries.
 * Raising the target from 16 also opened 17's turn evidence (`terminal.turn.cached_base_observed`
 * and unobserved or expired turn ends, ADR-0669) and 18's `assignment.lease.narrowed`. Schema 16
 * records a conversation's claims, 15 a room's mentions and the owner rules counted on
 * `terminal.context.prepared`, and the earlier versions the base delivery, hook delivery, turn
 * ending, and hosted session records (ADR-0650). A leaf module, so a remedy can name it without
 * loading the upgrade stages.
 */
export const TARGET_EVENT_SCHEMA_VERSION = workRecordEventSchemaVersion;
