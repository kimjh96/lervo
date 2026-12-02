// Reads a room's routing state back from its file (Lervo ADE rooms, "State, events, privacy, and
// failure meaning"). Whatever is malformed or too old is dropped, so a damaged file never stops
// routing: anything unreadable reads as an empty state.
import {
  EXCHANGE_STOPS_LIMIT,
  type HeldKind,
  type HoldReason,
  isCountedMention,
  EXCHANGE_DEBTS_LIMIT,
  isExchangeCounted,
  isExchangeDebt,
  isExchangeStop,
} from "./room-exchange-state.js";
import type { HandOffOrigin } from "./room-handoffs.js";
import type { RoomMention } from "./room-ledger.js";
import {
  type AnsweredMention,
  boundedDeliveries,
  type DeliveredTurn,
  EMPTY_ROUTING_STATE,
  newest,
  type OwedAnswer,
  type PendingDelivery,
  reasonOf,
  ROUTING_ANSWERED_LIMIT,
  ROUTING_KEPT_MS,
  ROUTING_OWED_LIMIT,
  ROUTING_RECEIPT_LIMIT,
  ROUTING_WORKED_LIMIT,
  type RoutingState,
  type TurnClaim,
  type WorkedSession,
} from "./room-routing-state.js";

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const time = (value: unknown): value is number => typeof value === "number" && value >= 0;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;

function isMention(value: unknown): value is RoomMention {
  const mention = record(value);
  return (
    mention !== null &&
    text(mention.repositoryRoot) &&
    text(mention.provider) &&
    text(mention.workspaceId) &&
    text(mention.fromAgentId) &&
    text(mention.toAgentId) &&
    typeof mention.joins === "boolean"
  );
}

const ORIGIN_CODES: readonly unknown[] = [
  "conversation_started_by",
  "work_sent_from",
  "reported_from",
  "answered_from",
] satisfies HandOffOrigin["code"][];
const ORIGIN_RELATIONS: readonly unknown[] = ["sub", "parent", "own"] satisfies NonNullable<
  HandOffOrigin["relation"]
>[];

function isOrigin(value: unknown): value is HandOffOrigin {
  const origin = record(value);
  return (
    origin !== null &&
    ORIGIN_CODES.includes(origin.code) &&
    text(origin.workspace) &&
    (origin.relation === undefined || ORIGIN_RELATIONS.includes(origin.relation))
  );
}

export function isOwed(value: unknown): value is OwedAnswer {
  const owed = record(value);
  return (
    owed !== null &&
    text(owed.workspaceId) &&
    text(owed.agentId) &&
    text(owed.waiting) &&
    time(owed.atMs) &&
    (owed.told === undefined || owed.told === true)
  );
}

function isWorked(value: unknown): value is WorkedSession {
  const worked = record(value);
  return (
    worked !== null &&
    text(worked.workspaceId) &&
    text(worked.agentId) &&
    text(worked.sessionId) &&
    time(worked.atMs)
  );
}

const REASONS: readonly unknown[] = ["busy", "window", "loop", "depth"] satisfies HoldReason[];
const KINDS: readonly unknown[] = ["mention", "answer", "progress"] satisfies HeldKind[];
const optional = (value: unknown) => value === undefined || text(value);

function isHeldFor(value: unknown): boolean {
  const held = record(value);
  return (
    held !== null &&
    (held.sessionId === null || text(held.sessionId)) &&
    text(held.workspaceId) &&
    text(held.agentId) &&
    text(held.holder) &&
    (held.reason === undefined || REASONS.includes(held.reason)) &&
    optional(held.digest) &&
    optional(held.fromAgentId) &&
    optional(held.fromRole) &&
    optional(held.fromSessionId) &&
    (held.kind === undefined || KINDS.includes(held.kind)) &&
    optional(held.loopId) &&
    optional(held.lostFrom) &&
    (held.lostAtMs === undefined || time(held.lostAtMs))
  );
}

