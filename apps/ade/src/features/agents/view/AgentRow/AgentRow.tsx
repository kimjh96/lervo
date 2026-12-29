import type { AgentSummary } from "@lervo/session-host-contract";
import { useIntl } from "react-intl";
import { ListRow, StatusRing, Text, useItemSpace } from "@lervo/ui";

import { AgentMark } from "../AgentMark/AgentMark";
import { statusMessages, useWorkspaceStore } from "../../../workspaces";
import { agentActivity } from "../../model/decisions";
import { openProfile, useAgentStore } from "../../model/store";
import styles from "./AgentRow.module.css";

export function AgentRow(props: { agent: AgentSummary; leaving: boolean }) {
  const intl = useIntl();
  const { agent } = props;
  const activity = useWorkspaceStore((store) =>
    agentActivity(agent.agentId, store.workspaces, store.statuses, store.backgrounds),
  );
  const arrived = useAgentStore((store) => store.arrived.has(agent.agentId));
  const open = useAgentStore((store) => store.profile === agent.agentId);
  // An agent hired while the person watches arrives with the space it takes, and one that leaves
  // the team fades out where it was and gives its space back (ADE motion, 11 and 12).
  const space = useItemSpace<HTMLDivElement>(arrived, props.leaving);
  return (
    <div
      ref={space}
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
      className={styles.agent}
    >
      <ListRow
        current={open}
        quiet={agent.status === "suspended"}
        onClick={() => openProfile(agent.agentId)}
        leading={
          <StatusRing
            tone={activity === null ? null : activity === "needsYou" ? "attention" : activity}
            label={
              activity === null
                ? null
                : intl.formatMessage(
                    activity === "background"
                      ? { id: "agents.status.inBackground" }
                      : statusMessages[activity],
                  )
            }
          >
            <AgentMark agent={agent} size="sm" />
          </StatusRing>
        }
        label={
          <>
            {agent.displayName}
            <Text tone="tertiary">
              {intl.formatMessage({ id: "agents.role" }, { role: agent.roleName })}
            </Text>
          </>
        }
      />
    </div>
  );
}
