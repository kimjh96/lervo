// The core link's side of conversations (Lervo ADE rooms): what the core knows of each session's
// conversation, which session of an agent works, and how a delivered turn shows. It calls nobody:
// only a change of a work record does (ADR-0700).
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { ClaimLines } from "./claim-lines.js";
import { SessionActivity } from "./room-activity.js";
import { deliveredTurnEvents } from "./room-delivered-turn.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import type { CrossedRelation } from "./room-crossed-relation.js";
import { lervoTurn } from "./room-lervo-turn.js";
import { peerReads, type PeerReads } from "./room-transcript-content.js";
import { TurnCheckRetries, type TurnCheckRetryPorts } from "./turn-check-retry.js";

/** The most deliveries one `decoder.decoded` answer carries (core-link contract). */
const ANSWER_DELIVERIES = 16;
/** Lervo's own turns that wait for a decoder's answer to carry them; the oldest drop past it. */
const WAITING_KEPT = 256;

/** What a decoder's answer carries for the room: the events to show, and Lervo's own turns. */
export interface RoomOutput {
  readonly events: readonly HostedDecodedEvent[];
  readonly deliveries: readonly RoomDelivery[];
}

/** Of an agent's `sessions` in a conversation, the one that worked last, as the records say. */
export type LastWorked = (
  workspaceId: string,
  agentId: string,
  sessions: readonly string[],
) => Promise<string | null>;

/**
 * A turn this process made, as it made it: the agent whose words it carries, and how the
 * conversation it crossed from relates to the receiving one (ADR-0763).
 */
export interface LiveDelivery {
  readonly fromAgentId: string;
  readonly relation?: CrossedRelation;
}

/**
 * Who sent a delivered turn, from Lervo's own records only, never from a name a session gives
 * itself (pli_79b5ffe8); null when they do not say.
 */
export interface DeliverySenders {
  /** Of a turn this process made, by its delivery. */
  live(deliveryId: string): LiveDelivery | null;
  /** Of turns read back from a transcript, by their texts; null for no text. */
  readBack(texts: readonly (string | null)[]): Promise<readonly (string | null)[]>;
}

/**
 * What a decoder's session host reads: deliveries (ADR-0657), and a peer message's origin
 * (ADR-0670) and sending agent (pli_79b5ffe8).
 */
export const roomReads = (request: Readonly<Record<string, unknown>>) =>
  [request.deliveries === true, peerReads(request)] as const;

export class RoomLink {
  private readonly contexts = new Map<string, RoomContext>();
  private readonly delivering = new Set<string>();
  /** What each decoder's session host reads of a peer message (ADR-0670, pli_79b5ffe8). */
  private readonly peerReads = new Map<string, PeerReads>();
  /** The decoder that serves each session now. */
  private readonly sessions = new Map<string, string>();
  private readonly activity = new SessionActivity(Date.now);
  private readonly waiting: RoomDelivery[] = [];
  /** Checks again after a turn that ended unchecked (#819); absent, nothing does. */
  private readonly checks: TurnCheckRetries | undefined;

  constructor(
    private readonly load: ((sessionId: string) => Promise<RoomContext | null>) | undefined,
    private readonly track: (task: Promise<void>) => void,
    checks?: Omit<TurnCheckRetryPorts, "deliver">,
    private readonly lastWorked: LastWorked = async () => null,
    private readonly claims: ClaimLines = new ClaimLines(),
    private readonly senders: DeliverySenders["live"] = () => null,
  ) {
    this.checks =
      checks === undefined
        ? undefined
        : new TurnCheckRetries({ ...checks, deliver: (id, text) => this.fromLervo(id, text) });
  }

  /** Lervo's own turn for a session, carried by the next answer. */
  fromLervo(sessionId: string, message: string): boolean {
    const context = this.contexts.get(sessionId);
    if (context === undefined) return false;
    const { workspaceId, agentId } = context;
    const deliveryId = crypto.randomUUID();
    this.waiting.push(lervoTurn({ deliveryId, workspaceId, agentId, sessionId, message }));
    if (this.waiting.length > WAITING_KEPT) this.waiting.shift();
    return true;
  }

