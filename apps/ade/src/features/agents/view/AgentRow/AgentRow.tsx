import type { AgentSummary } from "@lervo/session-host-contract";
import { useIntl } from "react-intl";
import { ListRow, Presence, StatusRing, Text, useItemSpace } from "@lervo/ui";

import { AgentMark } from "../AgentMark";
import {
  statusMessages,
  useWaitClock,
  useWorkspaceStore,
  waitSentence,
  waitWords,
} from "../../../workspaces";
import { agentState, agentWait } from "../../model/decisions";
import { openProfile, useAgentStore } from "../../model/store";
import styles from "./AgentRow.module.css";

export function AgentRow(props: { agent: AgentSummary; arrived: boolean; leaving: boolean }) {
  const intl = useIntl();
  const { agent } = props;
  const state = useWorkspaceStore((store) => agentState(agent.agentId, store.workspaces, store));
  const ring = state === "waiting" ? null : state;
  // What the agent waits for stands in its role's place, only while nothing of its work runs.
  const first = useWorkspaceStore((store) => agentWait(agent.agentId, store.workspaces));
  const wait = state === "waiting" ? first : null;
  const now = useWaitClock(wait === null ? [] : [wait]);
  const beside = wait === null ? agent.roleName : waitWords.besideName(intl, wait, now);
  const whole =
    wait === null
      ? undefined
      : intl.formatMessage(
          { id: "agents.wait.label" },
          { name: agent.displayName, role: agent.roleName, wait: waitSentence(intl, wait, now) },
        );
  const open = useAgentStore((store) => store.profile === agent.agentId);
  // An agent hired while the person watches arrives with the space it takes, and one that leaves
  // the team fades out where it was and gives its space back (ADE motion, 11 and 12).
  const space = useItemSpace<HTMLDivElement>(props.arrived, props.leaving);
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
            tone={ring === "needsYou" ? "attention" : ring}
            label={ring === null ? null : intl.formatMessage(statusMessages[ring])}
          >
            <AgentMark agent={agent} size="sm" />
          </StatusRing>
        }
        accessibleName={whole}
        tooltip={whole}
        label={
          <span className={styles.label}>
            {/* A name changed since the last launch gives way to the new one in its place. */}
            <Presence as="span" enterOnMount={false} contentKey={agent.displayName}>
              {agent.displayName}
            </Presence>
            <span className={styles.beside}>
              {/* The role gives way to what the agent waits for, and returns, in one place. */}
              <Presence as="span" fill enterOnMount={false} contentKey={beside}>
                <Text tone="tertiary" className={styles.words}>
                  {intl.formatMessage({ id: "agents.role" }, { role: beside })}
                </Text>
              </Presence>
            </span>
          </span>
        }
      />
    </div>
  );
}
