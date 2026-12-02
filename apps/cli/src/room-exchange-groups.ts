// Which agents of a streak talk to each other (Lervo ADE rooms, "Bounds"): a loop is judged over
// agents who can each reach the others through the streak's deliveries. Two pairs that never wrote
// to each other are two groups, and a message nobody answered belongs to none.

/** One delivery, as the groups read it. */
export interface GroupEdge {
  readonly from: string;
  readonly to: string;
}

/** The agents reachable from `start` along `next`, `start` itself included. */
function reachable(start: string, next: ReadonlyMap<string, readonly string[]>): Set<string> {
  const reached = new Set([start]);
  const open = [start];
  for (let agent = open.pop(); agent !== undefined; agent = open.pop())
    for (const other of next.get(agent) ?? [])
      if (!reached.has(other)) {
        reached.add(other);
        open.push(other);
      }
  return reached;
}

function adjacency(pairs: readonly (readonly [string, string])[]): Map<string, string[]> {
  const next = new Map<string, string[]>();
  for (const [from, to] of pairs) next.set(from, [...(next.get(from) ?? []), to]);
  return next;
}

/**
 * The agents that talk back and forth with `edge`'s two agents, themselves included, over `edges`
 * and `edge`; empty when no chain of deliveries leads from `edge.to` back to `edge.from`.
 */
export function exchangeGroup(edges: readonly GroupEdge[], edge: GroupEdge): ReadonlySet<string> {
  const all = [...edges, edge];
  const ahead = reachable(edge.to, adjacency(all.map(({ from, to }) => [from, to] as const)));
  if (!ahead.has(edge.from)) return new Set();
  const behind = reachable(edge.from, adjacency(all.map(({ from, to }) => [to, from] as const)));
  return new Set([...ahead].filter((agent) => behind.has(agent)));
}
