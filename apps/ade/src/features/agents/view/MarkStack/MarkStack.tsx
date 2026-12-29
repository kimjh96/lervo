import { useArrivals, useDepartingInPlace } from "@lervo/ui";

import styles from "./MarkStack.module.css";
import { type StackedAgent, PlaceFace } from "../PlaceFace";
import { StackedMark } from "../StackedMark";

/**
 * An agent with the count its place shows over its mark, or 0, as the group last listed it: a place
 * that leaves keeps what it showed.
 */
type Placed = { readonly agent: StackedAgent; readonly count: number };

const placedKey = ({ agent }: Placed) => agent.agentId;

/**
 * Agents' marks in one overlapping group, the first in front (Lervo ADE agents, "Participants and
 * sessions"). The start card's participants, a conversation's header, and a working row in the
 * sidebar all show a group of agents this way. The marks the group shows first arrive with it; an
 * agent that joins later, or comes back after it left, opens its own place and fades in, and one
 * that leaves fades out and closes its place, so the rest of the group slides instead of the whole
 * group crossfading (owner, 2026-11-29). A mark is cut around the next one while any mark after it
 * stays. With `count`, the last place shows "+N" over its agent's mark, or "9+" past nine (mockup
 * ade-dot-and-overflow, option C): the mark and the count cross in that place, and a new number crosses the old one, so the
 * group keeps its width while agents past its places come and go.
 */
export function MarkStack(props: {
  agents: readonly StackedAgent[];
  /** How many agents the last place stands for, itself included; 0 or none shows its mark. */
  count?: number;
}) {
  const last = props.agents.length - 1;
  const placed = props.agents.map((agent, index) => ({
    agent,
    count: index === last ? (props.count ?? 0) : 0,
  }));
  const shown = useDepartingInPlace(placed, placedKey);
  const arrives = useArrivals(placed, placedKey);
  return (
    <span className={styles.marks}>
      {shown.map(({ item: { agent, count }, leaving }, index) => (
        <StackedMark
          key={agent.agentId}
          arrived={arrives(agent.agentId)}
          leaving={leaving}
          cut={shown.slice(index + 1).some((later) => !later.leaving)}
        >
          <PlaceFace agent={agent} count={count} />
        </StackedMark>
      ))}
    </span>
  );
}
