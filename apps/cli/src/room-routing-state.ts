// What a room's routing must keep across a resident core's restart (Lervo ADE rooms, "State,
// events, privacy, and failure meaning"): the answers agents owe, the deliveries the session host
// has not sent yet, the delivered turns that have not ended, and the mentions already answered.
// It holds identifiers, names, depths, and times only, never message text. Every change is a
// small operation, so two resident processes that overlap during a CLI upgrade never overwrite
// each other's state.
import type { HandOffOrigin } from "./room-handoffs.js";
import type { RoomMention } from "./room-ledger.js";

/** The most entries of each kind kept; the oldest are dropped past it. */
export const ROUTING_OWED_LIMIT = 512;
export const ROUTING_DELIVERY_LIMIT = 256;
export const ROUTING_RECEIPT_LIMIT = 256;
export const ROUTING_ANSWERED_LIMIT = 1024;
export const ROUTING_WORKED_LIMIT = 512;
/** How long an entry is kept. Past it, an answer still owed or a turn still open is given up. */
export const ROUTING_KEPT_MS = 24 * 60 * 60 * 1000;

/** One agent that owes an answer in a conversation, and one agent waiting for it. */
export interface OwedAnswer {
  readonly workspaceId: string;
  /** The agent that was asked. */
  readonly agentId: string;
  /** The agent that asked. */
  readonly waiting: string;
  readonly atMs: number;
  /** A turn that asked another agent first already reached the waiting agent as progress. */
  readonly told?: true;
}

/** A turn the router handed the session host, which has not sent it yet. */
export interface PendingDelivery {
  readonly deliveryId: string;
  readonly depth: number;
  /** The sender's display name. */
  readonly from: string;
  /** Where work handed out here came from, which its first line names (ADR-0657). */
  readonly origin?: HandOffOrigin;
  /** What a mention's delivery keeps for its records. */
  readonly mention?: RoomMention;
  /** A digest of the turn's text, which finds the turn's own line in the transcript. */
  readonly digest?: string;
  /** The owner's own turn, which shows as the owner's message and needs no answer. */
  readonly owner?: true;
  /** Progress: the turn of an agent that owes the receiver an answer and asked another first. */
  readonly progress?: true;
  readonly atMs: number;
}

/** A delivered turn whose end the router has not routed: its receipt, and where it runs. */
export interface DeliveredTurn {
  readonly mentionId: string;
  readonly sessionId: string;
  readonly depth: number;
  /** The receipt's event: the delivery's `room.mention.delivered`. */
  readonly eventId: string;
  readonly mention: RoomMention;
  readonly deliveredAtMs: number;
  /** A digest of the delivered text, when the process that made the delivery kept one. */
  readonly digest?: string;
  /** Progress delivered the turn, so its end keeps the answers its agent owes. */
  readonly progress?: true;
  /** The claim of the process that is routing the turn's end, until the mention closes. */
  readonly claim?: TurnClaim;
}

/**
 * A process's claim of a delivered turn: it routes the turn's end, and no other process does
 * while it runs. The mention closes later, in the write that records what the turn set off, so
 * a process that ends in between leaves the claim, and another process takes it over.
 */
export interface TurnClaim {
  /** The claim's own name, apart from every other claim. */
  readonly by: string;
  /** The resident process that claimed, as `<pid>:<instance>`. */
  readonly holder: string;
  readonly atMs: number;
}

/** A mention whose delivered turn is routed or closed, and the claim that took it. */
export interface AnsweredMention {
  readonly mentionId: string;
  readonly atMs: number;
  /** The claim that took the turn; whoever asks again with another claim is refused. */
  readonly by?: string;
}

/** The session of an agent that worked last in a conversation: it began or ended a turn. */
export interface WorkedSession {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly atMs: number;
}

export interface RoutingState {
  readonly owed: readonly OwedAnswer[];
  readonly deliveries: readonly PendingDelivery[];
  readonly receipts: readonly DeliveredTurn[];
  /** Mentions whose delivered turn was routed, so no turn is routed twice. */
  readonly answered: readonly AnsweredMention[];
  /**
   * Each agent's session that worked last in each conversation, so a turn still reaches it
   * after the process that saw it work ended. Bounded by count alone: an agent that rested a
   * day is still reached in the session it worked in.
   */
  readonly worked: readonly WorkedSession[];
}

export const EMPTY_ROUTING_STATE: RoutingState = {
  owed: [],
  deliveries: [],
  receipts: [],
  answered: [],
  worked: [],
};

