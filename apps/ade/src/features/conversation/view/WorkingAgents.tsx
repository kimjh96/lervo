import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { useDismiss } from "../../../ui/dismiss";
import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { StatusRing } from "../../../ui/StatusRing";
import { AgentMark, useAgentStore } from "../../agents";
import { runningForOf } from "../model/elapsed";
import type { BackgroundLine } from "../model/background-line";
import { listCloses } from "../model/line-fit";
import {
  announcedAgents,
  type LineAgent,
  type LineChip,
  type LineForm,
  type LineGroup,
  type LineShape,
  type LineStage,
  lineWorks,
  orderedAgents,
  pinned,
} from "../model/working-line";
import { BackgroundList } from "./BackgroundList";
import { BackgroundWork } from "./BackgroundWork";
import { useFittedStage } from "./fitted-stage";
import { chipName } from "./messages";
import styles from "./WorkingAgents.module.css";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;
/** The most marks the chip shows. */
const CHIP_MARKS = 3;

/**
 * The working line's agents on one row at any count (Lervo ADE rooms, "The working line"). Every
 * stage is laid out once, out of sight, and the row shows the first that fits its width (Mira's
 * measured fold, Yuna, 2026-12-02). It measures with a `ResizeObserver` and fits again only when its
 * width or the words change, and it steps back to a fuller stage only with 24 px to spare, so it
 * never flips back and forth. The row never wraps and hides what overflows, so a measurement a
 * frame late never grows it. The chip that holds the agents the row does not name opens every
 * agent's state, in place above the line, so the conversation never moves.
 */
export function WorkingAgents(props: {
  shape: LineShape;
  agents: readonly LineAgent[];
  background: BackgroundLine | null;
}) {
  // One list is open at a time: opening one closes the other.
  const [open, setOpen] = useState<"agents" | "background" | null>(null);
  const parts = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const places = useMemo(() => [parts, list], []);
  useDismiss(
    places,
    open !== null,
    useCallback(() => setOpen(null), []),
  );
  const { stages } = props.shape;
  const key = stages.map(stageKey).join("|");
  const [row, measured, index, fresh] = useFittedStage(key, stages.length);
  const stage = stages[Math.min(index, stages.length - 1)];
  // The list closes with the chip that opened it, so a later fold never opens it unasked; words not
  // measured yet never close it.
  if (open === "agents" && listCloses(fresh, stage?.form.chip != null)) setOpen(null);
  const works = lineWorks(props.agents);
  const background = props.background;
  if (open === "background" && background === null) setOpen(null);
  const toggle = (list: "agents" | "background") => () =>
    setOpen((opened) => (opened === list ? null : list));
  return (
    <div className={styles.place}>
      {/* Read aloud only when who is on the line changes, never at each new activity. */}
      <span className={styles.announce} role="status">
        <Announcement agents={props.agents} />
      </span>
      <div ref={row} className={styles.row}>
        {/* motion: Working status */}
        {works ? <span className={styles.dot} aria-hidden="true" /> : null}
        <span ref={parts} className={styles.own}>
          {/* motion: Working status */}
          {stage === undefined ? null : (
            <Form form={stage.form} open={open === "agents"} onToggle={toggle("agents")} />
          )}
          {/* motion: Working status */}
          {background === null || stage === undefined || stage.background === null ? null : (
            <BackgroundWork
              line={background}
              afterTurns={stage.form.named.length > 0 || stage.form.chip !== null}
              form={stage.background}
              open={open === "background"}
              onToggle={toggle("background")}
            />
          )}
        </span>
        <span ref={measured} className={styles.measure} aria-hidden="true">
          {stages.map((candidate) => (
            <span key={stageKey(candidate)} className={styles.candidate}>
              {/* motion: Fixed parts */}
              {works ? <span className={styles.dot} /> : null}
              <Form form={candidate.form} open={false} onToggle={toggle("agents")} measuring />
              {/* motion: Fixed parts */}
              {background === null || candidate.background === null ? null : (
                <BackgroundWork
                  line={background}
                  afterTurns={candidate.form.named.length > 0 || candidate.form.chip !== null}
                  form={candidate.background}
                  open={false}
                  onToggle={toggle("background")}
                  measuring
                />
              )}
            </span>
          ))}
        </span>
      </div>
      <div ref={list}>
        <Presence className={styles.above}>
          {open === "agents" ? <AgentList agents={props.agents} /> : null}
        </Presence>
        <Presence className={styles.above}>
          {open === "background" && background !== null ? (
            <BackgroundList line={background} />
          ) : null}
        </Presence>
      </div>
    </div>
  );
}

/** A stage's words, which change only when what it shows changes. */
const stageKey = (stage: LineStage): string =>
  [
    stage.form.named.map((agent) => `${agent.agentId}=${agent.activity}`).join(","),
    stage.form.chip?.agents.length ?? "",
    stage.form.groups.map((group) => `${group.group}${group.count}`).join(","),
    stage.form.other,
    stage.background ?? "",
  ].join(";");

/** Who is on the line, such as "Working: Juno, Orin · Needs you, Yuna"; nothing when no one is. */
function Announcement(props: { agents: readonly LineAgent[] }) {
  const intl = useIntl();
  const entries = announcedAgents(props.agents).map((agent) =>
    agent.needsYou
      ? intl.formatMessage(
          { id: "conversation.working.agent" },
          {
            name: agent.name ?? "",
            activity: intl.formatMessage({ id: "conversation.working.needsYou" }),
          },
        )
      : (agent.name ?? ""),
  );
  if (entries.length === 0) return null;
  const names = new Intl.ListFormat(intl.locale, { type: "unit", style: "short" }).format(entries);
  return <FormattedMessage id="conversation.working.announce" values={{ names }} />;
}

/** One form of the line: its names, then the chip and the states it counts. */
function Form(props: {
  form: LineForm;
  open: boolean;
  onToggle: () => void;
  /** Laid out only to measure, never read or pressed. */
  measuring?: boolean;
}) {
  const { form } = props;
  const lead = form.named[0];
  if (form.alone === true && lead !== undefined)
    return (
      <span className={lead.needsYou ? styles.waits : styles.works}>
        {/* motion: Working status */}
        {lead.needsYou ? <span className={styles.attention} aria-hidden="true" /> : null}
        {lead.activity}
      </span>
    );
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
            measuring={props.measuring === true}
          />
          {/* motion: Working status */}
          {form.groups.length === 0 ? null : <Groups groups={form.groups} other={form.other} />}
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

function Chip(props: {
  chip: LineChip;
  more: boolean;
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
      aria-label={chipName(intl, props.chip, props.more)}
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
