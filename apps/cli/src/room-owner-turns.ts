// Which agents the owner's turn reached (Lervo ADE rooms, "The owner's turn the interface could
// not check"). The interface gives the owner's turn to each agent it mentions, after asking the
// core who they are. When that check fails, the turn reaches the conversation's lead alone. The
// core sees every session the turn was written to and every join it prepared with the turn, so
// when the lead's turn ends it knows which mentioned agents the turn never reached.
import { createHash } from "node:crypto";

import type { RoomContext } from "./room-delivery.js";
import { mentionedAgents } from "./room-mentions.js";

/** How long the core remembers that a turn reached an agent. */
const REACHED_MS = 10 * 60_000;
/** Entries remembered at once; the oldest are dropped past it. */
const REACHED_KEPT = 512;

interface Reached {
  readonly key: string;
  readonly atMs: number;
}

/** The turn's text never leaves the process: only its digest is kept, and only in memory. */
const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");
const keyOf = (workspaceId: string, text: string, agentId: string): string =>
  `${workspaceId}\n${agentId}\n${digestOf(text)}`;
/** A session's ID holds no line break, so this key never reads as an agent's. */
const sessionKeyOf = (sessionId: string, text: string): string =>
  `session\n${sessionId}\n\n${digestOf(text)}`;

/** Every session the conversation's records name for an agent. */
const sessionsOf = (context: RoomContext, agentId: string): string[] => {
  const last = context.sessions.get(agentId);
  return [...(context.agentSessions?.get(agentId) ?? []), ...(last === undefined ? [] : [last])];
};

export class OwnerTurns {
  private reached: Reached[] = [];

  constructor(private readonly now: () => number) {}

  private keep(key: string): void {
    const now = this.now();
    this.reached = [
      ...this.reached.filter((reached) => now - reached.atMs < REACHED_MS),
      { key, atMs: now },
    ].slice(-REACHED_KEPT);
  }

  private kept(key: string): boolean {
    const now = this.now();
    return this.reached.some((reached) => reached.key === key && now - reached.atMs < REACHED_MS);
  }

  /** The owner's turn `text` was written to `agentId`'s session, or the agent joined with it. */
  reach(workspaceId: string, text: string, agentId: string): void {
    this.keep(keyOf(workspaceId, text, agentId));
  }

  /**
   * The owner's turn `text` was written to a session. The core may not know the session's agent
   * yet: a decoder that opens again receives its turn before its conversation is loaded, as
   * every session's does after the core restarts. So the session is kept, and whose it is is
   * asked when the lead's turn ends. A known agent is kept as well, for a session the lead's
   * conversation does not list by then.
   */
  wrote(sessionId: string, text: string, context?: RoomContext): void {
    this.keep(sessionKeyOf(sessionId, text));
    if (context !== undefined) this.reach(context.workspaceId, text, context.agentId);
  }

  /** Whether the turn reached the agent, or a session of it, within the last ten minutes. */
  reachedAgent(context: RoomContext, text: string, agentId: string): boolean {
    return (
      this.kept(keyOf(context.workspaceId, text, agentId)) ||
      sessionsOf(context, agentId).some((sessionId) => this.kept(sessionKeyOf(sessionId, text)))
    );
  }

  /**
   * The owner's turns the lead received whose mentions the interface did not route, as the
   * lead's turn ends with `said`: each mentioned agent a turn never reached, with that turn,
   * once. An agent the lead's own turn mentions hears of it from the lead, with the owner's turn
   * recalled. A session that is not the lead's is never checked.
   */
  unreached(
    context: RoomContext,
    owner: readonly string[],
    said: string | null,
  ): [agentId: string, text: string][] {
    if (context.leadAgentId !== context.agentId) return [];
    const { workspaceId, team } = context;
    const asked = said === null ? [] : mentionedAgents(said, team);
    const missed: [string, string][] = [];
    for (const text of owner)
      for (const agentId of mentionedAgents(text, team)) {
        if (agentId === context.agentId || asked.includes(agentId)) continue;
        if (this.reachedAgent(context, text, agentId)) continue;
        this.reach(workspaceId, text, agentId);
        missed.push([agentId, text]);
      }
    return missed;
  }
}