/** One change to the state, small enough to apply again to a newer copy of it. */
export type RoutingChange =
  | { readonly kind: "owe"; readonly owed: OwedAnswer }
  | {
      readonly kind: "settle";
      readonly workspaceId: string;
      readonly agentId: string;
      readonly waiting: string;
    }
  | {
      readonly kind: "told";
      readonly workspaceId: string;
      readonly agentId: string;
      readonly waiting: string;
    }
  | { readonly kind: "worked"; readonly worked: WorkedSession }
  | { readonly kind: "made"; readonly delivery: PendingDelivery }
  | { readonly kind: "taken"; readonly deliveryId: string }
  | { readonly kind: "delivered"; readonly turn: DeliveredTurn }
  /**
   * Closes a mention: by the claim `by` that routed its turn, or one no claim holds. `changes`
   * are what that routing changed. They are applied with the close or not at all, so a process
   * whose claim was taken over leaves nothing of its routing behind.
   */
  | {
      readonly kind: "answered";
      readonly mentionId: string;
      readonly atMs: number;
      readonly by?: string;
      readonly changes?: readonly RoutingChange[];
    }
  /**
   * Takes a delivered turn for routing, unless another claim holds it. `over` names the claim
   * this one replaces, whose process no longer runs.
   */
  | {
      readonly kind: "claim";
      readonly mentionId: string;
      readonly atMs: number;
      readonly by: string;
      readonly holder: string;
      readonly over?: string;
    };

const newest = <T>(items: readonly T[], limit: number): T[] => items.slice(-limit);

/** `state` after `change`. Applying a change twice leaves what applying it once leaves. */
export function applyRoutingChange(state: RoutingState, change: RoutingChange): RoutingState {
  switch (change.kind) {
    case "owe": {
      const { workspaceId, agentId, waiting } = change.owed;
      const others = state.owed.filter(
        (owed) =>
          owed.workspaceId !== workspaceId || owed.agentId !== agentId || owed.waiting !== waiting,
      );
      return { ...state, owed: newest([...others, change.owed], ROUTING_OWED_LIMIT) };
    }
    case "settle":
      return {
        ...state,
        owed: state.owed.filter(
          (owed) =>
            owed.workspaceId !== change.workspaceId ||
            owed.agentId !== change.agentId ||
            owed.waiting !== change.waiting,
        ),
      };
    case "told":
      return {
        ...state,
        owed: state.owed.map((owed) =>
          owed.workspaceId === change.workspaceId &&
          owed.agentId === change.agentId &&
          owed.waiting === change.waiting
            ? { ...owed, told: true as const }
            : owed,
        ),
      };
    case "worked": {
      const { workspaceId, agentId } = change.worked;
      const others = state.worked.filter(
        (worked) => worked.workspaceId !== workspaceId || worked.agentId !== agentId,
      );
      return { ...state, worked: newest([...others, change.worked], ROUTING_WORKED_LIMIT) };
    }
    case "made": {
      const others = state.deliveries.filter(
        (delivery) => delivery.deliveryId !== change.delivery.deliveryId,
      );
      return {
        ...state,
        deliveries: newest([...others, change.delivery], ROUTING_DELIVERY_LIMIT),
      };
    }
    case "taken":
      return {
        ...state,
        deliveries: state.deliveries.filter(
          (delivery) => delivery.deliveryId !== change.deliveryId,
        ),
      };
    case "delivered": {
      // A mention already answered never opens again, such as when two processes saw its turn.
      if (state.answered.some((answered) => answered.mentionId === change.turn.mentionId))
        return state;
      const others = state.receipts.filter((turn) => turn.mentionId !== change.turn.mentionId);
      return { ...state, receipts: newest([...others, change.turn], ROUTING_RECEIPT_LIMIT) };
    }
    case "answered": {
      const { mentionId, atMs, by } = change;
      // A mention closes once. A turn another claim holds is that claim's to close.
      if (state.answered.some((answered) => answered.mentionId === mentionId)) return state;
      const held = state.receipts.find((turn) => turn.mentionId === mentionId)?.claim;
      if (held !== undefined && held.by !== by) return state;
      const routed = (change.changes ?? []).reduce(applyRoutingChange, state);
      return {
        ...routed,
        receipts: routed.receipts.filter((turn) => turn.mentionId !== mentionId),
        answered: newest(
          [...routed.answered, { mentionId, atMs, ...(by === undefined ? {} : { by }) }],
          ROUTING_ANSWERED_LIMIT,
        ),
      };
    }
    case "claim": {
      const { mentionId, atMs, by, holder } = change;
      if (state.answered.some((answered) => answered.mentionId === mentionId)) return state;
      const turn = state.receipts.find((kept) => kept.mentionId === mentionId);
      // A mention whose turn the state no longer holds has nothing to keep open: the claim
      // closes it at once, and the first claim stands.
      if (turn === undefined)
        return {
          ...state,
          answered: newest([...state.answered, { mentionId, atMs, by }], ROUTING_ANSWERED_LIMIT),
        };
      // The claim that holds the turn stands. Under the file's lock this decides between two
      // processes; only the claim it names as over, whose process ended, gives way.
      if (turn.claim !== undefined && turn.claim.by !== by && turn.claim.by !== change.over)
        return state;
      return {
        ...state,
        receipts: state.receipts.map((kept) =>
          kept === turn ? { ...turn, claim: { by, holder, atMs } } : kept,
        ),
      };
    }
  }
}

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

function isOwed(value: unknown): value is OwedAnswer {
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

function isDelivery(value: unknown): value is PendingDelivery {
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
    (delivery.origin === undefined || isOrigin(delivery.origin)) &&
    (delivery.mention === undefined || isMention(delivery.mention))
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
    deliveries: newest(
      list(file.deliveries, isDelivery).filter((delivery) => kept(delivery.atMs)),
      ROUTING_DELIVERY_LIMIT,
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
  };
}
