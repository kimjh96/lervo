import { useIntl } from "react-intl";
import { useShallow } from "zustand/react/shallow";

import { StatusRing } from "../../../ui/StatusRing";
import { useWorkspaceStore, type Workspace } from "../../workspaces";
import { workingAgents } from "../model/decisions";
import { useAgentStore } from "../model/store";
import { AgentMark } from "./AgentMark";
import styles from "./WorkingMarks.module.css";

/** The most marks a row shows; more working agents still show as the first three. */
const SHOWN = 3;

/**
 * The marks of the agents working in a conversation, each in the breathing working ring, at the
 * end of its row (ADE motion, "Working status"). The owner could not tell a working row by its
 * quieter, sweeping title alone (2026-11-29).
 */
export function WorkingMarks(props: { workspace: Workspace }) {
  const intl = useIntl();
  const working = useWorkspaceStore(
    useShallow((store) => workingAgents(props.workspace, store.statuses)),
  );
  const agents = useAgentStore((store) => store.agents);
  const shown = working
    .map((agentId) => agents.find((agent) => agent.agentId === agentId))
    .filter((agent) => agent !== undefined)
    .slice(0, SHOWN);
  if (shown.length === 0) return null;
  return (
    <span className={styles.marks}>
      {shown.map((agent) => (
        <StatusRing
          key={agent.agentId}
          tone="working"
          label={intl.formatMessage({ id: "agents.working" }, { name: agent.displayName })}
        >
          <AgentMark agent={agent} size="sm" />
        </StatusRing>
      ))}
    </span>
  );
}
