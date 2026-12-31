// The attaches that give the joined agents' lanes their live items (Lervo ADE rooms, "The ADE").
import type { SentAttach } from "./attach";

/** One attach of a session, from when it is asked for until it is dropped. */
interface MemberAttach {
  /** The attach as it left, or null while it is on its way. */
  readonly sent: SentAttach | null;
  /** Whether a page was read since, so the attach's refusal would have been heard. */
  readonly read: boolean;
}

/**
 * The attach of each followed session. A read that timed out says nothing about the attach before
 * it, so its refusal is listened for until a page is read or the attach is dropped.
 *
 * An attach is known from when it is asked for. A session that ended while it was on its way took it
 * along: held once it had left, it counted as one that stands, and the session that started again was
 * read and never attached (pli_334a290e).
 */
export class MemberAttaches {
  private readonly attaches = new Map<string, MemberAttach>();

  /** Whether the session has an attach that was not refused, as far as is known. */
  holds(sessionId: string): boolean {
    return this.attaches.get(sessionId)?.sent?.refused() === false;
  }

  isRefused(sessionId: string): boolean {
    return this.attaches.get(sessionId)?.sent?.refused() === true;
  }

  /** Whether the session's attach is known to hold, since a page was read after it. */
  isRead(sessionId: string): boolean {
    return this.attaches.get(sessionId)?.read === true;
  }

  /** Asks for the session's attach with `send`, and lets it go when it was dropped on its way. */
  async ask(sessionId: string, send: () => Promise<SentAttach>): Promise<void> {
    this.drop(sessionId);
    const asked: MemberAttach = { sent: null, read: false };
    this.attaches.set(sessionId, asked);
    const sent = await send();
    if (this.attaches.get(sessionId) === asked) this.attaches.set(sessionId, { sent, read: false });
    else sent.letGo();
  }

  /** Whether the session has an attach that nothing dropped, on its way or refused as it may be. */
  has(sessionId: string): boolean {
    return this.attaches.has(sessionId);
  }

  /** Notes that a page of the running session was read after its attach. */
  read(sessionId: string): void {
    const attach = this.attaches.get(sessionId);
    if (attach === undefined || !this.holds(sessionId)) return;
    attach.sent?.letGo();
    this.attaches.set(sessionId, { ...attach, read: true });
  }

  drop(sessionId: string): void {
    this.attaches.get(sessionId)?.sent?.letGo();
    this.attaches.delete(sessionId);
  }

  clear(): void {
    for (const sessionId of [...this.attaches.keys()]) this.drop(sessionId);
  }
}
