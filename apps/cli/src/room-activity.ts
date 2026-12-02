// Which of an agent's sessions in a conversation works now (Lervo ADE rooms, "Several sessions
// of one agent"), from what the resident process itself decoded: a session's turns and their
// ends. A launch record says only which session was prepared last, and that session may sit idle
// while an older one works.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

/** Sessions remembered at once; the one seen longest ago is dropped past it. */
const SESSIONS_KEPT = 512;

interface Seen {
  /** Whether a turn of the session runs, as far as its decoded output says. */
  running: boolean;
  /** When the session last began a turn or wrote output. */
  atMs: number;
}

export class SessionActivity {
  private readonly seen = new Map<string, Seen>();

  constructor(private readonly now: () => number) {}

  private mark(sessionId: string, running: boolean): void {
    // A re-inserted session moves to the end, so the first is the one seen longest ago.
    this.seen.delete(sessionId);
    this.seen.set(sessionId, { running, atMs: this.now() });
    if (this.seen.size > SESSIONS_KEPT) this.seen.delete(this.seen.keys().next().value as string);
  }

  /** A turn the session host wrote to the session: its turn runs from now. */
  began(sessionId: string): void {
    this.mark(sessionId, true);
  }

  /** The session's decoded output: any of it means a turn runs, until the turn's end. */
  decoded(sessionId: string, events: readonly HostedDecodedEvent[]): void {
    const last = events.at(-1);
    if (last === undefined) return;
    this.mark(sessionId, !turnEnd(last));
  }

  /** The session's decoder closed: nothing is known of it any more. */
  forget(sessionId: string): void {
    this.seen.delete(sessionId);
  }

  /**
   * The session's process ended. No turn of it runs, and it stays the session whose turn ended
   * when it last wrote, so the agent's next turn is still sent to the session that worked.
   */
  stopped(sessionId: string): void {
    const seen = this.seen.get(sessionId);
    if (seen !== undefined) seen.running = false;
  }

  /** Whether a turn of the session runs, as far as this process decoded it. */
  runs(sessionId: string): boolean {
    return this.seen.get(sessionId)?.running === true;
  }

  /** Whether a turn runs and wrote something within `limitMs`, so its end was not missed. */
  runsWithin(sessionId: string, limitMs: number): boolean {
    const silent = this.silentMs(sessionId);
    return this.runs(sessionId) && silent !== null && silent < limitMs;
  }

  /** How long the session has written nothing, or null when this process never saw it. */
  silentMs(sessionId: string): number | null {
    const seen = this.seen.get(sessionId);
    return seen === undefined ? null : this.now() - seen.atMs;
  }

  /** The session of `candidates` whose turn runs now, the one that wrote last among several. */
  running(candidates: readonly string[]): string | null {
    const working = this.working(candidates);
    return working !== null && this.seen.get(working)?.running === true ? working : null;
  }

  /**
   * The session of `candidates` that works now: one whose turn runs, the one that wrote last
   * among several; else the one whose turn ended last. Null when this process saw none of them,
   * as after it started, so the caller falls back to the launch records.
   */
  working(candidates: readonly string[]): string | null {
    let best: { sessionId: string; seen: Seen } | null = null;
    for (const sessionId of candidates) {
      const seen = this.seen.get(sessionId);
      if (seen === undefined) continue;
      if (
        best === null ||
        Number(seen.running) > Number(best.seen.running) ||
        (seen.running === best.seen.running && seen.atMs > best.seen.atMs)
      )
        best = { sessionId, seen };
    }
    return best?.sessionId ?? null;
  }
}

const turnEnd = (event: HostedDecodedEvent): boolean =>
  event.kind === "status" && event.event === "turn_finished";
