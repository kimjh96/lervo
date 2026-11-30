// The core link's side of rooms: which decoders route, and what their answers carry.
import type { HostedDecodedContent, HostedDecodedEvent } from "@lervo/adapter-contract";

import { ClaimLines } from "./claim-lines.js";
import { readEnvelope } from "./room-envelope.js";
import type { ConversationNote } from "./conversation-notes.js";
import type { RoomEvent } from "./room-events.js";
import { type DeliveredTurnEnd, RoomRecovery } from "./room-recovery.js";
import { RoomRouter, type RoomContext, type RoomDelivery } from "./room-router.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import { RoomRoutingStore, type RoutingFile } from "./room-routing-store.js";
import type { PendingSend } from "./room-sends.js";
import type { PendingStart } from "./room-starts.js";

/** Reading and settling the work agents sent to teammates' conversations (ADR-0657). */
export interface RoomSends {
  readonly load: (agentId: string) => Promise<readonly PendingSend[]>;
  /** Drops a send once its delivery went out, so a restarted core never delivers it again. */
  readonly settle: (sendId: string) => Promise<unknown>;
  /** Notes the owner's turn in a conversation, which ends a lead's run of sends (ADR-0670). */
  readonly ownerSpoke?: (workspaceId: string) => Promise<unknown>;
}

/**
 * What lets a room's answers outlive the resident process (Lervo ADE rooms, "Answers across a
 * restart"): the routing state's file, and a reader of a delivered turn's own transcript.
 */
export interface RoomKept {
  readonly file: RoutingFile;
  readonly readTurn: (turn: DeliveredTurn) => Promise<DeliveredTurnEnd | null>;
}

/** What a decoder's answer carries for the room: the events to show, and turns for other agents. */
export interface RoomOutput {
  events: readonly HostedDecodedEvent[];
  deliveries?: RoomDelivery[];
  /**
   * The whole answer, when the output ends a delivered turn whose claim the routing state's
   * file has to confirm: the answer waits for it and then carries what the turn sets off.
   */
  settled?: Promise<RoomOutput>;
}

/** Opened conversations remembered so a start opens once; far more than starts can wait. */
const OPENED_KEPT = 64;
/** The most deliveries one `decoder.decoded` answer carries (core-link contract). */
const ANSWER_DELIVERIES = 16;
/** Recovered deliveries that wait for a decoder's answer to carry them; the oldest drop past it. */
const RECOVERED_KEPT = 256;

/**
 * Routes the decoders the session host opened with `deliveries` (Lervo ADE rooms, "The core link
 * and the session host"). A decoder opened without it answers exactly as before, so an older
 * session host never receives a field it does not know.
 */
export class RoomLink {
  private readonly router: RoomRouter;
  private readonly delivering = new Set<string>();
  /** Decoders whose session host reads a peer message's `origin` (ADR-0670). */
  private readonly peerOrigin = new Set<string>();
  private readonly sessions = new Map<string, string>();
  /** Each agent's pending starts, as last read: the file is read off the decoder's path. */
  private readonly starts = new Map<string, readonly PendingStart[]>();
  /** Conversations whose opening delivery went out, so a start opens once. */
  private readonly startsOpened = new Set<string>();
  /** Each agent's pending sends, as last read, and those already delivered. */
  private readonly sends = new Map<string, readonly PendingSend[]>();
  private readonly sendsDelivered = new Set<string>();
  private readonly routing: RoomRoutingStore;
  private readonly recovery: RoomRecovery | undefined;
  /** Turns a recovered turn's end set off, waiting for a decoder's answer to carry them. */
  private readonly recovered: RoomDelivery[] = [];
  /** Settles once the routing state was read, and the turns left open were looked at. */
  readonly restored: Promise<void>;

