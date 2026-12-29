// When the core offers a session's running turn a pause between two model calls (ADR-1076), and the
// turn that goes on after it. A session whose turns end by themselves needs none: its session host
// starts it again before the next one.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { lervoEnvelope } from "./room-envelope.js";
import type { TurnPauseOffers } from "./turn-pause-offers.js";

/** How often one opening of a session may pause its turns: a start that keeps failing ends there. */
const PAUSES_OF_ONE_OPENING = 3;
const PAUSE_ID_PREFIX = "pause_";

/** What the agent reads as its paused turn goes on. */
const GOES_ON = [
  "Lervo paused your turn between two steps so that this session takes its current settings.",
  "Nothing was cut: every tool call you made ran once, and its result is above.",
  "Go on with the same work from where you stopped, and do not run finished calls again.",
].join(" ");

/**
 * What the provider shows of the pause where the turn stopped, which the model reads too. A message of
 * the owner's may be the next thing it reads, so this says that nothing is refused or to be stopped.
 */
export const PAUSE_REASON = [
  "Lervo splits this turn here so that the session takes its current settings.",
  "Nobody asked you to stop, nothing went wrong, and no tool call is refused.",
  "Do what the next message asks right away, and then go on with the work of this turn.",
].join(" ");

/** Whether a turn's number is of one that goes on after a pause. */
export const goesOnAfterPause = (deliveryId: string): boolean =>
  deliveryId.startsWith(PAUSE_ID_PREFIX);

/** The turn that goes on with what the paused one was for. */
export const turnAfterPause = (
  id: string,
  sessionId: string,
  { workspaceId, agentId }: RoomContext,
): RoomDelivery => ({
  deliveryId: id,
  workspaceId,
  agentId,
  sessionId,
  text: lervoEnvelope("Lervo", GOES_ON),
});

/** What tells whether a session's turn may be paused now. */
interface Pausable {
  /** A turn runs that the owner did not stop. */
  readonly busy: boolean;
  /** The commands and subagents its provider reports as running in the background. */
  readonly tasks: number;
}

/** How a session stood as its decoder opened. */
export interface SessionOpening {
  /** Its provider runs on settings a launch writes otherwise now, and its session host knows. */
  readonly outdated: boolean;
  /** Its decoder moved from another core inside a turn. */
  readonly inTurn: boolean;
}

/** An output of a session's provider. */
interface Heard {
  readonly events: readonly HostedDecodedEvent[];
  readonly background: boolean;
}

interface Opened {
  readonly digest: string;
  outdated: boolean;
  offered: boolean;
  /**
   * A tool call ran since the opening, so the model's next call has read every message written before
   * it. This core does not know those, and one still unread as the turn pauses would wait.
   */
  stepped: boolean;
  /** A pause that led to no new start is tried again only once the provider told of its background. */
  waits: boolean;
  left: number;
}

export class TurnPauses {
  private readonly sessions = new Map<string, Opened>();

  constructor(
    private readonly offers: TurnPauseOffers,
    private readonly newId: () => string,
    private readonly failed: (error: unknown) => void,
  ) {}

  /** The session host opened the session's decoder, for a new provider process or a new core. */
  opened(sessionId: string, digest: string, { inTurn }: SessionOpening): void {
    const left = PAUSES_OF_ONE_OPENING;
    const opened: Opened = {
      digest,
      outdated: false,
      offered: false,
      stepped: false,
      waits: false,
      left,
    };
    this.sessions.set(sessionId, opened);
    // What a core before this one offered may be out of date. A pause taken in the turn that still
    // runs stays, for its end; one of a turn that is over says nothing any more.
    this.withdraw(opened);
    if (!inTurn) this.tried(() => this.offers.endedPaused(digest));
  }

  /** The session has an agent, and its provider runs on settings a launch writes otherwise now. */
  outdated(sessionId: string): void {
    const opened = this.sessions.get(sessionId);
    if (opened !== undefined) opened.outdated = true;
  }

  /** What the session's provider wrote; `background`: it said what runs in the background. */
  heard(sessionId: string, { events, background }: Heard): void {
    const opened = this.sessions.get(sessionId);
    if (opened === undefined) return;
    if (background) opened.waits = false;
    opened.stepped ||= events.some(
      (event) => event.kind === "item" && event.content.kind === "tool_activity",
    );
  }

  /** Offers or withdraws the pause, as the session stands now. */
  follow(sessionId: string, { busy, tasks }: Pausable): void {
    const opened = this.sessions.get(sessionId);
    if (opened?.outdated !== true) return;
    const may = busy && tasks === 0 && opened.stepped && !opened.waits && opened.left > 0;
    if (may === opened.offered) return;
    if (opened.offered) return this.withdraw(opened);
    this.tried(() => this.offers.offer(opened.digest));
    opened.offered = true;
  }

  /** A turn of the session ended. Answers the number of the turn that goes on, if Lervo paused it. */
  ended(sessionId: string): string | null {
    const opened = this.sessions.get(sessionId);
    if (opened === undefined) return null;
    const paused = this.tried(() => this.offers.endedPaused(opened.digest)) === true;
    this.withdraw(opened);
    if (!paused) return null;
    opened.stepped = false;
    opened.left -= 1;
    return `${PAUSE_ID_PREFIX}${this.newId()}`;
  }

  /** The turn after a pause is written while this opening stands: no new start came of the pause. */
  wentOn(sessionId: string): void {
    const opened = this.sessions.get(sessionId);
    if (opened !== undefined) opened.waits = true;
  }

  exited(sessionId: string): void {
    const opened = this.sessions.get(sessionId);
    if (opened !== undefined) this.withdraw(opened);
    this.sessions.delete(sessionId);
  }

  private withdraw(opened: Opened): void {
    opened.offered = false;
    this.tried(() => this.offers.withdraw(opened.digest));
  }

  /** A file that cannot be changed leaves the turn as it is, and the log says why. */
  private tried<T>(act: () => T): T | null {
    try {
      return act();
    } catch (error) {
      this.failed(error);
      return null;
    }
  }
}
