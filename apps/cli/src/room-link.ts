// The core link's side of rooms: which decoders route, and what their answers carry.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { ClaimLines } from "./claim-lines.js";
import { commitmentLines, type TakeCommitmentNotices } from "./room-commitment-lines.js";
import type { ConversationNote } from "./conversation-notes.js";
import type { RoomEvent } from "./room-events.js";
import { type DeliveredTurnEnd, RoomRecovery, type TurnOver } from "./room-recovery.js";
import { LERVO_SENDER, lervoTurn } from "./room-lervo-turn.js";
import { RoomRouter, type RoomContext, type RoomDelivery } from "./room-router.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import { RoomRoutingStore, type RoutingFile } from "./room-routing-store.js";
import { PendingHandOffs } from "./room-pending-handoffs.js";
import type { RoomSends } from "./room-send-desk.js";
import { RoomSendLink } from "./room-send-link.js";
import type { PendingStart } from "./room-starts.js";
import { withoutOrigin } from "./room-transcript-content.js";
import { TurnCheckRetries, type TurnCheckRetryPorts } from "./turn-check-retry.js";

/** What a decoder's session host reads: deliveries (ADR-0657) and a peer's origin (ADR-0670). */
export const roomReads = (request: Readonly<Record<string, unknown>>) =>
  [request.deliveries === true, request.peerOrigin === true] as const;

/**
 * What lets a room's answers outlive the resident process (Lervo ADE rooms, "Answers across a
 * restart"): the routing state's file, and a reader of a delivered turn's own transcript.
 */
export interface RoomKept {
  readonly file: RoutingFile;
  readonly readTurn: (turn: DeliveredTurn) => Promise<DeliveredTurnEnd | null>;
  /** Whether the resident process a claim names still runs; the system's word by default. */
  readonly alive?: (holder: string) => boolean;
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
  readonly router: RoomRouter;
  private readonly delivering = new Set<string>();
  /** Decoders whose session host reads a peer message's `origin` (ADR-0670). */
  private readonly peerOrigin = new Set<string>();
  private readonly sessions = new Map<string, string>();
  /** The starts a finished turn hands out, each once. */
  private readonly handOffs: PendingHandOffs;
  /** Work sent between conversations, when the resident keeps any. */
  private readonly sends: RoomSendLink | undefined;
  private readonly routing: RoomRoutingStore;
  private readonly recovery: RoomRecovery | undefined;
  /** Turns a recovered turn's end set off, waiting for a decoder's answer to carry them. */
  private readonly recovered: RoomDelivery[] = [];
  /** Settles once the routing state was read, and the turns left open were looked at. */
  readonly restored: Promise<void>;
  /** Checks again after a turn that ended unchecked (#819); absent, nothing does. */
  private readonly checks: TurnCheckRetries | undefined;

  constructor(
    private readonly load: ((sessionId: string) => Promise<RoomContext | null>) | undefined,
    private readonly track: (task: Promise<void>) => void,
    loadStarts?: (agentId: string) => Promise<readonly PendingStart[]>,
    private readonly claims: ClaimLines = new ClaimLines(),
    /** Keeps the room's records in its repository; absent, the room records nothing. */
    recordEvents?: (repositoryRoot: string, events: readonly RoomEvent[]) => Promise<unknown>,
    /** Writes an agent's note after a turn a mention delivered; absent, no note is written. */
    writeNote?: (note: ConversationNote) => Promise<unknown>,
    roomSends?: RoomSends,
    /** Absent, the room keeps nothing across a restart, as before. */
    kept?: RoomKept,
    checks?: Omit<TurnCheckRetryPorts, "deliver">,
    /** The `Stop` gate's lines for a finished turn (ADR-0696); absent, none are shown. */
    private readonly commitmentNotices?: TakeCommitmentNotices,
    /** Told each time a session's turn ends, as event resume is (ADR-0696 part 2). */
    private readonly turnEnded?: (sessionId: string) => void,
  ) {
    this.checks =
      checks === undefined
        ? undefined
        : new TurnCheckRetries({ ...checks, deliver: (id, text) => this.fromLervo(id, text) });
    // Records and notes go out off the decoder's path, and a failed one changes nothing here.
    const background = (work: Promise<unknown>) =>
      this.track(
        work.then(
          () => undefined,
          () => undefined,
        ),
      );
    this.handOffs = new PendingHandOffs(this.track, loadStarts);
    this.routing = new RoomRoutingStore(Date.now, kept?.file, this.track, kept?.alive);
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
    this.sends =
      roomSends === undefined
        ? undefined
        : new RoomSendLink(roomSends, this.router, this.track, (made) => this.keep(made));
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
    this.track(
      read.then(() => {
        // What a process before this one held for a busy session is gone with its memory.
        this.keep(this.router.lostHeld());
        this.sends?.due();
        return this.look(undefined, null);
      }),
    );
  }

  /** Looks at the delivered turns still open, off the decoder's path. */
  private look(sessionId: string | undefined, over: TurnOver | null): Promise<void> {
    return this.recovery?.look(sessionId, over) ?? Promise.resolve();
  }

