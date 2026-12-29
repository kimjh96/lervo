import { FormattedMessage } from "react-intl";
import { Presence, StatusRing } from "@lervo/ui";

import { AgentMark, useAgentStore } from "../../../agents";
import { runningForOf } from "../../model/elapsed";
import type { LineAgent } from "../../model/working-line";
import styles from "../agent-list-row.module.css";

/** An agent's row in the opened list: its mark, its name, what it does, and how long its turn ran. */
export function AgentEntry(props: { agent: LineAgent; now: number }) {
  const { agent } = props;
  const summary = useAgentStore((store) =>
    store.agents.find((candidate) => candidate.agentId === agent.agentId),
  );
  const needsYou = agent.state === "needsYou";
  return (
    <p className={styles.item}>
      <StatusRing
        tone={needsYou ? "attention" : agent.state === "working" ? "working" : null}
        label={agent.activity}
      >
        {/* motion: Fixed parts */}
        {summary === undefined ? null : <AgentMark agent={summary} size="sm" />}
      </StatusRing>
      <span className={styles.name}>{agent.name}</span>
      <span className={needsYou ? styles.stateWaits : styles.state}>
        {/* A new state crossfades with the old one in place, as the working line's words do
            (ADE motion, "Changing in place"). */}
        <Presence as="span" fill contentKey={agent.activity}>
          <span className={styles.stateWords}>{agent.activity}</span>
        </Presence>
      </span>
      {/* The next report can confirm the work while the list shows. */}
      <Presence as="span">
        {agent.unconfirmed ? (
          <span className={styles.time}>
            <FormattedMessage id="conversation.background.unconfirmed" />
          </span>
        ) : null}
      </Presence>
      <span className={styles.time}>
        {/* motion: Fixed parts */}
        {agent.startedAtMs === null ? null : (
          <FormattedMessage
            id="conversation.working.elapsed"
            values={runningForOf(props.now - agent.startedAtMs)}
          />
        )}
      </span>
    </p>
  );
}
