import { useEffect, useId, useState } from "react";
import { FormattedMessage } from "react-intl";

import { Presence } from "../../../ui/Presence";
import { useScrollFocus } from "../../../ui/scroll-focus";
import { StatusRing } from "../../../ui/StatusRing";
import { AgentMark, useAgentStore } from "../../agents";
import { runningForOf } from "../model/elapsed";
import { type LineAgent, orderedAgents, pinned } from "../model/working-line";
import styles from "./WorkingAgents.module.css";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;

/** Every agent on the line, the pinned ones first: its mark, name, state, and how long it ran. */
export function AgentList(props: { agents: readonly LineAgent[] }) {
  const now = useNow();
  const known = useAgentStore((store) => store.agents);
  const heading = useId();
  const scrolls = useScrollFocus<HTMLDivElement>();
  const rows = orderedAgents(props.agents);
  const forward = rows.filter(pinned);
  const rest = rows.filter((agent) => !pinned(agent));
  const row = (agent: LineAgent) => {
    const summary = known.find((candidate) => candidate.agentId === agent.agentId);
    return (
      <p key={agent.agentId} className={styles.item}>
        <StatusRing tone={agent.needsYou ? "attention" : "working"} label={agent.activity}>
          {/* motion: Fixed parts */}
          {summary === undefined ? null : <AgentMark agent={summary} size="sm" />}
        </StatusRing>
        <span className={styles.name}>{agent.name}</span>
        <span className={agent.needsYou ? styles.stateWaits : styles.state}>
          {/* A new state crossfades with the old one in place, as the working line's words do
              (ADE motion, "Changing in place"). */}
          <Presence as="span" fill contentKey={agent.activity}>
            <span className={styles.stateWords}>{agent.activity}</span>
          </Presence>
        </span>
        <span className={styles.time}>
          {/* motion: Fixed parts */}
          {agent.startedAtMs === null ? null : (
            <FormattedMessage
              id="conversation.working.elapsed"
              values={runningForOf(now - agent.startedAtMs)}
            />
          )}
        </span>
      </p>
    );
  };
  return (
    <div ref={scrolls} className={styles.list} role="region" aria-labelledby={heading}>
      <p id={heading} className={styles.heading}>
        <FormattedMessage
          id="conversation.working.listHeading"
          values={{
            working: rows.filter((agent) => !agent.needsYou).length,
            needs: rows.filter((agent) => agent.needsYou).length,
          }}
        />
      </p>
      {forward.map(row)}
      {/* motion: Fixed parts */}
      {forward.length > 0 && rest.length > 0 ? <hr className={styles.divider} /> : null}
      {rest.map(row)}
    </div>
  );
}

/** The time now, moving on while the list shows, so each agent's time grows. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
