// The groups of agents a conversation's counted turns make (Lervo ADE rooms, "Bounds"; ADR-0697,
// amendment of 2026-12-02): agents that write back and forth, each with more than one counted
// turn. Pure: it reads the turns it is given and keeps nothing.

/** One turn of the streak: who spoke, who it reached, and whether it did nothing at all new. */
export interface StreakTurn {
  /** Tells two turns of one agent apart. */
  readonly turn: number;
  readonly from: string;
  readonly to: readonly string[];
  /** When the turn began, and when it ended: what it did falls between the two. */
  readonly beganMs: number;
  readonly atMs: number;
  readonly anchors: readonly string[];
  /** The turn looked up nothing new either. */
  readonly idle: boolean;
  /** Its commands that could not be followed, and whether its provider hid what its calls did. */
  readonly unread?: number;
  readonly unseen?: true;
}

/** Counted turns an agent needs to be in a group: one question or one answer is none. */
const TURNS_IN_GROUP = 2;

/** The turns among `agents` alone: each keeps only the recipients in it. */
function among(turns: readonly StreakTurn[], agents: ReadonlySet<string>): StreakTurn[] {
  return turns.flatMap((turn) => {
    if (!agents.has(turn.from)) return [];
    const to = turn.to.filter((agent) => agent !== turn.from && agents.has(agent));
    return to.length === 0 ? [] : [{ ...turn, to }];
  });
}

/** Every agent the messages of `turns` lead to from `start`, or from which they lead to it. */
function reached(turns: readonly StreakTurn[], start: string, back: boolean): Set<string> {
  const found = new Set<string>();
  const open = [start];
  for (let agent = open.pop(); agent !== undefined; agent = open.pop())
    for (const turn of turns)
      for (const to of turn.to) {
        const [here, there] = back ? [to, turn.from] : [turn.from, to];
        if (here !== agent || found.has(there)) continue;
        found.add(there);
        open.push(there);
      }
  return found;
}

/**
 * The turns of the group `agent` is in, or none when it is in no group: agents with fewer than
 * two counted turns drop out until none does, and messages lead from each of the rest to the
 * others and back.
 */
export function groupTurns(turns: readonly StreakTurn[], agent: string): readonly StreakTurn[] {
  let left = new Set(turns.flatMap((turn) => [turn.from, ...turn.to]));
  let within = among(turns, left);
  for (;;) {
    const spoke = new Map<string, number>();
    for (const turn of within) spoke.set(turn.from, (spoke.get(turn.from) ?? 0) + 1);
    const kept = new Set([...left].filter((each) => (spoke.get(each) ?? 0) >= TURNS_IN_GROUP));
    if (kept.size === left.size) break;
    left = kept;
    within = among(turns, left);
  }
  const forth = reached(within, agent, false);
  const back = reached(within, agent, true);
  return among(within, new Set([...forth].filter((each) => back.has(each))));
}

/** The agents of `turns`. */
export const agentsOf = (turns: readonly StreakTurn[]): string[] => [
  ...new Set(turns.flatMap((turn) => [turn.from, ...turn.to])),
];
