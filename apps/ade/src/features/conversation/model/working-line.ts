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
  /** Its state as the line groups it, such as "Read", "Writing", or "Thinking". */
  readonly group: string;
  /** When its turn started, for the opened list; null when the conversation does not say. */
  readonly startedAtMs: number | null;
}

/** The chip that holds the agents the line does not name. */
export interface LineChip {
  readonly agents: readonly LineAgent[];
  /** One of them waits on the owner, which the chip's amber dot keeps in sight. */
  readonly waiting: boolean;
}

/** How many of the chip's agents are in one state. */
export interface LineGroup {
  readonly group: string;
  readonly count: number;
}

/** How the line shows its agents. */
export type LineShape =
  | { readonly kind: "alone"; readonly agent: LineAgent }
  | { readonly kind: "named"; readonly agents: readonly LineAgent[] }
  | {
      readonly kind: "folded";
      readonly named: readonly LineAgent[];
      readonly chip: LineChip;
      /** Up to three states, largest first, and how many agents the rest hold. */
      readonly groups: readonly LineGroup[];
      readonly other: number;
      /** The narrow line's form: the largest state alone, and how many agents the rest hold. */
      readonly narrow: { readonly groups: readonly LineGroup[]; readonly other: number };
    };

/** The most agents the line names, and the most states it counts. */
const NAMED = 3;
const GROUPS = 3;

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

/** The states of `agents` that work, largest first, ties in the order they first appear. */
function groupsOf(agents: readonly LineAgent[]): LineGroup[] {
  const counts = new Map<string, number>();
  for (const agent of agents)
    if (!agent.needsYou) counts.set(agent.group, (counts.get(agent.group) ?? 0) + 1);
  return [...counts]
    .map(([group, count]) => ({ group, count }))
    .sort((left, right) => right.count - left.count);
}

/**
 * How the line shows its agents (Mira's option B, owner, 2026-12-02), by count alone, so it never
 * shifts as words change and reads the same in every engine:
 *
 * - A lead at work alone reads its state alone, as before; three or fewer agents are all named.
 * - Otherwise the agents standing forward are named, at most three: the lead, then those waiting
 *   on the owner, then those retrying. The rest fold into a chip with their count, followed by how
 *   many are in each state, at most three states, largest first, and "N other" for the rest. A
 *   chip that holds an agent waiting on the owner shows the amber dot.
 * - A narrow line shows only the largest state and "N other", by a container query on its width.
 *
 * An agent the shown team does not name stays off the line; when none is named, the lead's state
 * reads alone, and nothing shows without a lead.
 */
export function lineShapeOf(agents: readonly LineAgent[]): LineShape | null {
  const rows = orderedAgents(agents);
  const lead = agents.find((agent) => agent.lead);
  if (rows.length === 0) return lead === undefined ? null : { kind: "alone", agent: lead };
  if (rows.length === 1 && rows[0]?.lead === true) return { kind: "alone", agent: rows[0] };
  if (rows.length <= NAMED) return { kind: "named", agents: rows };
  const named = rows.filter(pinned).slice(0, NAMED);
  const rest = rows.filter((agent) => !named.includes(agent));
  const groups = groupsOf(rest);
  const counted = (shown: readonly LineGroup[]) =>
    groups.reduce((total, entry) => total + entry.count, 0) -
    shown.reduce((total, entry) => total + entry.count, 0);
  const wide = groups.slice(0, GROUPS);
  const narrow = groups.slice(0, 1);
  return {
    kind: "folded",
    named,
    chip: { agents: rest, waiting: rest.some((agent) => agent.needsYou) },
    groups: wide,
    other: counted(wide),
    narrow: { groups: narrow, other: counted(narrow) },
  };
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
