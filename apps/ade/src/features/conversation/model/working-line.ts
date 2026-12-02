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

/** How the background part reads: its kinds, its names alone, or a count. */
export type BackgroundForm = "full" | "names" | "count";

/**
 * The line's three forms, by its own width (Mira's `b2`, Yuna, final, 2026-12-02): `full` at 600 px
 * and wider, `mid` from 440 px, and `compact` below it.
 */
export type LineWidth = "full" | "mid" | "compact";

export const LINE_WIDTHS: readonly LineWidth[] = ["full", "mid", "compact"];

/** How the line shows its agents at each of its widths. */
export type LineShape = Readonly<Record<LineWidth, LineForm>>;

/** What each width allows: everyone named up to `everyone`, else `pinned` names and `groups` states. */
const WIDTHS: Readonly<
  Record<LineWidth, { readonly everyone: number; readonly pinned: number; readonly groups: number }>
> = {
  full: { everyone: 3, pinned: 3, groups: 3 },
  mid: { everyone: 3, pinned: 2, groups: 1 },
  compact: { everyone: 2, pinned: 1, groups: 0 },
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

/**
 * The states of `agents` that work, largest first; ties in the order each state first appears in
 * `rows`, the whole line.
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
 * The line's form at one width, by counts alone (Mira's option B, `b2`, owner and Yuna,
 * 2026-12-02):
 *
 * - `full`: everyone named while three or fewer work; past that, the agents standing forward named,
 *   at most three, and the rest in a chip followed by at most three states, largest first. With more
 *   states, the two largest show and "N other" counts the rest.
 * - `mid`: everyone named up to three; past that, two names, and the chip with its largest state
 *   and "N other".
 * - `compact`: everyone named up to two; past that, the lead alone, and the chip reading "N more".
 *
 * The lead never folds into the chip, and a chip holding an agent waiting on the owner keeps the
 * amber dot.
 */
export function lineFormAt(rows: readonly LineAgent[], width: LineWidth): LineForm {
  const allows = WIDTHS[width];
  if (rows.length <= allows.everyone) return form(rows, rows, [], 0);
  const named = rows.filter(pinned).slice(0, allows.pinned);
  const rest = rows.filter((agent) => !named.includes(agent));
  if (rest.length === 0 || allows.groups === 0) return form(rows, named, [], 0);
  const groups = groupsOf(rest, rows);
  // A chip of agents waiting on the owner alone has no state to count.
  if (groups.length === 0) return form(rows, named, [], 0);
  const shown =
    groups.length <= allows.groups ? groups : groups.slice(0, Math.max(allows.groups - 1, 1));
  const other = rest.length - shown.reduce((total, entry) => total + entry.count, 0);
  return form(rows, named, shown, other);
}

/**
 * How the line shows its agents at each width. An agent the shown team does not name stays off the
 * line; when none is named, the lead's state reads alone, as before, and nothing shows without a
 * lead unless work runs in the background.
 */
export function lineShapeOf(agents: readonly LineAgent[], background = false): LineShape | null {
  const rows = orderedAgents(agents);
  const lead = agents.find((agent) => agent.lead);
  const only =
    rows.length === 0 ? lead : rows.length === 1 && rows[0]?.lead === true ? rows[0] : undefined;
  const at = (width: LineWidth): LineForm =>
    only !== undefined
      ? { alone: true, named: [only], chip: null, groups: [], other: 0 }
      : rows.length > 0
        ? lineFormAt(rows, width)
        : { named: [], chip: null, groups: [], other: 0 };
  if (rows.length === 0 && only === undefined && !background) return null;
  return { full: at("full"), mid: at("mid"), compact: at("compact") };
}

/**
 * How the background part reads at a width: who and what kinds when the line is full, who alone
 * while two or fewer agents leave work in the middle form, and how many otherwise.
 */
export function backgroundFormAt(width: LineWidth, agents: number): BackgroundForm {
  if (width === "full") return "full";
  return width === "mid" && agents <= 2 ? "names" : "count";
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
