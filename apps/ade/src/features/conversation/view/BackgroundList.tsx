import { useEffect, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { Presence } from "../../../ui/Presence";
import { useScrollFocus } from "../../../ui/scroll-focus";
import { AgentMark, useAgentStore } from "../../agents";
import type { BackgroundLine } from "../model/background-line";
import { runningForOf } from "../model/elapsed";
import styles from "./BackgroundWork.module.css";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;

/** The work agents left running: each agent, then each task's own words, kind, and time. */
export function BackgroundList(props: { line: BackgroundLine }) {
  const now = useNow();
  const known = useAgentStore((store) => store.agents);
  const summaries = new Map(known.map((agent) => [agent.agentId, agent]));
  const intl = useIntl();
  const scrolls = useScrollFocus<HTMLDivElement>();
  return (
    <div
      ref={scrolls}
      className={styles.list}
      role="region"
      aria-label={intl.formatMessage({ id: "conversation.background.listLabel" })}
    >
      {props.line.agents.map((agent) => (
        <section key={agent.agentId} className={styles.group}>
          <p className={styles.who}>
            {/* motion: Fixed parts */}
            {summaries.get(agent.agentId) === undefined ? null : (
              <AgentMark agent={summaries.get(agent.agentId)!} size="sm" />
            )}
            {agent.name}
            {/* The next report can confirm the work while the list shows. */}
            <Presence as="span">
              {agent.unconfirmed ? (
                <span className={styles.unconfirmed}>
                  <FormattedMessage id="conversation.background.unconfirmed" />
                </span>
              ) : null}
            </Presence>
          </p>
          {agent.tasks.map((task) => (
            <p key={task.id} className={styles.item}>
              <span className={styles.text}>{task.description}</span>
              <span className={styles.kind}>
                <FormattedMessage
                  id="conversation.background.kindName"
                  values={{ kind: task.kind }}
                />
              </span>
              <span className={styles.time}>
                <FormattedMessage
                  id="conversation.background.elapsed"
                  values={runningForOf(now - task.startedAtMs)}
                />
              </span>
            </p>
          ))}
        </section>
      ))}
    </div>
  );
}

/** The time now, moving on while the list shows, so each task's time grows. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
