import type { AgentSummary } from "@lervo/session-host-contract";

import { AgentMark } from "./AgentMark";
import styles from "./MarkStack.module.css";

/**
 * Agents' marks in one overlapping group, the first in front (Lervo ADE agents, "Participants and
 * sessions"). The start card's participants, a conversation's header, and a working row in the
 * sidebar all show a group of agents this way.
 */
export function MarkStack(props: {
  agents: readonly Pick<AgentSummary, "agentId" | "displayName" | "mark">[];
}) {
  return (
    <span className={styles.marks}>
      {props.agents.map((agent) => (
        <AgentMark key={agent.agentId} agent={agent} size="sm" />
      ))}
    </span>
  );
}
