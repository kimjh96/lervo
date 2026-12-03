import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { useDepartingInPlace } from "../../../ui/departing";
import { useDismiss } from "../../../ui/dismiss";
import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { useItemSpace } from "../../../ui/space";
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
  lineWorks,
} from "../model/working-line";
import { AgentList } from "./AgentList";
import { BackgroundList } from "./BackgroundList";
import { BackgroundWork } from "./BackgroundWork";
import { useFittedStage } from "./fitted-stage";
import { chipName } from "./messages";
import styles from "./WorkingAgents.module.css";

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
  // Where the opened list rises from: the middle of the control that opened it, at the line.
  const [origin, setOrigin] = useState("bottom left");
  const place = useRef<HTMLDivElement>(null);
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
  const toggle = (list: "agents" | "background") => (event: MouseEvent<HTMLElement>) => {
    const line = place.current?.getBoundingClientRect();
    const control = event.currentTarget.getBoundingClientRect();
    if (line !== undefined) setOrigin(`${control.left + control.width / 2 - line.left}px bottom`);
    setOpen((opened) => (opened === list ? null : list));
  };
  return (
    <div ref={place} className={styles.place}>
      {/* Read aloud only when who is on the line changes, never at each new activity. */}
      <span className={styles.announce} role="status">
        <Announcement agents={props.agents} />
      </span>
      <div ref={row} className={styles.row}>
        {/* The dot comes and goes with its space, so the words beside it slide instead of
            jumping when someone starts or stops waiting on the person. */}
        <Presence as="span" enterOnMount={false}>
          {works ? <span className={styles.dot} aria-hidden="true" /> : null}
        </Presence>
        <span ref={parts} className={styles.own}>
          <Presence as="span" enterOnMount={false}>
            {stage === undefined ? null : (
              <Form form={stage.form} open={open === "agents"} onToggle={toggle("agents")} />
            )}
          </Presence>
          <Presence as="span" enterOnMount={false}>
            {background === null || stage === undefined || stage.background === null ? null : (
              <BackgroundWork
                line={background}
                afterTurns={stage.form.named.length > 0 || stage.form.chip !== null}
                form={stage.background}
                open={open === "background"}
                onToggle={toggle("background")}
              />
            )}
          </Presence>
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
      {/* The lists float over the conversation as overlays, rising from the control that opened
          them, so nothing clips them or their shadow (ADE motion, "Overlays"). */}
      <div ref={list} style={{ "--overlay-origin": origin } as CSSProperties}>
        <Presence className={styles.above} arrival="overlay">
          {open === "agents" ? <AgentList agents={props.agents} /> : null}
        </Presence>
        <Presence className={styles.above} arrival="overlay">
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
    groupsKey(stage.form.groups, stage.form.other),
    stage.background ?? "",
  ].join(";");

/** What the counts after the chip say. */
const groupsKey = (groups: readonly LineGroup[], other: number): string =>
  `${groups.map((group) => `${group.group}${group.count}`).join(",")};${other}`;

/**
 * A part of the line that comes, goes, or changes while the line stays (ADE motion, "Working
 * status"): it fades with its space, and new words named by `contentKey`, such as an agent's
 * activity, crossfade with the old in place, while the chip and the entries around them stay put.
 * The fading layers hold the highlighted words whole, since WebKit paints no text that an inner
 * fading layer holds under `background-clip: text`. A part laid out only to measure shows at once.
 */
function LinePresence(props: { measuring: boolean; contentKey?: string; children: ReactNode }) {
  if (props.measuring) return props.children;
  // What the line holds when its place mounts, as with a conversation opened while it works,
  // shows at once; what changes later fades (ADE motion, principle 8).
  return (
    <Presence
      as="span"
      {...(props.contentKey === undefined ? {} : { contentKey: props.contentKey })}
      enterOnMount={false}
    >
      {props.children}
    </Presence>
  );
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

/**
 * The agents named on the line. One that joins opens its place and fades in, and one that leaves
 * fades out and closes its place, so the others slide instead of the line jumping (ADE motion,
 * "Coming and going"); the comma before the last name goes with it.
 */
function Named(props: { agents: readonly LineAgent[]; measuring: boolean }) {
  const departing = useDepartingInPlace(props.agents, agentIdOf);
  // The entries the line first shows take their places at once; any that mounts later, including
  // an agent that left and starts again, is an arrival.
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  const shown = props.measuring
    ? props.agents.map((item) => ({ item, leaving: false }))
    : departing;
  const last = shown.filter((entry) => !entry.leaving).at(-1)?.item.agentId;
  return shown.map(({ item: agent, leaving }) => (
    <NamedEntry key={agent.agentId} arrived={settled && !props.measuring} leaving={leaving}>
      <LinePresence measuring={props.measuring} contentKey={`${agent.needsYou}${agent.activity}`}>
        <span className={agent.needsYou ? styles.waits : styles.works}>
          {/* motion: Fixed parts */}
          {agent.needsYou ? <span className={styles.attention} aria-hidden="true" /> : null}
          <FormattedMessage
            id="conversation.working.agent"
            values={{ name: agent.name ?? "", activity: agent.activity }}
          />
        </span>
      </LinePresence>
      <LinePresence measuring={props.measuring}>
        {leaving || agent.agentId === last ? null : (
          <span className={styles.comma}>
            <FormattedMessage id="conversation.working.comma" />
          </span>
        )}
      </LinePresence>
    </NamedEntry>
  ));
}

/**
 * One agent's place on the line, as a mark's place in a group: an arrival opens its width from
 * nothing as it fades in, and a leaving one fades out as its width closes, so the entries beside
 * it slide (ADE motion, "Coming and going" and "Space"; craft rules, 26).
 */
function NamedEntry(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  // Whether it arrived is read once, when it mounts: the entries already shown stay still.
  const [arrived] = useState(props.arrived);
  const space = useItemSpace<HTMLSpanElement>(arrived, props.leaving, "inline");
  return (
    <span
      ref={space}
      className={styles.entry}
      data-arrived={arrived ? "" : undefined}
      data-leaving={props.leaving ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
    >
      {props.children}
    </span>
  );
}

const agentIdOf = (agent: LineAgent): string => agent.agentId;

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