  constructor(
    private readonly load: ((sessionId: string) => Promise<RoomContext | null>) | undefined,
    private readonly track: (task: Promise<void>) => void,
    private readonly loadStarts?: (agentId: string) => Promise<readonly PendingStart[]>,
    private readonly claims: ClaimLines = new ClaimLines(),
    /** Keeps the room's records in its repository; absent, the room records nothing. */
    recordEvents?: (repositoryRoot: string, events: readonly RoomEvent[]) => Promise<unknown>,
    /** Writes an agent's note after a turn a mention delivered; absent, no note is written. */
    writeNote?: (note: ConversationNote) => Promise<unknown>,
    private readonly roomSends?: RoomSends,
    /** Absent, the room keeps nothing across a restart, as before. */
    kept?: RoomKept,
  ) {
    // Records and notes go out off the decoder's path, and a failed one changes nothing here.
    const background = (work: Promise<unknown>) =>
      this.track(
        work.then(
          () => undefined,
          () => undefined,
        ),
      );
    this.routing = new RoomRoutingStore(Date.now, kept?.file, this.track);
    this.router = new RoomRouter(
      undefined,
      undefined,
      (root, events) => {
        if (recordEvents !== undefined) background(recordEvents(root, events));
      },
      (note) => {
        if (writeNote !== undefined) background(writeNote(note));
      },
      this.routing,
    );
    this.recovery =
      kept === undefined || this.load === undefined
        ? undefined
        : new RoomRecovery(this.router, {
            load: this.load,
            readTurn: kept.readTurn,
            deliver: (deliveries) => this.keep(deliveries),
          });
    // A process that starts reads what the one before it left, then looks at the delivered turns
    // still open: those whose transcripts show they ended are routed now.
    const read = this.routing.sync();
    this.restored = read;
    this.track(read.then(() => this.look(undefined, false)));
  }

  /** Looks at the delivered turns still open, off the decoder's path. */
  private look(sessionId: string | undefined, over: boolean): Promise<void> {
    return this.recovery?.look(sessionId, over) ?? Promise.resolve();
  }

  /** Keeps recovered deliveries until a decoder's answer carries them to the session host. */
  private keep(deliveries: readonly RoomDelivery[]): void {
    this.recovered.push(...deliveries);
    if (this.recovered.length > RECOVERED_KEPT)
      this.recovered.splice(0, this.recovered.length - RECOVERED_KEPT);
  }

  /** A decoder the session host opened or named; it routes when the host performs deliveries. */
  opened(
    decoderId: string,
    sessionId: string | undefined,
    deliveries: boolean,
    peerOrigin = false,
  ): void {
    if (peerOrigin) this.peerOrigin.add(decoderId);
    else this.peerOrigin.delete(decoderId);
    if (sessionId === undefined || !deliveries) return;
    this.delivering.add(decoderId);
    this.sessions.set(sessionId, decoderId);
    this.refresh(sessionId);
    // A decoder that opens again, as after a restart, may find its delivered turn already over.
    this.track(this.look(sessionId, false));
  }

  closed(decoderId: string, sessionId: string | undefined): void {
    this.delivering.delete(decoderId);
    this.peerOrigin.delete(decoderId);
    if (sessionId === undefined) return;
    this.sessions.delete(sessionId);
    this.router.forget(sessionId);
    this.claims.forget(sessionId);
  }

  /**
   * A session's process ended, as the session host reported: whatever turn it ran is over, so a
   * delivered turn of it that is still open is read back from its transcript.
   */
  exited(sessionId: string): void {
    this.track(this.look(sessionId, true));
  }

  /** Reloads every routed session's conversation after an agent joined it. */
  joined(): void {
    for (const sessionId of this.sessions.keys()) this.refresh(sessionId);
  }

  private refresh(sessionId: string): void {
    const load = this.load;
    if (load === undefined) return;
    // A conversation that fails to load routes nothing; its sessions still answer.
    this.track(
      load(sessionId).then(
        (context) => {
          if (context !== null && this.sessions.has(sessionId)) {
            this.router.know(sessionId, context);
            // A turn that ended before its conversation loaded is routed now.
            this.track(
              Promise.resolve(this.router.routeLate(sessionId)).then(
                (late) => this.keep(late.deliveries),
                () => undefined,
              ),
            );
            this.refreshStarts(context.agentId);
          }
        },
        () => undefined,
      ),
    );
  }

