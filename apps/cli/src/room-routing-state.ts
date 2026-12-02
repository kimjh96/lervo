// What a room's routing must keep across a resident core's restart (Lervo ADE rooms, "State,
// events, privacy, and failure meaning"): the answers agents owe, the deliveries the session host
// has not sent yet, the delivered turns that have not ended, and the mentions already answered.
// It holds identifiers, names, depths, and times only, never message text. Every change is a
// small operation, so two resident processes that overlap during a CLI upgrade never overwrite
// each other's state.
import {
  applyExchangeChange,
  type ExchangeChange,
  type CountedMention,
  type ExchangeCounted,
  type ExchangeDebt,
  type ExchangeStop,
  type HeldKind,
  type HoldReason,
} from "./room-exchange-state.js";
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
  /**
   * A waited batch: the deliveries it carries, newest first, each still pending under its own
   * ID with its own mention (Lervo ADE rooms, "Turns that waited, and anchors that moved").
   */
  readonly members?: readonly string[];
  /**
   * Held for its recipient: its session's turn runs, the exchange's window was full, or its
   * loop stopped. Its text is in the holding process's memory alone; a process that starts reads
   * it back from the sender's transcript, or says that it could not.
   */
  readonly heldFor?: HeldFor;
  /** Lervo's turn for an event the agent waited on (ADR-0696), which starts its chain again. */
  readonly wake?: true;
  /** For a batch: the merged mentions it counts, which close with it. */
  readonly countedMentions?: readonly CountedMention[];
  /** When its message was sent, when that is known; a held one shows it however late it goes. */
  readonly sentAtMs?: number;
  readonly atMs: number;
}

/**
 * Where a held delivery waits and why: the recipient's session (none when it joins), its
 * conversation and agent, who holds the text, and what rebuilds the turn after a restart.
 */
export interface HeldFor {
  readonly sessionId: string | null;
  readonly workspaceId: string;
  readonly agentId: string;
  /** The resident process that holds the text, as `<pid>:<instance>`. */
  readonly holder: string;
  /** Why it waits; absent in files from before reasons, where it is `busy`. */
  readonly reason?: HoldReason;
  /** A digest of the sender's message alone, which finds it in the sender's transcript. */
  readonly digest?: string;
  readonly fromAgentId?: string;
  /** The sender's role name, which the rebuilt turn's first line shows. */
  readonly fromRole?: string;
  /** The sender's session, whose transcript holds the message. */
  readonly fromSessionId?: string;
  readonly kind?: HeldKind;
  /** The stopped loop that holds it, which only that loop's decision releases. */
  readonly loopId?: string;
  /**
   * For Lervo's line held in place of a message no transcript gave back: that message's sender
   * and when it was held, from which the same line is made again after another restart.
   */
  readonly lostFrom?: string;
  readonly lostAtMs?: number;
}

/** Why a held delivery waits, `busy` for an entry from before reasons. */
export const reasonOf = (held: HeldFor): HoldReason => held.reason ?? "busy";

/** The most deliveries held at once across sessions; each is exempt from the pending limit. */
export const ROUTING_HELD_LIMIT = 128;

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
  /** Each recipient's oldest held messages, counted at the exchange queue's bound. */
  readonly counted: readonly ExchangeCounted[];
  /** Conversations whose loop stopped, until the owner's turn or a decider resumes it. */
  readonly stopped: readonly ExchangeStop[];
  /** Loops their own lead resumed with no product owner hired, kept as Lervo debt for a day. */
  readonly debts: readonly ExchangeDebt[];
}

export const EMPTY_ROUTING_STATE: RoutingState = {
  owed: [],
  deliveries: [],
  receipts: [],
  answered: [],
  worked: [],
  counted: [],
  stopped: [],
  debts: [],
};

/** One change to the state, small enough to apply again to a newer copy of it. */
export type RoutingChange =
  | ExchangeChange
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
  | { readonly kind: "held"; readonly deliveryId: string; readonly heldFor: HeldFor }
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

export const newest = <T>(items: readonly T[], limit: number): T[] => items.slice(-limit);

/**
 * The pending deliveries within their bounds: the held ones and the rest, kept apart so a burst
 * of others never evicts a held one. The holder merges held ones into a count before this bound.
 */
export function boundedDeliveries(deliveries: readonly PendingDelivery[]): PendingDelivery[] {
  const held = deliveries.filter((delivery) => delivery.heldFor !== undefined);
  const rest = deliveries.filter((delivery) => delivery.heldFor === undefined);
  return [...newest(held, ROUTING_HELD_LIMIT), ...newest(rest, ROUTING_DELIVERY_LIMIT)];
}

/** `state` after `change`. Applying a change twice leaves what applying it once leaves. */
export function applyRoutingChange(state: RoutingState, change: RoutingChange): RoutingState {
  switch (change.kind) {
    case "held_counted": {
      const merged = new Set(change.deliveryIds);
      return applyExchangeChange(
        {
          ...state,
          deliveries: state.deliveries.filter((delivery) => !merged.has(delivery.deliveryId)),
        },
        change,
      );
    }
    case "held_batched": {
      const batched = new Set(change.deliveryIds);
      return {
        ...state,
        deliveries: state.deliveries.map((delivery) => {
          if (!batched.has(delivery.deliveryId) || delivery.heldFor === undefined) return delivery;
          const { heldFor: _held, ...member } = delivery;
          return member;
        }),
      };
    }
    case "held_uncounted":
    case "exchange_stopped":
    case "exchange_debt":
    case "exchange_resumed":
      return applyExchangeChange(state, change);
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
      // A held delivery waits up to the hold limit; a burst of others never evicts it.
      return { ...state, deliveries: boundedDeliveries([...others, change.delivery]) };
    }
    case "held":
      return {
        ...state,
        deliveries: state.deliveries.map((delivery) =>
          delivery.deliveryId === change.deliveryId
            ? { ...delivery, heldFor: change.heldFor }
            : delivery,
        ),
      };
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
