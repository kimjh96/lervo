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

/** One way the line shows its agents: those it names, then the chip and the states it counts. */
export interface LineForm {
  readonly named: readonly LineAgent[];
  /** The chip of the agents not named; null when the line names everyone. */
  readonly chip: LineChip | null;
  /** States counted after the chip, largest first; none when the chip reads "N more". */
  readonly groups: readonly LineGroup[];
  readonly other: number;
}

/**
 * How the line shows its agents: a lead at work alone reads its state alone, and otherwise the
 * line has a wide, a middle, and a narrow form, of which a container query on the line's width
 * shows one (Mira's stages, Yuna, 2026-12-02).
 */
export type LineShape =
  | { readonly kind: "alone"; readonly agent: LineAgent }
  | {
      readonly kind: "forms";
      readonly wide: LineForm;
      readonly middle: LineForm;
      readonly narrow: LineForm;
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
function groupsOf(agents: readonly LineAgent[]): LineGroup[] {
  const counts = new Map<string, number>();
  for (const agent of agents)
    if (!agent.needsYou) counts.set(agent.group, (counts.get(agent.group) ?? 0) + 1);
  return [...counts]
    .map(([group, count]) => ({ group, count }))
    .sort((left, right) => right.count - left.count);
}

/** The most agents the line names, and the most states it counts. */
const NAMED = 3;
const GROUPS = 3;

/**
 * The states the chip counts: the largest first, at most three, folding the smallest into "other"
 * while the states shown still count at least as many agents as "other" does; a count that explains
 * less than half of the chip says nothing, so then the chip reads "N more" alone.
 */
function counted(rest: readonly LineAgent[]): { groups: LineGroup[]; other: number } {
  const groups = groupsOf(rest);
  const total = groups.reduce((sum, entry) => sum + entry.count, 0);
  for (let shown = Math.min(groups.length, GROUPS); shown >= 1; shown -= 1) {
    const kept = groups.slice(0, shown);
    const covered = kept.reduce((sum, entry) => sum + entry.count, 0);
    if (covered >= total - covered) return { groups: kept, other: total - covered };
  }
  return { groups: [], other: 0 };
}

/** A form naming `named` and folding every other agent of `rows` into the chip. */
function formOf(
  rows: readonly LineAgent[],
  named: readonly LineAgent[],
  counts: boolean,
): LineForm {
  const rest = rows.filter((agent) => !named.includes(agent));
  if (rest.length === 0) return { named, chip: null, groups: [], other: 0 };
  const chip = { agents: rest, waiting: rest.some((agent) => agent.needsYou) };
  return counts ? { named, chip, ...counted(rest) } : { named, chip, groups: [], other: 0 };
}

/**
 * How the line shows its agents (Mira's option B, owner, 2026-12-02; Yuna's container queries).
 * Every form follows counts alone, so the line never shifts as words change, and the line's width
 * picks the form by a container query, so it reads the same in WebKit and Chromium:
 *
 * - A lead at work alone reads its state alone, as before.
 * - Wide: three or fewer agents are all named; past three, the agents standing forward (the lead,
 *   then those waiting on the owner, then those retrying, at most three) are named, and the rest
 *   fold into a chip with their count and how many are in each state.
 * - Middle: the same names, and the chip reads "N more" without the states.
 * - Narrow: only the lead is named; everyone else folds into the chip. The lead never folds.
 *
 * A chip that holds an agent waiting on the owner shows the amber dot. An agent the shown team does
 * not name stays off the line; when none is named, the lead's state reads alone.
 */
export function lineShapeOf(agents: readonly LineAgent[]): LineShape | null {
  const rows = orderedAgents(agents);
  const lead = agents.find((agent) => agent.lead);
  if (rows.length === 0) return lead === undefined ? null : { kind: "alone", agent: lead };
  if (rows.length === 1 && rows[0]?.lead === true) return { kind: "alone", agent: rows[0] };
  const named = rows.length <= NAMED ? rows : rows.filter(pinned).slice(0, NAMED);
  const leads = rows.filter((agent) => agent.lead);
  return {
    kind: "forms",
    wide: formOf(rows, named, true),
    middle: formOf(rows, named, false),
    narrow: formOf(rows, leads, false),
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