  /** Rereads an agent's pending starts and sends; a failed read keeps the last one. */
  private refreshStarts(agentId: string): void {
    const loadStarts = this.loadStarts;
    if (loadStarts !== undefined)
      this.track(
        loadStarts(agentId).then(
          (starts) => void this.starts.set(agentId, starts),
          () => undefined,
        ),
      );
    const roomSends = this.roomSends;
    if (roomSends !== undefined)
      this.track(
        roomSends.load(agentId).then(
          (sends) => void this.sends.set(agentId, sends),
          () => undefined,
        ),
      );
  }

  /** The sends of `agentId` its finished turn delivers, each once, settled off the path. */
  private sendsToDeliver(agentId: string): PendingSend[] {
    const waiting = (this.sends.get(agentId) ?? []).filter(
      (send) => !this.sendsDelivered.has(send.sendId),
    );
    for (const send of waiting) {
      this.sendsDelivered.add(send.sendId);
      const settle = this.roomSends?.settle(send.sendId);
      if (settle !== undefined)
        this.track(
          settle.then(
            () => undefined,
            () => undefined,
          ),
        );
    }
    if (this.sendsDelivered.size > OPENED_KEPT)
      for (const sendId of [...this.sendsDelivered].slice(
        0,
        this.sendsDelivered.size - OPENED_KEPT,
      ))
        this.sendsDelivered.delete(sendId);
    return waiting;
  }

  sent(
    decoderId: string,
    sessionId: string | undefined,
    deliveryId: string | undefined,
    events: readonly HostedDecodedEvent[],
  ): readonly HostedDecodedEvent[] {
    if (sessionId === undefined || !this.delivering.has(decoderId)) return events;
    // Each turn rereads its conversation, so an agent paused or retired since, by the interface
    // or the terminal, is no longer mentioned when this turn ends.
    this.refresh(sessionId);
    if (deliveryId === undefined) this.noteOwnerTurn(sessionId, events);
    const shown = this.router.sent(sessionId, deliveryId, events);
    this.settle(sessionId, deliveryId);
    return this.peerOrigin.has(decoderId) ? shown : shown.map(withoutOrigin);
  }

  /**
   * What a turn's start settles off the decoder's path: the routing state is read again, so a
   * delivery another resident process made is taken up. A delivery also proves that the
   * session's earlier turn is over, because the session host writes one only while no turn runs:
   * a delivered turn whose end never arrived is then read from its transcript. The owner's own
   * words prove nothing, since the session host writes them into a running turn.
   */
  private settle(sessionId: string, deliveryId: string | undefined): void {
    const read = this.routing.sync();
    this.track(
      read.then(() => {
        if (deliveryId !== undefined && this.router.awaiting(sessionId) === deliveryId)
          this.router.adopt(sessionId, deliveryId);
        return this.look(sessionId, deliveryId !== undefined);
      }),
    );
  }

  /** The turn's own deliveries, then the recovered ones that fit the answer's bound. */
  private withRecovered(deliveries: readonly RoomDelivery[]): RoomDelivery[] {
    const room = Math.max(0, ANSWER_DELIVERIES - deliveries.length);
    return [...deliveries, ...this.recovered.splice(0, room)];
  }

  /** A turn the owner typed, not one a delivery carried, ends a lead's run of sends there. */
  private noteOwnerTurn(sessionId: string, events: readonly HostedDecodedEvent[]): void {
    const ownerSpoke = this.roomSends?.ownerSpoke;
    const workspaceId = this.router.conversationOf(sessionId);
    if (ownerSpoke === undefined || workspaceId === null) return;
    if (!events.some((event) => event.kind === "item" && event.content.kind === "user_message"))
      return;
    this.track(
      ownerSpoke(workspaceId).then(
        () => undefined,
        () => undefined,
      ),
    );
  }

