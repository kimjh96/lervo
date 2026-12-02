import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { useDismiss } from "../../../ui/dismiss";
import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { StatusRing } from "../../../ui/StatusRing";
import { AgentMark, useAgentStore } from "../../agents";
import { runningForOf } from "../model/elapsed";
import type { BackgroundLine } from "../model/background-line";
import {
  announcedAgents,
  type LineAgent,
  type LineChip,
  type LineForm,
  type LineGroup,
  type LineShape,
  type LineStage,
  orderedAgents,
  pinned,
} from "../model/working-line";
import { BackgroundWork } from "./BackgroundWork";
import styles from "./WorkingAgents.module.css";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;
/** The most marks the chip shows. */
const CHIP_MARKS = 3;

/** The room a fuller stage needs beyond its width before the line steps back to it. */
const STEP_BACK_PX = 24;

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
  const { stages } = props.shape;
  const [row, measured, index] = useFittedStage(stages.map(stageKey).join("|"));
  const stage = stages[Math.min(index, stages.length - 1)];
  // The list closes with the chip that opened it, so a later fold never opens it unasked.
  if (open && stage?.form.chip == null) setOpen(false);
  const toggle = () => setOpen((opened) => !opened);
  const background = props.background;
  return (
    <div className={styles.place}>
      {/* Read aloud only when who is on the line changes, never at each new activity. */}
      <span className={styles.announce} role="status">
        <Announcement agents={props.agents} />
      </span>
      <div ref={row} className={styles.row}>
        <span className={styles.dot} aria-hidden="true" />
        <span ref={own} className={styles.own}>
          {/* motion: Working status */}
          {stage === undefined ? null : <Form form={stage.form} open={open} onToggle={toggle} />}
        </span>
        {/* motion: Working status */}
        {background === null || stage === undefined || stage.background === null ? null : (
          <BackgroundWork
            line={background}
            afterTurns={stage.form.named.length > 0 || stage.form.chip !== null}
            form={stage.background}
          />
        )}
        <span ref={measured} className={styles.measure} aria-hidden="true">
          {stages.map((candidate) => (
            <span key={stageKey(candidate)} className={styles.candidate}>
              <span className={styles.dot} />
              <Form form={candidate.form} open={false} onToggle={toggle} measuring />
              {/* motion: Fixed parts */}
              {background === null || candidate.background === null ? null : (
                <BackgroundWork
                  line={background}
                  afterTurns={candidate.form.named.length > 0 || candidate.form.chip !== null}
                  form={candidate.background}
                  measuring
                />
              )}
            </span>
          ))}
        </span>
      </div>
      <div ref={list}>
        <Presence className={styles.above}>
          {open && stage !== undefined && stage.form.chip !== null ? (
            <AgentList agents={props.agents} />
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

/**
 * The index of the first stage that fits the row, fit again when the row's width or the stages'
 * words change. Stepping back to a fuller stage than the one shown takes 24 px beyond its width.
 */
function useFittedStage(key: string) {
  const row = useRef<HTMLDivElement>(null);
  const measured = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState({ key, index: 0 });
  // Observed before the frame paints, so new words never show the fullest stage for a frame.
  useLayoutEffect(() => {
    const line = row.current;
    const shapes = measured.current;
    if (line === null || shapes === null) return;
    // The observer answers once it starts and again with each change, before the frame paints.
    // The room is the whole row's: each laid-out stage holds the dot and the background part too,
    // so nothing is taken off its width. The row fills the line, so widening the window grows it.
    const observer = new ResizeObserver(() => {
      const room = line.clientWidth;
      const widths = [...shapes.children].map((each) => each.getBoundingClientRect().width);
      setFit((last) => ({
        key,
        index: fittedStage(widths, room, last.key === key ? last.index : null),
      }));
    });
    observer.observe(line);
    observer.observe(shapes);
    return () => observer.disconnect();
  }, [key]);
  return [row, measured, fit.key === key ? fit.index : 0] as const;
}

/**
 * The stage to show for stage `widths` in `room`: the first that fits, or the last when none does.
 * A stage fuller than the one `shown` takes 24 px beyond its width, so the line never flips.
 */
export function fittedStage(widths: readonly number[], room: number, shown: number | null): number {
  const fits = widths.findIndex((width) => width <= room + 0.5);
  const first = fits === -1 ? Math.max(0, widths.length - 1) : fits;
  if (shown === null || first >= shown) return first;
  const roomy = widths.findIndex((width) => width + STEP_BACK_PX <= room);
  return roomy === -1 || roomy > shown ? shown : roomy;
}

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
            measuring={props.measuring === true}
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

function Chip(props: {
  chip: LineChip;
  more: boolean;
  open: boolean;
  onToggle: () => void;
  measuring: boolean;
}) {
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
