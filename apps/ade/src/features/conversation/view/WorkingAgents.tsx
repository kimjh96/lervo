import { type MouseEvent, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { sizes } from "../../../design/generated/sizes";
import { ChevronDownIcon } from "../../../ui/icons";
import { Popover, usePopover } from "../../../ui/Popover";
import { Presence } from "../../../ui/Presence";
import { MarkStack, useAgentStore } from "../../agents";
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
  lineDot,
} from "../model/working-line";
import { AgentList } from "./AgentList";
import { BackgroundList } from "./BackgroundList";
import { BackgroundWork } from "./BackgroundWork";
import { LinePresence } from "./LinePresence";
import { Named } from "./NamedAgents";
import { useFittedStage } from "./fitted-stage";
import { chipName } from "./messages";
import styles from "./WorkingAgents.module.css";

/** The most marks the chip shows. */
const CHIP_MARKS = 3;

/** How the opened lists hang: above the line, `space.8` from it. */
const ABOVE = { side: "above", gap: sizes.space["8"] } as const;

/**
 * The working line's agents on one row at any count (Lervo ADE rooms, "The working line"). Every
 * stage is laid out once, out of sight, and the row shows the first that fits its width (Mira's
 * measured fold, Yuna, 2026-12-02). It measures with a `ResizeObserver` and fits again only when its
 * width or the words change, and it steps back to a fuller stage only with 24 px to spare, so it
 * never flips back and forth. The row never wraps and hides what overflows, so a measurement a
 * frame late never grows it. The chip that holds the agents the row does not name opens every
 * agent's state in a popover above the line, so the conversation never moves.
 */
export function WorkingAgents(props: {
  shape: LineShape;
  agents: readonly LineAgent[];
  background: BackgroundLine | null;
}) {
  // One list is open at a time: opening one closes the other.
  const [open, setOpen] = useState<"agents" | "background" | null>(null);
  // An opened list is at most as wide as the line.
  const [width, setWidth] = useState<number | undefined>(undefined);
  const place = useRef<HTMLDivElement>(null);
  const parts = useRef<HTMLSpanElement>(null);
  const agentList = usePopover(open === "agents", ABOVE);
  const backgroundList = usePopover(open === "background", ABOVE);
  const { stages } = props.shape;
  const key = stages.map(stageKey).join("|");
  const [row, measured, index, fresh, known] = useFittedStage(key, stages.length);
  const stage = stages[Math.min(index, stages.length - 1)];
  // The list closes with the chip that opened it, so a later fold never opens it unasked; words not
  // measured yet never close it.
  if (open === "agents" && listCloses(fresh, stage?.form.chip != null)) setOpen(null);
  const background = props.background;
  const dot = lineDot(props.agents, background !== null);
  if (open === "background" && background === null) setOpen(null);
  // A list hangs from the line, rising from the middle of the control that opened it.
  const toggle = (list: "agents" | "background", event: MouseEvent<HTMLElement>) => {
    const line = place.current;
    if (line !== null) {
      (list === "agents" ? agentList : backgroundList).hang(line, event.currentTarget);
      setWidth(line.offsetWidth);
    }
    setOpen((opened) => (opened === list ? null : list));
  };
  const close = () => setOpen(null);
  return (
    <div ref={place} className={styles.place}>
      {/* Read aloud only when who is on the line changes, never at each new activity. */}
      <span className={styles.announce} role="status">
        <Announcement agents={props.agents} />
      </span>
      <div ref={row} className={styles.row}>
        {/* The line's one dot comes and goes with its space, so the words beside it slide instead
            of jumping when someone starts or stops waiting on the person; between a turn and work
            left in the background it stays and only fades to its faintest. */}
        <Presence as="span" enterOnMount={false}>
          {dot === null ? null : <span className={styles.dot} data-dot={dot} aria-hidden="true" />}
        </Presence>
        {/* The line's own parts render once the stages are measured, in the same commit, before
            the first frame paints: their first paint is the stage that fits, so they never paint
            the widest stage and then change to it (ADE motion, rule 5; audit 6). */}
        {/* motion: Fixed parts */}
        {known ? (
          <span ref={parts} className={styles.own}>
            <Presence as="span" enterOnMount={false}>
              {stage === undefined ? null : (
                <Form
                  form={stage.form}
                  open={open === "agents"}
                  onToggle={(event) => toggle("agents", event)}
                />
              )}
            </Presence>
            <Presence as="span" enterOnMount={false}>
              {background === null || stage === undefined || stage.background === null ? null : (
                <BackgroundWork
                  line={background}
                  afterTurns={stage.form.named.length > 0 || stage.form.chip !== null}
                  form={stage.background}
                  open={open === "background"}
                  onToggle={(event) => toggle("background", event)}
                />
              )}
            </Presence>
          </span>
        ) : null}
        <span ref={measured} className={styles.measure} aria-hidden="true">
          {stages.map((candidate) => (
            <span key={stageKey(candidate)} className={styles.candidate}>
              {/* motion: Fixed parts */}
              {dot === null ? null : <span className={styles.dot} />}
              <Form
                form={candidate.form}
                open={false}
                onToggle={(event) => toggle("agents", event)}
                measuring
              />
              {/* motion: Fixed parts */}
              {background === null || candidate.background === null ? null : (
                <BackgroundWork
                  line={background}
                  afterTurns={candidate.form.named.length > 0 || candidate.form.chip !== null}
                  form={candidate.background}
                  open={false}
                  onToggle={(event) => toggle("background", event)}
                  measuring
                />
              )}
            </span>
          ))}
        </span>
      </div>
      {/* The lists float over the conversation as glass, rising from the control that opened
          them; the window's body draws them, so the line's fading layers never take their blur. */}
      <Popover popover={agentList} opener={parts} onDismiss={close} maxWidth={width}>
        <AgentList agents={props.agents} />
      </Popover>
      <Popover popover={backgroundList} opener={parts} onDismiss={close} maxWidth={width}>
        {/* motion: Overlays: command palette, menus, popovers */}
        {background === null ? null : <BackgroundList line={background} />}
      </Popover>
    </div>
  );
}

