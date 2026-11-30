// Which agents the owner's turn reached (Lervo ADE rooms, "The owner's turn the interface could
// not check"). The interface gives the owner's turn to each agent it mentions, after asking the
// core who they are. When that check fails, the turn reaches the conversation's lead alone. The
// core sees every session the turn was written to and every join it prepared with the turn, so
// when the lead's turn ends it knows which mentioned agents the turn never reached.
import { createHash } from "node:crypto";

/** How long the core remembers that a turn reached an agent. */
const REACHED_MS = 10 * 60_000;
/** Entries remembered at once; the oldest are dropped past it. */
const REACHED_KEPT = 512;

interface Reached {
  readonly key: string;
  readonly atMs: number;
}

/** The turn's text never leaves the process: only its digest is kept, and only in memory. */
const keyOf = (workspaceId: string, text: string, agentId: string): string =>
  `${workspaceId}\n${agentId}\n${createHash("sha256").update(text).digest("hex")}`;

export class OwnerTurns {
  private reached: Reached[] = [];

  constructor(private readonly now: () => number) {}

  /** The owner's turn `text` was written to `agentId`'s session, or the agent joined with it. */
  reach(workspaceId: string, text: string, agentId: string): void {
    const now = this.now();
    this.reached = [
      ...this.reached.filter((reached) => now - reached.atMs < REACHED_MS),
      { key: keyOf(workspaceId, text, agentId), atMs: now },
    ].slice(-REACHED_KEPT);
  }

  /** Whether the turn reached the agent within the last ten minutes. */
  reachedAgent(workspaceId: string, text: string, agentId: string): boolean {
    const key = keyOf(workspaceId, text, agentId);
    const now = this.now();
    return this.reached.some((reached) => reached.key === key && now - reached.atMs < REACHED_MS);
  }
}
