import type { AgentSummary } from "@lervo/session-host-contract";
import { type ReactNode, useState } from "react";

import { useDepartingInPlace } from "../../../ui/departing";
import { useItemSpace } from "../../../ui/space";
import { AgentMark } from "./AgentMark";
import styles from "./MarkStack.module.css";

type StackedAgent = Pick<AgentSummary, "agentId" | "displayName" | "mark">;

const agentKey = (agent: StackedAgent) => agent.agentId;

/**
 * Agents' marks in one overlapping group, the first in front (Lervo ADE agents, "Participants and
 * sessions"). The start card's participants, a conversation's header, and a working row in the
 * sidebar all show a group of agents this way. The marks the group shows first arrive with it; an
 * agent that joins later opens its own place and fades in, and one that leaves fades out and
 * closes its place, so the rest of the group slides instead of the whole group crossfading (owner,
 * 2026-11-29).
 */
export function MarkStack(props: { agents: readonly StackedAgent[] }) {
  const shown = useDepartingInPlace(props.agents, agentKey);
  const [initial] = useState(() => new Set(props.agents.map(agentKey)));
  return (
    <span className={styles.marks}>
      {shown.map(({ item: agent, leaving }) => (
        <StackedMark key={agent.agentId} arrived={!initial.has(agent.agentId)} leaving={leaving}>
          <AgentMark agent={agent} size="sm" />
        </StackedMark>
      ))}
    </span>
  );
}

/** One mark's place in the group, which opens as it arrives and closes as it leaves. */
function StackedMark(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  const space = useItemSpace<HTMLSpanElement>(props.arrived, props.leaving, "inline");
  return (
    <span
      ref={space}
      className={styles.mark}
      data-arrived={props.arrived ? "" : undefined}
      data-leaving={props.leaving ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
    >
      {props.children}
    </span>
  );
}
