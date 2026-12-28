import type { AgentSummary } from "@lervo/session-host-contract";
import type { ComponentProps } from "react";
import { Mark } from "@lervo/ui";
import { AgentMark } from "../../../agents";
import { OriginMarker } from "../OriginMarker/OriginMarker";
import styles from "./SpeakerLineView.module.css";

export type Origin = ComponentProps<typeof OriginMarker>;

/**
 * The line for an agent the list names. A message whose sender the core did not record, or whose
 * agent the list does not name, names the sender as its session reported it (`reportedName`): its
 * first letter and the name, with no role, since only a listed agent has one (pli_2d319229). With
 * neither, there is no line.
 */
export function SpeakerLineView(props: {
  agent: AgentSummary | undefined;
  reportedName?: string | undefined;
  origin?: Origin | undefined;
}) {
  const { agent, reportedName } = props;
  if (agent === undefined && reportedName === undefined) return null;
  return (
    <p className={styles.speaker}>
      {agent !== undefined ? (
        <>
          <AgentMark agent={agent} size="sm" />
          <span className={styles.name}>{agent.displayName}</span>
          <span className={styles.role}>{agent.roleName}</span>
        </>
      ) : reportedName !== undefined ? (
        <>
          <Mark id={reportedName} name={reportedName} src={null} size="sm" shape="round" />
          <span className={styles.name}>{reportedName}</span>
        </>
      ) : null}
      {/* motion: Fixed parts */}
      {props.origin === undefined ? null : <OriginMarker {...props.origin} />}
    </p>
  );
}
