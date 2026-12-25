// The stream decoders a resident process holds for its session host (ADE core link,
// "Concurrency and bounds"). The session host opens one for each run of a session and, as of
// 2026-11-30, never closes any, so the table releases the ones no run can use any more itself:
// a session's earlier decoder when its next one opens, and, at the bound, the decoder of a
// session whose process ended. Without that a process refused `decoder.open` after its 256th
// session.
import {
  reportsActivity,
  reportsBackground,
  type HostedBackgroundTask,
  type HostedDecodedEvent,
  type HostedTurnActivity,
  type HostedStreamDecoder,
  type HostedTurnUsage,
} from "@lervo/adapter-contract";
import { ANSWER_HELD } from "@lervo/session-host-contract";

/** A decoded event as a session host applies it. */
type ReadableEvent = Exclude<HostedDecodedEvent, { kind: "answer_held" }>;

/** What a session host asked to read that not every one knows. */
export interface DecoderReads {
  /** Read beside a decoder's events. */
  readonly background: boolean;
  readonly activity: boolean;
  /** The `answer_held` notice among them (ADR-0981). */
  readonly heldAnswers: boolean;
}

/** What a `decoder.open` asks to read. */
export const decoderReads = (request: Readonly<Record<string, unknown>>): DecoderReads => ({
  background: request.background === true,
  activity: request.activity === true,
  heldAnswers: request.heldAnswers === true,
});

/** Sessions remembered as ended; the oldest are dropped past it. */
const EXITED_KEPT = 1024;

export class DecoderTable {
  private readonly decoders = new Map<string, HostedStreamDecoder>();
  /** The hosted session each decoder serves, when the session host named it. */
  private readonly sessions = new Map<string, string>();
  /** Sessions whose process the session host reported as ended, oldest first. */
  private readonly exited = new Set<string>();
  /**
   * What each decoder's session host asked to read, as it last opened it ({@link decoderReads}).
   */
  private readonly reads = new Map<string, DecoderReads>();
  /** Usage of decoders opened before their session was named, by decoder. */
  private readonly heldUsage = new Map<string, HostedTurnUsage[]>();

  get size(): number {
    return this.decoders.size;
  }

  /** The decoder, which this request now uses: it becomes the one used last. */
  use(decoderId: string): HostedStreamDecoder | undefined {
    const decoder = this.decoders.get(decoderId);
    if (decoder !== undefined) {
      this.decoders.delete(decoderId);
      this.decoders.set(decoderId, decoder);
    }
    return decoder;
  }

  get(decoderId: string): HostedStreamDecoder | undefined {
    return this.decoders.get(decoderId);
  }

  sessionOf(decoderId: string): string | undefined {
    return this.sessions.get(decoderId);
  }

  /** The decoders that serve the session. */
  ofSession(sessionId: string): HostedStreamDecoder[] {
    return [...this.decoders].flatMap(([decoderId, decoder]) =>
      this.sessions.get(decoderId) === sessionId ? [decoder] : [],
    );
  }

  /**
   * Holds `decoder` under `decoderId`, in place of one already there. A decoder that opens again
   * without naming its session keeps the one it served: a session host that lost its record of
   * this process's commands opens it so, and on 2026-11-30 a lead's mentions went unrouted for
   * 25 minutes that way.
   */
  open(decoderId: string, decoder: HostedStreamDecoder): void {
    this.decoders.delete(decoderId);
    this.decoders.set(decoderId, decoder);
    this.heldUsage.delete(decoderId);
  }

  /**
   * Holds the usage of a decoder whose session is not named yet, at most `limit` records, and
   * answers how many of the oldest were dropped to keep the bound.
   */
  holdUsage(decoderId: string, usage: readonly HostedTurnUsage[], limit: number): number {
    const held = [...(this.heldUsage.get(decoderId) ?? []), ...usage];
    const dropped = Math.max(0, held.length - limit);
    this.heldUsage.set(decoderId, held.slice(dropped));
    return dropped;
  }

  /** The usage held for the decoder, which it holds no more. */
  takeUsage(decoderId: string): HostedTurnUsage[] {
    const held = this.heldUsage.get(decoderId) ?? [];
    this.heldUsage.delete(decoderId);
    return held;
  }

  /**
   * Names the session a decoder serves, and answers the session's other decoders: a session
   * runs one process at a time, so a decoder of an earlier run can serve nothing more.
   */
  name(decoderId: string, sessionId: string): string[] {
    this.sessions.set(decoderId, sessionId);
    // A session that opens a decoder runs again.
    this.exited.delete(sessionId);
    return [...this.sessions]
      .filter(([other, session]) => session === sessionId && other !== decoderId)
      .map(([other]) => other);
  }

  /**
   * What the decoder's session host asked to read. Recorded only once its open
   * succeeded, so a refused open leaves no reads behind for that ID.
   */
  setReads(decoderId: string, reads: DecoderReads): void {
    this.reads.set(decoderId, reads);
  }

  /**
   * The events of the decoder's output as its session host reads them: a held answer's mark is the
   * `answer_held` notice, which one that did not ask for it would show as a warning.
   */
  readable(decoderId: string, events: readonly HostedDecodedEvent[]): ReadableEvent[] {
    const asked = this.reads.get(decoderId)?.heldAnswers === true;
    return events.flatMap((event): ReadableEvent[] => {
      if (event.kind !== "answer_held") return [event];
      if (!asked) return [];
      const content = { kind: "lervo_notice", code: ANSWER_HELD, parameters: {} } as const;
      return [{ kind: "item", content, createdAtMs: event.createdAtMs }];
    });
  }

  /**
   * The provider's background tasks, when the decoder's session host asked for them and its
   * output changed them; null otherwise. A decoder that cannot observe them reports nothing.
   */
  takeBackground(decoderId: string): readonly HostedBackgroundTask[] | null {
    const decoder = this.decoders.get(decoderId);
    if (this.reads.get(decoderId)?.background !== true || decoder === undefined) return null;
    return reportsBackground(decoder) ? decoder.takeBackground() : null;
  }

  /** What the turn does now, when the session host asked for it and output changed it. */
  takeActivity(decoderId: string): HostedTurnActivity | null {
    const decoder = this.decoders.get(decoderId);
    if (this.reads.get(decoderId)?.activity !== true || decoder === undefined) return null;
    return reportsActivity(decoder) ? decoder.takeActivity() : null;
  }

  /** Forgets the decoder, and answers the session it served. */
  close(decoderId: string): string | undefined {
    const sessionId = this.sessions.get(decoderId);
    this.reads.delete(decoderId);
    this.decoders.delete(decoderId);
    this.sessions.delete(decoderId);
    this.heldUsage.delete(decoderId);
    return sessionId;
  }

  /**
   * The session's process ended. A session host may name the run's decoder in the report, but
   * this table does not read it yet, and a session may have opened a new one for its next run
   * since, so no decoder is released here: releasing the newer one would cost a running session
   * its decoder, and keeping one costs a slot until {@link spare}.
   */
  sessionExited(sessionId: string): void {
    this.exited.delete(sessionId);
    this.exited.add(sessionId);
    if (this.exited.size > EXITED_KEPT) this.exited.delete(this.exited.keys().next().value!);
  }

  /** The decoder to release at the bound: of the ended sessions' decoders, the one used longest ago. */
  spare(): string | null {
    for (const decoderId of this.decoders.keys()) {
      const sessionId = this.sessions.get(decoderId);
      if (sessionId !== undefined && this.exited.has(sessionId)) return decoderId;
    }
    return null;
  }
}
