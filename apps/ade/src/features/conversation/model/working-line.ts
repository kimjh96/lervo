// The working line above the reply card: who in the conversation needs the owner, works, or only
// waits, and what each does, on one line at any count (Lervo ADE rooms, "The working line").
import type { SessionWait } from "@lervo/session-host-contract";

import type { RunningTask, WorkState } from "../../workspaces/model";

/** One agent on the working line. */
export interface LineAgent {
  readonly agentId: string;
  /** Its name, when the shown team names it; an unnamed agent stays off the line. */
  readonly name: string | null;
  readonly lead: boolean;
  /** What it does, as the sidebar says too: needs the owner, works, or only waits. */
  readonly state: WorkState;
  readonly retrying: boolean;
  /** What it does, in the line's words, such as "Read is running" or "Needs you". */
  readonly activity: string;
  /** When its turn started, for the opened list; null outside a turn, or when nothing says. */
  readonly startedAtMs: number | null;
  /** What runs for it beside its turn, and whether output was lost since its provider said so. */
  readonly tasks: readonly RunningTask[];
  readonly unconfirmed: boolean;
  /** What it waits for that nothing runs for, the earliest first. */
  readonly waits: readonly SessionWait[];
}

/** The opened list's order: who needs the owner, then who works, then who only waits. */
const ORDER: readonly WorkState[] = ["needsYou", "working", "waiting"];

/** The agents the opened list shows, by state and then in the order given. */
export const orderedAgents = (agents: readonly LineAgent[]): LineAgent[] =>
  ORDER.flatMap((state) => agents.filter((agent) => agent.name !== null && agent.state === state));

/**
 * The agents to read aloud, in an order no activity changes, so a retry never reads the line again;
 * only an agent joining, leaving, or starting or ending its wait on the owner does. One that only
 * waits does nothing now, so it is not among them.
 */
export function announcedAgents(agents: readonly LineAgent[]): LineAgent[] {
  return agents
    .filter((agent) => agent.name !== null && agent.state !== "waiting")
    .sort((left, right) => (left.agentId < right.agentId ? -1 : 1));
}

/** When the turn at the end of `items` started: its latest message from the owner or an agent. */
export function turnStartedAt(
  items: readonly { readonly kind: string; readonly createdAtMs: number }[],
): number | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && (item.kind === "user_message" || item.kind === "peer_message"))
      return item.createdAtMs;
  }
  return null;
}