  /**
   * A decoder the session host opened or named. Settles once its conversation is known or failed to
   * load, and never rejects; `null` when the session host performs no deliveries.
   */
  opened(
    decoderId: string,
    sessionId: string | undefined,
    deliveries: boolean,
    reads: PeerReads = {},
  ): Promise<void> | null {
    this.peerReads.set(decoderId, reads);
    if (sessionId === undefined || !deliveries) return null;
    this.delivering.add(decoderId);
    this.sessions.set(sessionId, decoderId);
    const known = this.refresh(sessionId);
    // A wait an earlier resident left, as one of a suspended agent stays, is taken up once the
    // session's conversation is known, so a restart does not leave it unchecked (Bora, #1849).
    const { checks } = this;
    if (checks !== undefined) this.track(known.then(() => checks.ended(sessionId)));
    return known;
  }

  /** A decoder closed. A session's earlier decoder closing late leaves the session as it is. */
  closed(decoderId: string, sessionId: string | undefined): void {
    this.delivering.delete(decoderId);
    this.peerReads.delete(decoderId);
    if (sessionId === undefined || this.sessions.get(sessionId) !== decoderId) return;
    this.sessions.delete(sessionId);
    this.contexts.delete(sessionId);
    this.activity.forget(sessionId);
    this.claims.forget(sessionId);
  }

  /**
   * Of an agent's `sessions`, the one a join continues: the one whose turn runs now, else the one
   * that worked last. Null when none of that is known, and the launch records decide.
   */
  async working(
    workspaceId: string,
    agentId: string,
    sessions: readonly string[],
  ): Promise<string | null> {
    const running = this.activity.running(sessions);
    if (running !== null) return running;
    const last = await this.lastWorked(workspaceId, agentId, sessions).catch(() => null);
    return last ?? this.activity.working(sessions);
  }

  /** A session's process ended. It stays the agent's session that worked last. */
  exited(sessionId: string): void {
    this.activity.stopped(sessionId);
  }

  /** Reloads every session's conversation after an agent joined one. */
  joined(): void {
    for (const sessionId of this.sessions.keys()) void this.refresh(sessionId);
  }

  private refresh(sessionId: string): Promise<void> {
    const { load } = this;
    if (load === undefined) return Promise.resolve();
    const known = load(sessionId).then(
      (context) => {
        if (context !== null && this.sessions.has(sessionId)) this.contexts.set(sessionId, context);
      },
      // A conversation that fails to load is read again with the session's next turn.
      () => undefined,
    );
    this.track(known);
    return known;
  }

  /** What `send` showed of a turn the session host wrote; a delivered one shows as its sender's. */
  sent(
    decoderId: string,
    sessionId: string | undefined,
    deliveryId: string | undefined,
    events: readonly HostedDecodedEvent[],
  ): readonly HostedDecodedEvent[] {
    if (sessionId === undefined || !this.delivering.has(decoderId)) return events;
    // Each turn rereads its conversation, so a change of the team shows with the next one.
    void this.refresh(sessionId);
    this.checks?.started(sessionId);
    this.activity.began(sessionId);
    if (deliveryId === undefined) return events;
    const reads = this.peerReads.get(decoderId) ?? {};
    const live = this.senders(deliveryId);
    const fromAgentId = reads.sender === true ? (live?.fromAgentId ?? null) : null;
    const relationOf = () => live?.relation;
    return events.flatMap((event) =>
      event.kind === "item" && event.content.kind === "user_message"
        ? deliveredTurnEvents(event, event.content.text, { ...reads, fromAgentId, relationOf })
        : [event],
    );
  }

  /** A decoder's output with the lines of its claims, and Lervo's own turns that fit the answer. */
  output(
    decoderId: string,
    sessionId: string | undefined,
    events: readonly HostedDecodedEvent[],
  ): RoomOutput {
    if (sessionId === undefined || !this.delivering.has(decoderId))
      return { events, deliveries: [] };
    this.activity.decoded(sessionId, events);
    if (this.checks !== undefined && events.some(turnEnded))
      this.track(this.checks.ended(sessionId));
    const context = this.contexts.get(sessionId);
    const nameOf = (agentId: string) =>
      context?.team.find((agent) => agent.agentId === agentId)?.displayName ?? null;
    return {
      events: this.claims.annotate(sessionId, context?.agentId ?? null, events, nameOf),
      deliveries: this.waiting.splice(0, ANSWER_DELIVERIES),
    };
  }
}

const turnEnded = (event: HostedDecodedEvent): boolean =>
  event.kind === "status" && event.event === "turn_finished";