  /** What a decoder's output sets off; `settled` when the answer has to wait for a claim. */
  output(
    decoderId: string,
    sessionId: string | undefined,
    events: readonly HostedDecodedEvent[],
  ): RoomOutput {
    if (sessionId === undefined || !this.delivering.has(decoderId)) {
      // A decoder that names no session, or does not route, cannot say whose turn ended. That
      // turn may be a delivered one still open, so every open turn's transcript is asked.
      if (turnEnded(events)) this.track(this.look(undefined, false));
      return { events };
    }
    const { later, ...routed } = this.routed(sessionId, events);
    const carried = (more: readonly RoomOutput[]): RoomOutput => ({
      events: [...routed.events, ...more.flatMap((item) => item.events)],
      deliveries: this.withRecovered([
        ...routed.deliveries,
        ...more.flatMap((item) => item.deliveries ?? []),
      ]),
    });
    if (later.length === 0) return carried([]);
    return { events: routed.events, settled: Promise.all(later).then(carried) };
  }

  private routed(
    sessionId: string,
    events: readonly HostedDecodedEvent[],
  ): {
    events: readonly HostedDecodedEvent[];
    deliveries: RoomDelivery[];
    later: Promise<RoomOutput>[];
  } {
    const observed = this.router.observe(sessionId, events);
    const agentId = this.router.agentOf(sessionId);
    // The lines of the claims Lervo stopped or deferred follow the calls they concern.
    const routed = {
      ...observed,
      events: this.claims.annotate(sessionId, agentId, observed.events, (id) =>
        this.router.nameOf(sessionId, id),
      ),
    };
    const ended = turnEnded(events);
    // A turn that ended before its conversation loaded waits for it, so the load is tried again.
    // A delivered turn that ended without a message this process followed is read back.
    if (ended && this.router.hasLate(sessionId)) this.refresh(sessionId);
    else if (ended && this.router.open(sessionId).some((open) => !open.held))
      this.track(this.look(sessionId, true));
    if (agentId === null) return routed;
    // A start is recorded by a command the agent runs, so its tool line is the cue to reread.
    if (events.some((event) => event.kind === "item" && event.content.kind === "tool_activity"))
      this.refreshStarts(agentId);
    if (!ended) return routed;
    const waiting = (this.starts.get(agentId) ?? []).filter(
      (start) => !this.startsOpened.has(start.workspaceId),
    );
    for (const start of waiting) this.startsOpened.add(start.workspaceId);
    if (this.startsOpened.size > OPENED_KEPT)
      for (const workspaceId of [...this.startsOpened].slice(
        0,
        this.startsOpened.size - OPENED_KEPT,
      ))
        this.startsOpened.delete(workspaceId);
    const started = this.router.starts(sessionId, waiting);
    const sent = this.router.sends(sessionId, this.sendsToDeliver(agentId));
    return {
      events: [...routed.events, ...started.events, ...sent.events],
      deliveries: [...routed.deliveries, ...started.deliveries, ...sent.deliveries],
      later: routed.later,
    };
  }
}

const turnEnded = (events: readonly HostedDecodedEvent[]): boolean =>
  events.some((event) => event.kind === "status" && event.event === "turn_finished");

/**
 * A transcript item as a conversation shows it: a delivered turn reads as its sender's message,
 * with the conversation it crossed from when the reader asked for `peerOrigin`.
 */
export function roomTranscriptContent(
  content: HostedDecodedContent,
  peerOrigin = false,
): HostedDecodedContent {
  if (content.kind !== "user_message") return content;
  const read = readEnvelope(content.text);
  if (read === null) return content;
  return {
    kind: "peer_message",
    from: read.from,
    text: read.message,
    ...(peerOrigin && read.origin !== undefined ? { origin: read.origin } : {}),
  };
}

/** A decoded event without a peer message's `origin`, for a session host that does not read it. */
function withoutOrigin(event: HostedDecodedEvent): HostedDecodedEvent {
  if (event.kind !== "item" || event.content.kind !== "peer_message") return event;
  if (event.content.origin === undefined) return event;
  const { origin: _origin, ...content } = event.content;
  return { ...event, content };
}
