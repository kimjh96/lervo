// The conversations an agent started that have not opened, as the core link last read them (Lervo
// ADE rooms, "How an agent starts a conversation"). The file is read off the decoder's path, and
// each start is handed out once, when the agent's turn ends.
import type { PendingStart } from "./room-starts.js";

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

  constructor(
    private readonly track: (task: Promise<void>) => void,
    private readonly loadStarts?: (agentId: string) => Promise<readonly PendingStart[]>,
  ) {}

  /** Rereads an agent's pending starts; a failed read keeps the last one. It never rejects. */
  refresh(agentId: string): Promise<void> {
    if (this.loadStarts === undefined) return Promise.resolve();
    const read = this.loadStarts(agentId).then(
      (starts) => void this.starts.set(agentId, starts),
      () => undefined,
    );
    this.track(read);
    return read;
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
}
