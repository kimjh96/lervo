// The attaches that give the joined agents' lanes their live items (Lervo ADE rooms, "The ADE").
import type { SentAttach } from "./attach";

interface MemberAttach {
  readonly sent: SentAttach;
  /** Whether a page was read since, so the attach's refusal would have been heard. */
  readonly read: boolean;
}

/**
 * The attach of each followed session. A read that timed out says nothing about the attach before
 * it, so its refusal is listened for until a page is read or the attach is dropped.
 */
export class MemberAttaches {
  private readonly attaches = new Map<string, MemberAttach>();

  /** Whether the session has an attach that was not refused, as far as is known. */
  holds(sessionId: string): boolean {
    return this.attaches.has(sessionId) && !this.isRefused(sessionId);
  }

  isRefused(sessionId: string): boolean {
    return this.attaches.get(sessionId)?.sent.refused() === true;
  }

  /** Whether the session's attach is known to hold, since a page was read after it. */
  isRead(sessionId: string): boolean {
    return this.attaches.get(sessionId)?.read === true;
  }

  keep(sessionId: string, sent: SentAttach): void {
    this.drop(sessionId);
    this.attaches.set(sessionId, { sent, read: false });
  }

  /** Notes that a page of the running session was read after its attach. */
  read(sessionId: string): void {
    const attach = this.attaches.get(sessionId);
    if (attach === undefined || this.isRefused(sessionId)) return;
    attach.sent.letGo();
    this.attaches.set(sessionId, { ...attach, read: true });
  }

  drop(sessionId: string): void {
    this.attaches.get(sessionId)?.sent.letGo();
    this.attaches.delete(sessionId);
  }

  clear(): void {
    for (const sessionId of [...this.attaches.keys()]) this.drop(sessionId);
  }
}
