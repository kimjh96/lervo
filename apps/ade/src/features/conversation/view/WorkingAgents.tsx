import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { useDismiss } from "../../../ui/dismiss";
import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { StatusRing } from "../../../ui/StatusRing";
import { AgentMark, useAgentStore } from "../../agents";
import { runningForOf } from "../model/elapsed";
import type { BackgroundLine } from "../model/background-line";
import {
  type LineAgent,
  type LineChip,
  type LineForm,
  type LineGroup,
  type LineShape,
  LINE_WIDTHS,
  orderedAgents,
  pinned,
} from "../model/working-line";
import { BackgroundWork } from "./BackgroundWork";
import styles from "./WorkingAgents.module.css";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;
/** The most marks the chip shows. */
const CHIP_MARKS = 3;

/**
 * The working line's agents on one row at any count (Lervo ADE rooms, "The working line"). The row
 * holds its three forms, and a container query on its own width shows one (spec-b "Forms", Yuna,
 * final, 2026-12-02), so it never measures text. The row never wraps, each label ends in an ellipsis
 * when a long tool name meets a narrow width, and the row hides what still overflows. The chip that
 * holds the agents the row does not name opens every agent's state, in place above the line, so the
 * conversation never moves.
 */
export function WorkingAgents(props: {
  shape: LineShape;
  agents: readonly LineAgent[];
  background: BackgroundLine | null;
}) {
  const [open, setOpen] = useState(false);
  // Pressing the background part opens its own list and closes this one: one list at a time.
  const own = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const places = useMemo(() => [own, list], []);
  useDismiss(
    places,
    open,
    useCallback(() => setOpen(false), []),
  );
  const { shape, background } = props;
  const toggle = () => setOpen((opened) => !opened);
  const turns = shape.full.named.length > 0 || shape.full.chip !== null;
  return (
    <div className={styles.place}>
      <div className={styles.row} role="status">
        <span className={styles.dot} aria-hidden="true" />
        <span ref={own} className={styles.own}>
          {LINE_WIDTHS.map((width) => (
            <span key={width} className={styles.form} data-width={width}>
              <Form form={shape[width]} open={open} onToggle={toggle} />
            </span>
          ))}
        </span>
        {/* motion: Working status */}
        {background === null ? null : <BackgroundWork line={background} afterTurns={turns} />}
      </div>
      <div ref={list}>
        <Presence className={styles.above}>
          {open && shape.full.chip !== null ? <AgentList agents={props.agents} /> : null}
        </Presence>
      </div>
    </div>
  );
}

/** One form of the line: its names, then the chip and the states it counts. */
function Form(props: { form: LineForm; open: boolean; onToggle: () => void }) {
  const { form } = props;
  const lead = form.named[0];
  if (form.alone === true && lead !== undefined)
    return <span className={lead.needsYou ? styles.waits : styles.works}>{lead.activity}</span>;
  return (
    <>
      <Named agents={form.named} />
      {/* motion: Working status */}
      {form.chip === null ? null : (
        <>
          {/* motion: Working status */}
          {form.named.length === 0 ? null : (
            <span className={styles.separator} aria-hidden="true">
              <FormattedMessage id="conversation.background.separator" />
            </span>
          )}
          <Chip
            chip={form.chip}
            more={form.groups.length === 0}
            open={props.open}
            onToggle={props.onToggle}
          />
          <Groups groups={form.groups} other={form.other} />
        </>
      )}
    </>
  );
}

/** How many of the chip's agents are in each state, in the wide or the narrow form. */
function Groups(props: { groups: readonly LineGroup[]; other: number }) {
  const parts = [
    ...props.groups.map((group) => (
      <FormattedMessage
        key={group.group}
        id="conversation.working.group"
        values={{ count: <b>{group.count}</b>, state: group.group }}
      />
    )),
    ...(props.other === 0
      ? []
      : [
          <FormattedMessage
            key="other"
            id="conversation.working.other"
            values={{ count: <b>{props.other}</b> }}
          />,
        ]),
  ];
  return (
    <span className={styles.groups}>
      {parts.map((part, position) => (
        <span key={position}>
          {/* motion: Working status */}
          {position === 0 ? null : (
            <span className={styles.between}>
              <FormattedMessage id="conversation.background.separator" />
            </span>
          )}
          {part}
        </span>
      ))}
    </span>
  );
}

function Named(props: { agents: readonly LineAgent[] }) {
  return props.agents.map((agent, position) => (
    <span key={agent.agentId} className={styles.entry}>
      <span className={agent.needsYou ? styles.waits : styles.works}>
        {/* motion: Working status */}
        {agent.needsYou ? <span className={styles.attention} aria-hidden="true" /> : null}
        <FormattedMessage
          id="conversation.working.agent"
          values={{ name: agent.name ?? "", activity: agent.activity }}
        />
      </span>
      {/* motion: Working status */}
      {position === props.agents.length - 1 ? null : (
        <span className={styles.comma}>
          <FormattedMessage id="conversation.working.comma" />
        </span>
      )}
    </span>
  ));
}

function Chip(props: { chip: LineChip; more: boolean; open: boolean; onToggle: () => void }) {
  const intl = useIntl();
  const known = useAgentStore((store) => store.agents);
  const marks = props.chip.agents
    .slice(0, CHIP_MARKS)
    .flatMap((agent) => known.filter((candidate) => candidate.agentId === agent.agentId));
  const count = props.chip.agents.length;
  return (
    <button
      type="button"
      className={styles.chip}
      aria-expanded={props.open}
      aria-label={intl.formatMessage({ id: "conversation.working.open" })}
      onClick={props.onToggle}
    >
      {/* motion: Working status */}
      {props.chip.waiting ? <span className={styles.attention} aria-hidden="true" /> : null}
      <span className={styles.marks}>
        {marks.map((agent) => (
          <AgentMark key={agent.agentId} agent={agent} size="sm" />
        ))}
      </span>
      {/* motion: Working status */}
      {props.more ? (
        <FormattedMessage id="conversation.working.chipMore" values={{ count }} />
      ) : (
        <FormattedMessage id="conversation.working.chipCount" values={{ count }} />
      )}
      <span className={styles.caret} data-open={props.open ? "true" : undefined} aria-hidden="true">
        <ChevronDownIcon size="sm" />
      </span>
    </button>
  );
}

/** Every agent on the line, the pinned ones first: its mark, name, state, and how long it ran. */
function AgentList(props: { agents: readonly LineAgent[] }) {
  const now = useNow();
  const known = useAgentStore((store) => store.agents);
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
        <span className={agent.needsYou ? styles.stateWaits : styles.state}>{agent.activity}</span>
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
    <div className={styles.list} role="region">
      <p className={styles.heading}>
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