  /** Lervo's own turn for a session, carried by the next answer as a recovered one is. */
  fromLervo(sessionId: string, message: string, deliveryId: string = crypto.randomUUID()): boolean {
    const workspaceId = this.router.conversationOf(sessionId);
    const agentId = this.router.agentOf(sessionId);
    if (workspaceId === null || agentId === null) return false;
    this.routing.made({ deliveryId, depth: 0, from: LERVO_SENDER });
    this.keep([lervoTurn({ deliveryId, workspaceId, agentId, sessionId, message })]);
    return true;
  }

  /** Keeps recovered deliveries until a decoder's answer carries them to the session host. */
  private keep(deliveries: readonly RoomDelivery[]): void {
    this.recovered.push(...deliveries);
    if (this.recovered.length > RECOVERED_KEPT)
      this.recovered.splice(0, this.recovered.length - RECOVERED_KEPT);
  }

  /**
   * A decoder the session host opened or named; it routes when the host performs deliveries.
   * Answers what the decoder's routing waits for: its conversation and the agent's pending starts
   * and sends, read off the path. It settles once they are read, or failed to load, and never
   * rejects; `null` when the decoder does not route, so nothing is read.
   */
  opened(
    decoderId: string,
    sessionId: string | undefined,
    deliveries: boolean,
    peerOrigin = false,
  ): Promise<void> | null {
    if (peerOrigin) this.peerOrigin.add(decoderId);
    else this.peerOrigin.delete(decoderId);
    if (sessionId === undefined || !deliveries) return null;
    this.delivering.add(decoderId);
    this.sessions.set(sessionId, decoderId);
    const known = this.refresh(sessionId);
    // A decoder that opens again, as after a restart, may find its delivered turn already over.
    this.track(this.look(sessionId, null));
    return known;
  }

  /**
   * A decoder closed. When it is the one that serves its session now, the turn the process
   * followed there can no longer end here, so a delivered turn of it is settled as one whose
   * process ended. A session's earlier decoder closing late leaves the session as it is.
   */
  closed(decoderId: string, sessionId: string | undefined): void {
    this.sends?.closed(decoderId);
    this.delivering.delete(decoderId);
    this.peerOrigin.delete(decoderId);
    if (sessionId === undefined || this.sessions.get(sessionId) !== decoderId) return;
    this.sessions.delete(sessionId);
    this.router.forget(sessionId);
    this.claims.forget(sessionId);
    this.track(this.look(sessionId, "exit"));
  }

  /** Of an agent's `sessions`, the one that works now or worked last, for a join's choice. */
  working(workspaceId: string, agentId: string, sessions: readonly string[]): string | null {
    return this.router.working(workspaceId, agentId, sessions);
  }

  /** A session's process ended: it no longer works, and a delivered turn of it is read back. */
  exited(sessionId: string): void {
    this.router.exited(sessionId);
    this.track(this.look(sessionId, "exit"));
  }

  /** The interface asked an agent to join with the owner's turn: the turn reaches that agent. */
  joining(arguments_: Record<string, unknown>): void {
    const { workspaceId, agentId, instruction } = arguments_;
    if (typeof workspaceId === "string" && typeof agentId === "string")
      if (typeof instruction === "string")
        this.router.ownerReached(workspaceId, instruction, agentId);
  }

  /** Reloads every routed session's conversation after an agent joined it. */
  joined(): void {
    for (const sessionId of this.sessions.keys()) void this.refresh(sessionId);
  }

  /** Rereads a routed session's conversation; settles once it is known, and never rejects. */
  private refresh(sessionId: string): Promise<void> {
    const load = this.load;
    if (load === undefined) return Promise.resolve();
    // A conversation that fails to load routes nothing; its sessions still answer.
    const known = load(sessionId).then(
      (context) => {
        if (context === null || !this.sessions.has(sessionId)) return;
        this.router.know(sessionId, context);
        // A turn that ended before its conversation loaded is routed now.
        this.track(
          Promise.resolve(this.router.routeLate(sessionId)).then(
            (late) => this.keep(late.deliveries),
            () => undefined,
          ),
        );
        return this.handOffs.refresh(context.agentId);
      },
      () => undefined,
    );
    this.track(known);
    return known;
  }

