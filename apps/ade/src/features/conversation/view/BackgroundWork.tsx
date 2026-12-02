import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { useDismiss } from "../../../ui/dismiss";
import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { AgentMark, useAgentStore } from "../../agents";
import { type BackgroundLine, groupedNames } from "../model/background-line";
import type { BackgroundForm } from "../model/working-line";
import { runningForOf } from "../model/elapsed";
import styles from "./BackgroundWork.module.css";
import { grouped } from "./messages";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;

/**
 * The working line's quiet part while work the agents left runs on after their turns (Lervo ADE
 * rooms, "The working line"): who, and how many tasks of each kind, such as "Haru In background:
 * 1 command, 1 subagent", after the turns on the line or alone. Pressing it opens the list in place
 * above the line: each agent, then each task's own description, its kind, and how long it has run.
 * The list offers no actions; stopping the work stays the agent's.
 */
export function BackgroundWork(props: {
  line: BackgroundLine;
  afterTurns: boolean;
  /** How much the part says, as the working line's width allows (Mira's stage 0). */
  form: BackgroundForm;
  /** Laid out only to measure, never read or pressed. */
  measuring?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const place = useRef<HTMLSpanElement>(null);
  const places = useMemo(() => [place], []);
  useDismiss(
    places,
    open,
    useCallback(() => setOpen(false), []),
  );
  const label = (
    <>
      <span className={styles.dot} aria-hidden="true" />
      <span className={styles.label}>
        <BackgroundLabel line={props.line} form={props.form} />
      </span>
      <span className={styles.caret} data-open={open ? "true" : undefined} aria-hidden="true">
        <ChevronDownIcon size="sm" />
      </span>
    </>
  );
  return (
    <span ref={place} className={styles.part}>
      {/* motion: Working status */}
      {props.afterTurns ? (
        <span className={styles.separator} aria-hidden="true">
          <FormattedMessage id="conversation.background.separator" />
        </span>
      ) : null}
      {/* motion: Fixed parts */}
      {props.measuring === true ? (
        <span className={styles.toggle}>{label}</span>
      ) : (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          onClick={() => setOpen((opened) => !opened)}
        >
          {label}
        </button>
      )}
      {/* motion: Fixed parts */}
      {props.measuring === true ? null : (
        <Presence className={styles.place}>
          {open ? <BackgroundList line={props.line} /> : null}
        </Presence>
      )}
    </span>
  );
}

/** The part's words: who and what kinds, who alone, or how many (Mira, spec-b, stage 0). */
function BackgroundLabel(props: { line: BackgroundLine; form: BackgroundForm }) {
  const intl = useIntl();
  const { shown, more } = groupedNames(props.line.agents.map((agent) => agent.name));
  const names = <span className={styles.names}>{grouped(intl, shown, more)}</span>;
  if (props.form === "count")
    return (
      <FormattedMessage
        id="conversation.background.count"
        values={{ count: props.line.agents.length }}
      />
    );
  if (props.form === "names")
    return <FormattedMessage id="conversation.background.lineShort" values={{ names }} />;
  const kinds = new Intl.ListFormat(intl.locale, { type: "unit", style: "short" }).format(
    props.line.counts.map(({ kind, count }) =>
      intl.formatMessage({ id: "conversation.background.kind" }, { kind, count }),
    ),
  );
  return <FormattedMessage id="conversation.background.line" values={{ names, kinds }} />;
}

function BackgroundList(props: { line: BackgroundLine }) {
  const now = useNow();
  const known = useAgentStore((store) => store.agents);
  const summaries = new Map(known.map((agent) => [agent.agentId, agent]));
  return (
    <div className={styles.list} role="region">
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
