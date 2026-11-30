// The work a finished turn hands out, as the core link last read it (Lervo ADE rooms, "How an
// agent starts a conversation"; ADR-0657): the conversations an agent started that have not
// opened, and the work it sent to teammates' conversations. The files are read off the
// decoder's path, and each start and each send is handed out once.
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

/** Opened conversations remembered so a start opens once; far more than starts can wait. */
const OPENED_KEPT = 64;

/** Drops the oldest entries of `kept` past {@link OPENED_KEPT}. */
function bound(kept: Set<string>): void {
  for (const entry of [...kept].slice(0, Math.max(0, kept.size - OPENED_KEPT))) kept.delete(entry);
}

export class PendingHandOffs {
  /** Each agent's pending starts, as last read. */
  private readonly starts = new Map<string, readonly PendingStart[]>();
  /** Conversations whose opening delivery went out, so a start opens once. */
  private readonly startsOpened = new Set<string>();
  /** Each agent's pending sends, as last read, and those already delivered. */
  private readonly sends = new Map<string, readonly PendingSend[]>();
  private readonly sendsDelivered = new Set<string>();

  constructor(
    private readonly track: (task: Promise<void>) => void,
    private readonly loadStarts?: (agentId: string) => Promise<readonly PendingStart[]>,
    private readonly roomSends?: RoomSends,
  ) {}

  /**
   * Rereads an agent's pending starts and sends; a failed read keeps the last one. Settles once
   * both reads settled, and never rejects.
   */
  refresh(agentId: string): Promise<void> {
    const { loadStarts, roomSends } = this;
    const reads: Promise<void>[] = [];
    if (loadStarts !== undefined)
      reads.push(
        loadStarts(agentId).then(
          (starts) => void this.starts.set(agentId, starts),
          () => undefined,
        ),
      );
    if (roomSends !== undefined)
      reads.push(
        roomSends.load(agentId).then(
          (sends) => void this.sends.set(agentId, sends),
          () => undefined,
        ),
      );
    for (const read of reads) this.track(read);
    return Promise.all(reads).then(() => undefined);
  }

  /** The conversations `agentId` started that its finished turn opens, each once. */
  startsToOpen(agentId: string): PendingStart[] {
    const waiting = (this.starts.get(agentId) ?? []).filter(
      (start) => !this.startsOpened.has(start.workspaceId),
    );
    for (const start of waiting) this.startsOpened.add(start.workspaceId);
    bound(this.startsOpened);
    return waiting;
  }

  /** The sends of `agentId` its finished turn delivers, each once, settled off the path. */
  sendsToDeliver(agentId: string): PendingSend[] {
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
    bound(this.sendsDelivered);
    return waiting;
  }
}