  sent(
    decoderId: string,
    sessionId: string | undefined,
    deliveryId: string | undefined,
    events: readonly HostedDecodedEvent[],
  ): readonly HostedDecodedEvent[] {
    if (deliveryId !== undefined) this.sends?.sent(decoderId, deliveryId, events);
    if (sessionId === undefined || !this.delivering.has(decoderId)) {
      // A session whose decoder does not route still received the owner's turn: the lead's
      // turn must not give it to that agent a second time.
      if (sessionId !== undefined && deliveryId === undefined)
        this.router.ownerWrote(sessionId, events);
      return events;
    }
    // Each turn rereads its conversation, so an agent paused or retired since, by the interface
    // or the terminal, is no longer mentioned when this turn ends.
    void this.refresh(sessionId);
    this.checks?.started(sessionId);
    const conversation = this.router.conversationOf(sessionId);
    if (deliveryId === undefined) this.sends?.ownerTurn(conversation, events);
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
        return this.look(sessionId, deliveryId === undefined ? null : "delivery");
      }),
    );
  }

  /** The turn's own deliveries, then the recovered ones that fit the answer's bound. */
  private withRecovered(deliveries: readonly RoomDelivery[]): RoomDelivery[] {
    const room = Math.max(0, ANSWER_DELIVERIES - deliveries.length);
    return [...deliveries, ...this.recovered.splice(0, room)];
  }

  /** The messages a decoder's provider repeated, which shows that it received them. */
  received(decoderId: string, texts: readonly string[]): void {
    this.sends?.received(decoderId, texts);
  }

  /** What a decoder's output sets off; `settled` when the answer has to wait for a claim. */
  output(
    decoderId: string,
    sessionId: string | undefined,
    events: readonly HostedDecodedEvent[],
  ): RoomOutput {
    // A busy session that wrote nothing for the hold limit gets what it held, as one turn that
    // rides the next decoder answer, as recovered deliveries do.
    this.track(this.router.releaseDue().then((released) => this.keep(released)));
    this.sends?.output(events);
    if (sessionId === undefined || !this.delivering.has(decoderId)) {
      // A decoder that names no session, or does not route, cannot say whose turn ended. That
      // turn may be a delivered one still open, so every open turn's transcript is asked.
      if (turnEnded(events)) this.track(this.look(undefined, null));
      return { events };
    }
    const { later, lines, ...routed } = this.routed(sessionId, events);
    const carried = (more: readonly RoomOutput[]): RoomOutput => ({
      events: [...routed.events, ...more.flatMap((item) => item.events)],
      deliveries: this.withRecovered([
        ...routed.deliveries,
        ...more.flatMap((item) => item.deliveries ?? []),
      ]),
    });
    if (later.length === 0 && lines === null) return carried([]);
    // A claim another process held stays open when that process ended: the turn is read back.
    const settled = Promise.all([...later, ...(lines === null ? [] : [lines])]).then((more) => {
      if (later.length > 0) this.track(this.look(sessionId, "finished"));
      return carried(more);
    });
    return { events: routed.events, settled };
  }

  private routed(
    sessionId: string,
    events: readonly HostedDecodedEvent[],
  ): {
    events: readonly HostedDecodedEvent[];
    deliveries: RoomDelivery[];
    later: Promise<RoomOutput>[];
    /** The `Stop` gate's lines a finished turn shows, read off the decoder's path. */
    lines: Promise<RoomOutput> | null;
  } {
    const observed = { ...this.router.observe(sessionId, events), lines: null };
    const agentId = this.router.agentOf(sessionId);
    // The lines of the claims Lervo stopped or deferred follow the calls they concern.
    const routed = {
      ...observed,
      events: this.claims.annotate(sessionId, agentId, observed.events, (id) =>
        this.router.nameOf(sessionId, id),
      ),
    };
    const ended = turnEnded(events);
    if (ended && this.checks !== undefined) this.track(this.checks.ended(sessionId));
    if (ended) this.turnEnded?.(sessionId);
    // A turn that ended before its conversation loaded waits for it, so the load is tried again.
    // A delivered turn that ended without a message this process followed is read back.
    if (ended && this.router.hasLate(sessionId)) void this.refresh(sessionId);
    else if (ended && this.router.open(sessionId).some((open) => !open.held))
      this.track(this.look(sessionId, "finished"));
    if (agentId === null) return routed;
    // A start is recorded by a command the agent runs, so its tool line is the cue to reread.
    if (events.some((event) => event.kind === "item" && event.content.kind === "tool_activity"))
      void this.handOffs.refresh(agentId);
    if (!ended) return routed;
    const started = this.router.starts(sessionId, this.handOffs.startsToOpen(agentId));
    const sent = this.sends?.turnEnded(sessionId, agentId);
    return {
      events: [...routed.events, ...started.events],
      deliveries: [...routed.deliveries, ...started.deliveries],
      later: sent === undefined ? routed.later : [...routed.later, sent],
      lines: this.gateLines(sessionId, agentId),
    };
  }

  /** The `Stop` gate's notices for the session's agent here, as room lines; never rejects. */
  private gateLines(sessionId: string, agentId: string): Promise<RoomOutput> | null {
    const take = this.commitmentNotices;
    if (take === undefined) return null;
    const agent = this.router.nameOf(sessionId, agentId) ?? agentId;
    return take(agentId, this.router.conversationOf(sessionId)).then(
      (notices) => ({
        events: commitmentLines(notices, agent, (code, parameters) =>
          this.router.notice(code, parameters),
        ),
      }),
      () => ({ events: [] }),
    );
  }
}

const turnEnded = (events: readonly HostedDecodedEvent[]): boolean =>
  events.some((event) => event.kind === "status" && event.event === "turn_finished");
