// One session's running turn as the room router follows it (Lervo ADE rooms, "Routing"): the
// last message the agent published, and the receipt of the mention that delivered the turn.
import type { HostedDecodedContent, HostedDecodedEvent } from "@lervo/adapter-contract";

import type { RoomReceipt } from "./room-ledger.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import { callReport, type CallReport, type TurnWork } from "./room-turn-work.js";

/** A finished call of a turn, not judged yet: what it did, and when. */
export interface TurnCall {
  readonly report: CallReport;
  readonly atMs: number;
}

/** What a turn did as this process saw it, from its start. */
export interface TurnSeen {
  readonly beganMs: number;
  /** Calls that wait to be judged: the conversation of a session may load after they end. */
  calls: TurnCall[];
  /** Calls whose command could not be followed. */
  unread: number;
  /** A call whose provider does not say what it acted on. */
  unseen: boolean;
  /** What the calls judged so far did. */
  did: TurnWork;
}

/** Calls of one turn kept until they are judged; past it the newest are kept. */
const CALLS_KEPT = 256;

export interface SessionTurn {
  depth: number;
  /** The receipt of the mention that delivered this turn, which attests the agent's note. */
  receipt?: RoomReceipt | undefined;
  /** The agent message the turn ended with: the last one it published. */
  last: string | null;
  streaming: string | null;
  /**
   * A delivery this process does not know yet, which another resident process made: its records
   * follow once the routing state is read again.
   */
  awaiting?: { readonly deliveryId: string; readonly atMs: number };
  /** The owner's turns written to the session since its last turn ended. */
  owner?: string[];
  /** Progress started the turn: its end keeps what the agent owes (Lervo ADE rooms, "Routing"). */
  progress?: true;
  /** The delivery that started the turn, which tells an answer to a report from a new request. */
  delivery?: string;
  /** For a waited batch, the deliveries it carries: the turn answers each of them. */
  members?: readonly string[];
  /** The agents whose message started the turn, one or a waited batch's senders. */
  senders?: readonly string[];
  /** An event the agent waited on woke the turn (ADR-0696), which starts its chain again. */
  wake?: true;
  /** What the turn did; absent for a turn this process did not see begin. */
  work?: TurnSeen;
}

/** A turn that ended with a message, which the router routes once. */
export interface EndedTurn {
  readonly depth: number;
  readonly receipt?: RoomReceipt | undefined;
  readonly text: string;
  /**
   * When the turn ended, which is when its message was sent: never when it is routed, which a
   * restart or a conversation that loads late puts off. Absent when it is not known.
   */
  readonly endedAtMs?: number;
  /** Progress started the turn, so it answers only the agents it names. */
  readonly progress?: true;
  /** The deliveries that started the turn: one, or a waited batch's and each it carries. */
  readonly started?: readonly string[];
  /**
   * Agents whose mention of this agent waits, held for its next turn: this turn never saw it,
   * so it answers none of them.
   */
  readonly unseen?: ReadonlySet<string>;
  /** Agents whose message this turn received: it answers them even when another of theirs waits. */
  readonly seen?: ReadonlySet<string>;
  /** An event the agent waited on woke the turn. */
  readonly wake?: true;
  /** The session that spoke the turn, whose transcript holds its message. */
  readonly sessionId?: string;
  /** What the turn did; absent for a turn this process did not see begin, which never counts. */
  readonly work?: TurnSeen;
}

export const receiptOf = (turn: DeliveredTurn): RoomReceipt => ({
  eventId: turn.eventId,
  mentionId: turn.mentionId,
  mention: turn.mention,
});

/**
 * A session's turn as a process that did not see it start takes it up: the delivered turn still
 * open for the session, when the routing state kept one, so its end is routed as it would have
 * been.
 */
export function resumedTurn(open: DeliveredTurn | undefined): SessionTurn {
  if (open === undefined) return { depth: 0, last: null, streaming: null };
  return {
    depth: open.depth,
    last: null,
    streaming: null,
    receipt: receiptOf(open),
    ...(open.progress === true ? { progress: true } : {}),
  };
}

export const newWork = (beganMs: number): TurnSeen => ({
  beganMs,
  calls: [],
  unread: 0,
  unseen: false,
  did: "nothing",
});

/** Keeps what a decoded item shows the turn did. */
function followCall(turn: SessionTurn, content: HostedDecodedContent, atMs: number): void {
  const report = turn.work === undefined ? null : callReport(content);
  if (report === null || turn.work === undefined) return;
  if (report === "unseen") {
    turn.work.unseen = true;
    return;
  }
  if (report.unread) turn.work.unread += 1;
  turn.work.calls = [...turn.work.calls, { report, atMs }].slice(-CALLS_KEPT);
}

/** Follows the agent's messages, and what its calls did, through one decoded event. */
export function followTurn(turn: SessionTurn, event: HostedDecodedEvent, atMs: number): void {
  if (event.kind === "status" && event.event === "turn_started" && turn.last === null)
    turn.work ??= newWork(atMs);
  if (event.kind === "item") followCall(turn, event.content, atMs);
  const agentText = (content: HostedDecodedContent) =>
    content.kind === "agent_message" ? content.text : null;
  if (event.kind === "item") turn.last = agentText(event.content) ?? turn.last;
  else if (event.kind === "start") turn.streaming = agentText(event.content);
  else if (event.kind === "delta" && turn.streaming !== null) turn.streaming += event.text;
  else if (event.kind === "finish" && turn.streaming !== null) {
    turn.last = turn.streaming;
    turn.streaming = null;
  }
}

/**
 * Ends the turn, and answers what it ended with, or null for a turn that published no message.
 * A receipt such a turn held stays open in the routing state: the router did not follow the
 * message, as after a restart, so the transcript says what the turn ended with.
 */
export function endTurn(turn: SessionTurn, endedAtMs: number): EndedTurn | null {
  const text = turn.last;
  turn.last = null;
  const receipt = turn.receipt;
  delete turn.receipt;
  const progress = turn.progress === true ? { progress: true as const } : {};
  delete turn.progress;
  const started =
    turn.delivery === undefined ? {} : { started: [turn.delivery, ...(turn.members ?? [])] };
  const seen = turn.senders === undefined ? {} : { seen: new Set(turn.senders) };
  const wake = turn.wake === true ? { wake: true as const } : {};
  delete turn.wake;
  const work = turn.work === undefined ? {} : { work: turn.work };
  delete turn.work;
  delete turn.delivery;
  delete turn.members;
  delete turn.senders;
  return text === null
    ? null
    : {
        depth: turn.depth,
        receipt,
        text,
        endedAtMs,
        ...progress,
        ...started,
        ...seen,
        ...wake,
        ...work,
      };
}
