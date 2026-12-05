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
  /** The lead at work alone, which reads its state alone, as before. */
  readonly alone?: true;
  readonly named: readonly LineAgent[];
  /** The chip of the agents not named; null when the line names everyone. */
  readonly chip: LineChip | null;
  /** States counted after the chip, largest first; none when the chip reads "N more". */
  readonly groups: readonly LineGroup[];
  readonly other: number;
}

/** How the background part reads: kinds, names alone, or a count (Mira's stage 0). */
export type BackgroundForm = "full" | "names" | "count";

/** One stage of the line: its agents' form, and the background part's, when it has one. */
export interface LineStage {
  readonly form: LineForm;
  readonly background: BackgroundForm | null;
}

/** How the line shows its agents: stages, fullest first, of which it shows the first that fits. */
export interface LineShape {
  readonly stages: readonly LineStage[];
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
 * The states of `agents` that work, largest first; ties in the order of the first agent on the
 * whole line, `rows`, with that state (spec-b, "Line").
 */
function groupsOf(agents: readonly LineAgent[], rows: readonly LineAgent[]): LineGroup[] {
  const counts = new Map<string, number>();
  for (const agent of agents)
    if (!agent.needsYou) counts.set(agent.group, (counts.get(agent.group) ?? 0) + 1);
  const first = (group: string) => rows.findIndex((agent) => agent.group === group);
  return [...counts]
    .map(([group, count]) => ({ group, count }))
    .sort((left, right) => right.count - left.count || first(left.group) - first(right.group));
}

/** A form naming `named`, with the chip of every other agent and `groups` counted after it. */
function form(
  rows: readonly LineAgent[],
  named: readonly LineAgent[],
  groups: readonly LineGroup[],
  other: number,
): LineForm {
  const rest = rows.filter((agent) => !named.includes(agent));
  return {
    named,
    chip:
      rest.length === 0 ? null : { agents: rest, waiting: rest.some((agent) => agent.needsYou) },
    groups,
    other,
  };
}

/**
 * Every form of the line, fullest first (Mira's option B, owner, 2026-12-02):
 *
 * 1. Three or fewer agents, all named.
 * 2. The agents standing forward named, and the rest in a chip followed by how many are in each
 *    state, largest first; then the smallest states folded into "N other", while the states shown
 *    still count at least as many agents as "other" does, since a count that explains less than half
 *    of the chip says nothing.
 * 3. The chip reading "N more" without the states.
 * 4. Names folded into the chip one at a time, retries first, then those waiting on the owner, with
 *    steps 2 and 3 again after each. The lead never folds.
 */
export function lineForms(rows: readonly LineAgent[]): LineForm[] {
  const forms: LineForm[] = rows.length <= 3 ? [form(rows, rows, [], 0)] : [];
  const forward = rows.filter(pinned);
  // The order names fold in: the last retry first, then the last of those waiting on the owner.
  const folding = [
    ...forward.filter((agent) => agent.retrying && !agent.lead).reverse(),
    ...forward.filter((agent) => agent.needsYou && !agent.lead).reverse(),
  ];
  for (let folded = 0; folded <= folding.length; folded += 1) {
    const named = forward.filter((agent) => !folding.slice(0, folded).includes(agent));
    const rest = rows.filter((agent) => !named.includes(agent));
    if (rest.length === 0) continue;
    const groups = groupsOf(rest, rows);
    for (let shown = groups.length; shown >= 1; shown -= 1) {
      const kept = groups.slice(0, shown);
      const other = groups.slice(shown).reduce((total, entry) => total + entry.count, 0);
      if (kept.reduce((total, entry) => total + entry.count, 0) < other) break;
      forms.push(form(rows, named, kept, other));
    }
    forms.push(form(rows, named, [], 0));
  }
  return forms;
}

/**
 * How the line shows its agents and the background part. Its stages run fullest first: the
 * background part shrinks first, from its kinds to its names to a count, and never goes (Mira's
 * stage 0); then the agents' forms follow, with the background as a count. The view shows the
 * first stage that fits the line's width. An agent the shown team does not name stays off the
 * line; when none is named, the lead's state reads alone, and nothing shows without a lead. A
 * named lead at work alone reads its state alone too, unless work in the background shows beside
 * it: then several agents work, so the lead is named, as "Yuna · Thinking · Haru · In background"
 * (Yuna, 2026-12-03).
 */
export function lineShapeOf(agents: readonly LineAgent[], background = false): LineShape | null {
  const rows = orderedAgents(agents);
  const lead = agents.find((agent) => agent.lead);
  const alone = (agent: LineAgent): LineForm => ({
    alone: true,
    named: [agent],
    chip: null,
    groups: [],
    other: 0,
  });
  const forms =
    rows.length === 0
      ? lead === undefined
        ? []
        : [alone(lead)]
      : // Work in the background counts as other agents at work, so the lead is named beside it.
        rows.length === 1 && rows[0]?.lead === true && !background
        ? [alone(rows[0])]
        : lineForms(rows);
  // Work in the background shows alone too, while no agent is on the line.
  if (forms.length === 0 && background) forms.push({ named: [], chip: null, groups: [], other: 0 });
  const [first, ...rest] = forms;
  if (first === undefined) return null;
  const stages: LineStage[] = background
    ? [
        { form: first, background: "full" },
        { form: first, background: "names" },
        { form: first, background: "count" },
        ...rest.map((each) => ({ form: each, background: "count" as const })),
      ]
    : forms.map((each) => ({ form: each, background: null }));
  return { stages };
}

/** Whether an agent on the line works, which its blue dot says; waiting on the owner is no work. */
export function lineWorks(agents: readonly LineAgent[]): boolean {
  const rows = orderedAgents(agents);
  const shown = rows.length > 0 ? rows : agents.filter((agent) => agent.lead);
  return shown.some((agent) => !agent.needsYou);
}

/**
 * The line's one working dot, at its start (ADE design patterns, "The working line's dot"): the
 * working dot while an agent on the line runs a turn, the same dot still at the breath's faintest
 * while only work in the background runs, and none while neither does. Waiting on the owner is no
 * work; its amber dot keeps its own place.
 */
export type LineDot = "working" | "background";

export function lineDot(agents: readonly LineAgent[], background: boolean): LineDot | null {
  if (lineWorks(agents)) return "working";
  return background ? "background" : null;
}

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
