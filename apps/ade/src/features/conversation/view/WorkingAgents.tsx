import { type ReactNode, useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { StatusRing } from "../../../ui/StatusRing";
import { AgentMark, useAgentStore } from "../../agents";
import { elapsedOf } from "../model/elapsed";
import { type LineAgent, type LineShape, orderedAgents, pinned } from "../model/working-line";
import styles from "./WorkingAgents.module.css";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;
/** The most marks the chip shows. */
const CHIP_MARKS = 3;

/**
 * The working line's agents on one row at any count (Lervo ADE rooms, "The working line"). Every
 * shape is laid out once, hidden, and the row shows the first whose width fits the room beside the
 * trailing part; it measures again when the agents or the room change. The chip that holds the
 * agents the row does not name opens every agent's state, in place above the line, so the
 * conversation never moves.
 */
export function WorkingAgents(props: {
  shapes: readonly LineShape[];
  agents: readonly LineAgent[];
  trailing?: ReactNode;
}) {
  const room = useRef<HTMLSpanElement>(null);
  const measured = useRef<HTMLSpanElement>(null);
  const key = props.shapes.map(shapeKey).join("|");
  const [fit, setFit] = useState({ key, index: 0 });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const place = room.current;
    const shapes = measured.current;
    if (place === null || shapes === null) return;
    // The observer answers once it starts and again with each change, before the frame paints.
    const observer = new ResizeObserver(() => {
      const widths = [...shapes.children].map((shape) => shape.getBoundingClientRect().width);
      const first = widths.findIndex((width) => width <= place.clientWidth + 0.5);
      setFit({ key, index: first === -1 ? Math.max(0, widths.length - 1) : first });
    });
    observer.observe(place);
    observer.observe(shapes);
    return () => observer.disconnect();
  }, [key]);
  const shape = props.shapes[fit.key === key ? fit.index : 0];
  const toggle = () => setOpen((opened) => !opened);
  return (
    <div className={styles.place}>
      <div className={styles.row} role="status">
        <span className={styles.dot} aria-hidden="true" />
        <span ref={room} className={styles.room}>
          {/* motion: Working status */}
          {shape === undefined ? null : <Shape shape={shape} open={open} onToggle={toggle} />}
        </span>
        {props.trailing}
        <span ref={measured} className={styles.measure} aria-hidden="true">
          {props.shapes.map((candidate) => (
            <span key={shapeKey(candidate)} className={styles.candidate}>
              <Shape shape={candidate} open={false} onToggle={toggle} measuring />
            </span>
          ))}
        </span>
      </div>
      <Presence className={styles.above}>
        {open && shape?.kind === "folded" ? <AgentList agents={props.agents} /> : null}
      </Presence>
    </div>
  );
}

const shapeKey = (shape: LineShape): string =>
  shape.kind === "alone"
    ? `a:${shape.agent.activity}`
    : shape.kind === "named"
      ? `n:${shape.agents.map((agent) => `${agent.agentId}=${agent.activity}`).join(",")}`
      : `f:${shape.named.map((agent) => `${agent.agentId}=${agent.activity}`).join(",")};${shape.chip.label}${shape.chip.agents.length};${shape.groups.map((group) => `${group.group}${group.count}`).join(",")};${shape.other}`;

function Shape(props: {
  shape: LineShape;
  open: boolean;
  onToggle: () => void;
  /** Laid out only to measure, never read or pressed. */
  measuring?: boolean;
}) {
  const { shape } = props;
  if (shape.kind === "alone")
    return shape.agent.needsYou ? (
      <span className={styles.waits}>{shape.agent.activity}</span>
    ) : (
      <span className={styles.works}>{shape.agent.activity}</span>
    );
  if (shape.kind === "named") return <Named agents={shape.agents} />;
  return (
    <>
      {/* motion: Working status */}
      {shape.named.length === 0 ? null : (
        <>
          <Named agents={shape.named} />
          <span className={styles.separator} aria-hidden="true">
            <FormattedMessage id="conversation.background.separator" />
          </span>
        </>
      )}
      <Chip
        chip={shape.chip}
        open={props.open}
        onToggle={props.onToggle}
        measuring={props.measuring === true}
      />
      {/* motion: Working status */}
      {shape.groups.length === 0 ? null : (
        <span className={styles.groups}>
          {shape.groups.map((group, position) => (
            <span key={group.group}>
              {/* motion: Working status */}
              {position === 0 ? null : (
                <span className={styles.between}>
                  <FormattedMessage id="conversation.background.separator" />
                </span>
              )}
              <FormattedMessage
                id="conversation.working.group"
                values={{ count: <b>{group.count}</b>, state: group.group }}
              />
            </span>
          ))}
          {/* motion: Working status */}
          {shape.other === 0 ? null : (
            <span>
              <span className={styles.between}>
                <FormattedMessage id="conversation.background.separator" />
              </span>
              <FormattedMessage
                id="conversation.working.other"
                values={{ count: <b>{shape.other}</b> }}
              />
            </span>
          )}
        </span>
      )}
    </>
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

function Chip(props: {
  chip: Extract<LineShape, { kind: "folded" }>["chip"];
  open: boolean;
  onToggle: () => void;
  measuring: boolean;
}) {
  const intl = useIntl();
  const known = useAgentStore((store) => store.agents);
  const marks = props.chip.agents
    .slice(0, CHIP_MARKS)
    .flatMap((agent) => known.filter((candidate) => candidate.agentId === agent.agentId));
  const count = props.chip.agents.length;
  return (
    <button
      type="button"
      tabIndex={props.measuring ? -1 : undefined}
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
      <span>
        {/* motion: Working status */}
        {props.chip.label === "more" ? (
          <FormattedMessage id="conversation.working.chipMore" values={{ count }} />
        ) : (
          <FormattedMessage id="conversation.working.chipCount" values={{ count }} />
        )}
      </span>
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
              values={elapsedOf(now - agent.startedAtMs)}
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
