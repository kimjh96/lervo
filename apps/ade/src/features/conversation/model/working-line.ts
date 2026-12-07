// The working line above the reply card: who in the conversation works or waits on the owner, and
// what each does, on one line at any count (Lervo ADE rooms, "The working line").

/** One agent on the working line. */
export interface LineAgent {
  readonly agentId: string;
  /** Its name, when the shown team names it; an unnamed agent stays off the line. */
  readonly name: string | null;
  readonly lead: boolean;
  /** It waits on the owner, as the sidebar's amber ring says. */
  readonly needsYou: boolean;
  readonly retrying: boolean;
  /** What it does, in the line's words, such as "Read is running" or "Needs you". */
  readonly activity: string;
  /** When its turn started, for the opened list; null when the conversation does not say. */
  readonly startedAtMs: number | null;
}

/** How far forward an agent stands: the lead, then those waiting on the owner, then retries. */
const rank = (agent: LineAgent): number =>
  agent.lead ? 0 : agent.needsYou ? 1 : agent.retrying ? 2 : 3;

/** The agents the line names, the pinned ones first, the rest in the order given. */
export function orderedAgents(agents: readonly LineAgent[]): LineAgent[] {
  return agents
    .filter((agent) => agent.name !== null)
    .map((agent, index) => ({ agent, index }))
    .sort((left, right) => rank(left.agent) - rank(right.agent) || left.index - right.index)
    .map(({ agent }) => agent);
}

/** The agents standing forward: the lead, those waiting on the owner, and those retrying. */
export const pinned = (agent: LineAgent): boolean => rank(agent) < 3;

/**
 * The agents to read aloud, in an order no activity changes, so a retry never reads the line again;
 * only an agent joining, leaving, or starting or ending its wait on the owner does.
 */
export function announcedAgents(agents: readonly LineAgent[]): LineAgent[] {
  return agents
    .filter((agent) => agent.name !== null)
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