export function isDelivery(value: unknown): value is PendingDelivery {
  const delivery = record(value);
  return (
    delivery !== null &&
    text(delivery.deliveryId) &&
    time(delivery.depth) &&
    text(delivery.from) &&
    time(delivery.atMs) &&
    (delivery.digest === undefined || text(delivery.digest)) &&
    (delivery.owner === undefined || delivery.owner === true) &&
    (delivery.progress === undefined || delivery.progress === true) &&
    (delivery.wake === undefined || delivery.wake === true) &&
    (delivery.countedMentions === undefined ||
      (Array.isArray(delivery.countedMentions) &&
        delivery.countedMentions.every(isCountedMention))) &&
    (delivery.origin === undefined || isOrigin(delivery.origin)) &&
    (delivery.mention === undefined || isMention(delivery.mention)) &&
    (delivery.members === undefined ||
      (Array.isArray(delivery.members) && delivery.members.every(text))) &&
    (delivery.sentAtMs === undefined || time(delivery.sentAtMs)) &&
    (delivery.heldFor === undefined || isHeldFor(delivery.heldFor))
  );
}

function isClaim(value: unknown): value is TurnClaim {
  const claim = record(value);
  return claim !== null && text(claim.by) && text(claim.holder) && time(claim.atMs);
}

function isTurn(value: unknown): value is DeliveredTurn {
  const turn = record(value);
  return (
    turn !== null &&
    text(turn.mentionId) &&
    text(turn.sessionId) &&
    time(turn.depth) &&
    text(turn.eventId) &&
    time(turn.deliveredAtMs) &&
    (turn.digest === undefined || text(turn.digest)) &&
    (turn.progress === undefined || turn.progress === true) &&
    (turn.claim === undefined || isClaim(turn.claim)) &&
    isMention(turn.mention)
  );
}

function isAnswered(value: unknown): value is AnsweredMention {
  const answered = record(value);
  return (
    answered !== null &&
    text(answered.mentionId) &&
    time(answered.atMs) &&
    (answered.by === undefined || text(answered.by))
  );
}

const list = <T>(value: unknown, is: (item: unknown) => item is T): T[] =>
  Array.isArray(value) ? value.filter(is) : [];

/**
 * The state a file holds, without the entries that are malformed or older than
 * {@link ROUTING_KEPT_MS} at `nowMs`. Anything unreadable reads as an empty state.
 */
export function readRoutingState(value: unknown, nowMs: number): RoutingState {
  const file = record(value);
  if (file === null) return EMPTY_ROUTING_STATE;
  const kept = (atMs: number) => nowMs - atMs < ROUTING_KEPT_MS;
  return {
    owed: newest(
      list(file.owed, isOwed).filter((owed) => kept(owed.atMs)),
      ROUTING_OWED_LIMIT,
    ),
    // What the exchange holds waits however long its loop stays stopped: it is bounded by
    // count, never dropped by age. A busy session's hold ends with the hold limit.
    deliveries: boundedDeliveries(
      list(file.deliveries, isDelivery).filter(
        (delivery) =>
          (delivery.heldFor !== undefined && reasonOf(delivery.heldFor) !== "busy") ||
          kept(delivery.atMs),
      ),
    ),
    receipts: newest(
      list(file.receipts, isTurn).filter((turn) => kept(turn.deliveredAtMs)),
      ROUTING_RECEIPT_LIMIT,
    ),
    answered: newest(
      list(file.answered, isAnswered).filter((answered) => kept(answered.atMs)),
      ROUTING_ANSWERED_LIMIT,
    ),
    // Not dropped by age: an entry that is malformed is skipped, and without one the newest
    // launch record decides, as before the state kept this.
    worked: newest(list(file.worked, isWorked), ROUTING_WORKED_LIMIT),
    counted: list(file.counted, isExchangeCounted),
    stopped: newest(list(file.stopped, isExchangeStop), EXCHANGE_STOPS_LIMIT),
    debts: newest(
      list(file.debts, isExchangeDebt).filter((debt) => kept(debt.atMs)),
      EXCHANGE_DEBTS_LIMIT,
    ),
  };
}
