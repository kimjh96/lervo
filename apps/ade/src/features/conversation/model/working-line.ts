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
  /** "N" before the groups, or "N more" without them. */
  readonly label: "count" | "more";
  /** One of them waits on the owner, which the chip's amber dot keeps in sight. */
  readonly waiting: boolean;
}

/** One way to show the line; the view shows the first that fits its width. */
export type LineShape =
  | { readonly kind: "alone"; readonly agent: LineAgent }
  | { readonly kind: "named"; readonly agents: readonly LineAgent[] }
  | {
      readonly kind: "folded";
      readonly named: readonly LineAgent[];
      readonly chip: LineChip;
      readonly groups: readonly { readonly group: string; readonly count: number }[];
      readonly other: number;
    };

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
function groupsOf(agents: readonly LineAgent[]): { group: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const agent of agents)
    if (!agent.needsYou) counts.set(agent.group, (counts.get(agent.group) ?? 0) + 1);
  return [...counts]
    .map(([group, count]) => ({ group, count }))
    .sort((left, right) => right.count - left.count);
}

/**
 * Every way to show the line, most telling first (Mira's option B, owner, 2026-12-02). The line is
 * one row at any count, so the view shows the first shape that fits its width:
 *
 * - A lead at work alone reads its state alone, as before; three or fewer agents are all named.
 * - Otherwise the pinned agents are named and the rest fold into a chip with their count, followed
 *   by how many are in each state, largest first.
 * - Narrower, the smallest states fold into "N other" while the states shown still count at least
 *   as many agents as "other" does; then the states give way and the chip reads "N more"; and only
 *   then do pinned names fold into the chip, retries first, then those waiting on the owner. The
 *   lead never folds, and a chip that holds an agent waiting on the owner shows the amber dot.
 *
 * An agent the shown team does not name stays off the line; when none is named, the lead's state
 * reads alone, and nothing shows without a lead.
 */
export function lineShapes(agents: readonly LineAgent[]): LineShape[] {
  const rows = orderedAgents(agents);
  const lead = agents.find((agent) => agent.lead);
  if (rows.length === 0) return lead === undefined ? [] : [{ kind: "alone", agent: lead }];
  if (rows.length === 1 && rows[0]?.lead === true) return [{ kind: "alone", agent: rows[0] }];
  const shapes: LineShape[] = rows.length <= 3 ? [{ kind: "named", agents: rows }] : [];
  const forward = rows.filter(pinned);
  const least = forward[0]?.lead === true ? 1 : 0;
  for (let count = forward.length; count >= least; count -= 1) {
    const named = forward.slice(0, count);
    const rest = rows.filter((agent) => !named.includes(agent));
    if (rest.length === 0) continue;
    const chip = (label: LineChip["label"]): LineChip => ({
      agents: rest,
      label,
      waiting: rest.some((agent) => agent.needsYou),
    });
    const groups = groupsOf(rest);
    for (let shown = groups.length; shown >= 1; shown -= 1) {
      const kept = groups.slice(0, shown);
      const other = groups.slice(shown).reduce((total, entry) => total + entry.count, 0);
      if (kept.reduce((total, entry) => total + entry.count, 0) < other) break;
      shapes.push({ kind: "folded", named, chip: chip("count"), groups: kept, other });
    }
    shapes.push({ kind: "folded", named, chip: chip("more"), groups: [], other: 0 });
  }
  return shapes;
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