/** A stage's words, which change only when what it shows changes. */
const stageKey = (stage: LineStage): string =>
  [
    stage.form.named.map((agent) => `${agent.agentId}=${agent.activity}`).join(","),
    stage.form.chip?.agents.length ?? "",
    groupsKey(stage.form.groups, stage.form.other),
    stage.background ?? "",
  ].join(";");

/** What the counts after the chip say. */
const groupsKey = (groups: readonly LineGroup[], other: number): string =>
  `${groups.map((group) => `${group.group}${group.count}`).join(",")};${other}`;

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
  onToggle: (event: MouseEvent<HTMLElement>) => void;
  /** Laid out only to measure, never read or pressed. */
  measuring?: boolean;
}) {
  const { form } = props;
  const measuring = props.measuring === true;
  const lead = form.named[0];
  const alone = form.alone === true && lead !== undefined;
  // One agent alone reads as its activity; a second one turns the line into names, and the two
  // forms crossfade in place.
  return (
    <LinePresence measuring={measuring} contentKey={alone ? "alone" : "named"}>
      {alone ? (
        <LinePresence measuring={measuring} contentKey={`${lead.needsYou}${lead.activity}`}>
          <span className={lead.needsYou ? styles.waits : styles.works}>
            {/* motion: Fixed parts */}
            {lead.needsYou ? <span className={styles.attention} aria-hidden="true" /> : null}
            {lead.activity}
          </span>
        </LinePresence>
      ) : (
        <>
          <Named agents={form.named} measuring={measuring} />
          <LinePresence measuring={measuring}>
            {form.chip === null || form.named.length === 0 ? null : (
              <span className={styles.separator} aria-hidden="true">
                <FormattedMessage id="conversation.background.separator" />
              </span>
            )}
          </LinePresence>
          <LinePresence measuring={measuring}>
            {form.chip === null ? null : (
              <Chip
                chip={form.chip}
                more={form.groups.length === 0}
                open={props.open}
                onToggle={props.onToggle}
                measuring={measuring}
              />
            )}
          </LinePresence>
          <LinePresence measuring={measuring} contentKey={groupsKey(form.groups, form.other)}>
            {form.chip === null || form.groups.length === 0 ? null : (
              <Groups groups={form.groups} other={form.other} />
            )}
          </LinePresence>
        </>
      )}
    </LinePresence>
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
          {/* motion: Fixed parts */}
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

function Chip(props: {
  chip: LineChip;
  more: boolean;
  open: boolean;
  onToggle: (event: MouseEvent<HTMLElement>) => void;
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
      {/* The amber dot opens its place as someone starts waiting on the person, and the count
          crossfades in place, so the chip's width moves instead of jumping. */}
      <LinePresence measuring={props.measuring}>
        {props.chip.waiting ? <span className={styles.attention} aria-hidden="true" /> : null}
      </LinePresence>
      <MarkStack agents={marks} />
      <LinePresence measuring={props.measuring} contentKey={`${props.more}${count}`}>
        {props.more ? (
          <FormattedMessage id="conversation.working.chipMore" values={{ count }} />
        ) : (
          <FormattedMessage id="conversation.working.chipCount" values={{ count }} />
        )}
      </LinePresence>
      <span className={styles.caret} data-open={props.open ? "true" : undefined} aria-hidden="true">
        <ChevronDownIcon size="sm" />
      </span>
    </button>
  );
}
