import type { ComponentProps } from "react";

import { useAgentStore, AgentMark } from "../../agents";
import { OriginMarker } from "./OriginMarker";
import styles from "./SpeakerLine.module.css";

/**
 * The line before an agent's turn when the speaking agent changes (Lervo ADE rooms, "The ADE"):
 * its mark, name, and role, and, for a message from elsewhere, its one origin marker at the
 * line's end (ADE design patterns, "Messages from elsewhere"). A conversation with one agent shows
 * it only once another agent speaks.
 */
export function SpeakerLine(props: {
  agentId: string;
  origin?: ComponentProps<typeof OriginMarker> | undefined;
}) {
  const agent = useAgentStore((store) =>
    store.agents.find((candidate) => candidate.agentId === props.agentId),
  );
  if (agent === undefined) return null;
  return (
    <p className={styles.speaker}>
      <AgentMark agent={agent} size="sm" />
      <span className={styles.name}>{agent.displayName}</span>
      <span className={styles.role}>{agent.roleName}</span>
      {/* motion: Fixed parts */}
      {props.origin === undefined ? null : <OriginMarker {...props.origin} />}
    </p>
  );
}
