import { knowledgeRecordsEventSchemaVersion } from "@lervo/event-contract";

/**
 * The writer version repository upgrades converge on: the newest one a Lervo writer needs. Schema
 * 20 records the knowledge store and its delivery (ADR-0687); 19 is the store's first
 * definition, as 0.76.0 shipped it, which no release writes. Schemas 17 and 18 record a turn
 * answered from the cached base, a settled turn's unobserved change, and a lease's narrowing.
 * Schema 16 records a conversation's claims (`assignment.lease.widened`, `assignment.claim.refused`) and
 * an agent's `conversation_note` promotions; schema 15 records a room's mentions
 * (`room.participant.joined`, `room.mention.recorded`, `room.mention.delivered`,
 * `room.mention.failed`, `room.exchange.paused`) and the owner rules counted on
 * `terminal.context.prepared`. The earlier versions carry `terminal.context.base_delivered`, a
 * terminal hook's `delivery`, the turn ending of `terminal.turn.observed`, the hosted session
 * usage records, and the hosted session and plan ledger events (ADR-0650). A leaf module, so a
 * remedy can name it without loading the upgrade stages.
 */
export const TARGET_EVENT_SCHEMA_VERSION = knowledgeRecordsEventSchemaVersion;
