import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { motion } from "../../../design/generated/motion";
import { sizes } from "../../../design/generated/sizes";
import { Popover, usePopover } from "../../../ui/Popover";
import { Presence } from "../../../ui/Presence";
import { useScrollFocus } from "../../../ui/scroll-focus";
import { StatusRing } from "../../../ui/StatusRing";
import { MarkStack, useAgentStore } from "../../agents";
import type { BackgroundLine } from "../model/background-line";
import {
  contentKey,
  formKey,
  type LineContent,
  lineContentOf,
  type LinePause,
  type SentencePart,
} from "../model/line-content";
import { announcedAgents, type LineAgent } from "../model/working-line";
import { AgentList } from "./AgentList";
import { BackgroundList } from "./BackgroundList";
import { ClauseWords, Clauses } from "./Clauses";
import { useFittedStage } from "./fitted-stage";
import { lineWords } from "./messages";
import styles from "./StatusLine.module.css";

/**
 * The status line above the reply card (Lervo ADE rooms, "The working line"; owner, 2026-12-06):
 * the marks of who is on it, then one sentence of clauses that change on one clock. It has three
 * moving parts and no more: the whole line comes and goes, the sentence's clauses change, and a
 * mark joins or leaves the group as it does in the sidebar. Where two agents or more, or work left
 * in the background, are on it, pressing it opens one list of everyone above it.
 */
export function StatusLine(props: {
  agents: readonly LineAgent[];
  background: BackgroundLine | null;
  /** The loop the agents stand stopped in, shown while nothing else is on the line. */
  pause: LinePause | null;
}) {
  const intl = useIntl();
  const words = useMemo(() => lineWords(intl), [intl]);
  const content = useHeld(lineContentOf(props.agents, props.background, props.pause, words));
  return (
    <div className={styles.place}>
      <span className={styles.announce} role="status">
        <Announcement
          agents={props.agents}
          pause={content?.marks.length === 0 ? props.pause : null}
        />
      </span>
      <Presence>
        {content === null ? null : (
          <Line content={content} agents={props.agents} background={props.background} />
        )}
      </Presence>
    </div>
  );
}

/** The list hangs above the line, within its edges, so it never runs past the line. */
const ABOVE = { side: "above", gap: sizes.space["8"], withinOpener: true } as const;

/**
 * The line holds what it last said until it has had nothing to say for `motion.duration.wait`:
 * between two agents' turns the records pass through nothing for a moment, and that moment is not
 * a state of the line (ADE motion, "Waiting").
 */
function useHeld(content: LineContent | null): LineContent | null {
  const key = content === null ? null : contentKey(content);
  const [held, setHeld] = useState({ key, content });
  const [expired, setExpired] = useState(content === null);
  if (key !== null && key !== held.key) setHeld({ key, content });
  if (key !== null && expired) setExpired(false);
  useEffect(() => {
    if (key !== null) return;
    const timer = setTimeout(() => setExpired(true), motion.waitMs);
    return () => clearTimeout(timer);
  }, [key]);
  if (content !== null) return content;
  return expired ? null : held.content;
}

function Line(props: {
  content: LineContent;
  agents: readonly LineAgent[];
  background: BackgroundLine | null;
}) {
  const { content, background } = props;
  const intl = useIntl();
  const known = useAgentStore((store) => store.agents);
  const marks = content.marks.flatMap((id) => known.filter((agent) => agent.agentId === id));
  const [room, measured, index, , ready] = useFittedStage(
    content.forms.map(formKey).join("||"),
    content.forms.length,
  );
  const form = content.forms[Math.min(index, content.forms.length - 1)] ?? [];
  const who = content.dot ? "dot" : marks.length > 0 ? "marks" : null;
  const [open, setOpen] = useState(false);
  const listId = useId();
  const line = useRef<HTMLDivElement>(null);
  const press = useRef<HTMLButtonElement>(null);
  const list = usePopover(open, ABOVE);
  // The list closes once the line says no more than it shows, so it never opens again unasked.
  if (open && !content.opens) setOpen(false);
  const named = props.agents.filter((agent) => agent.name !== null);
  // A long list joins the focus order, so the keys scroll it.
  const scrolls = useScrollFocus<HTMLDivElement>();
  useEffect(() => {
    scrolls(open ? list.surface.current : null);
  }, [open, list.surface, scrolls]);
  // The list hangs from the whole line and rises from it.
  const toggle = () => {
    if (line.current !== null) list.hang(line.current, line.current);
    setOpen((was) => !was);
  };
  return (
    <div ref={line} className={styles.line}>
      {/* motion: Coming and going */}
      <Presence as="span" contentKey={who ?? "none"} enterOnMount={false}>
        {who === "dot" ? (
          <span className={styles.who}>
            <span className={styles.dot} aria-hidden="true" />
          </span>
        ) : who === "marks" ? (
          <span className={styles.who}>
            <StatusRing
              tone={content.tone}
              label={marks.map((mark) => mark.displayName).join(", ")}
            >
              <MarkStack agents={marks} />
            </StatusRing>
          </span>
        ) : null}
      </Presence>
      <div ref={room} className={styles.room}>
        {/* The sentence renders once its forms are measured, in the same commit, before the first
            frame paints, so its first paint is the form that fits (ADE motion, rule 5). */}
        {/* motion: Fixed parts */}
        {ready ? <Clauses form={form} /> : null}
        <span ref={measured} className={styles.measure} aria-hidden="true">
          {content.forms.map((each) => (
            <span key={formKey(each)} className={styles.candidate}>
              <Sentence form={each} />
            </span>
          ))}
        </span>
      </div>
      {/* motion: Fixed parts */}
      {content.opens ? (
        <button
          ref={press}
          type="button"
          className={styles.press}
          aria-expanded={open}
          aria-controls={listId}
          aria-label={intl.formatMessage(
            { id: "conversation.status.open" },
            { sentence: (content.forms[0] ?? []).map((part) => part.text).join(", ") },
          )}
          onClick={toggle}
        />
      ) : null}
      {/* The list floats over the conversation as glass, rising from the line; the window's body
          draws it, so the line's fading layers never take its blur (ADE motion, "Overlays"). */}
      <Popover
        popover={list}
        opener={press}
        onDismiss={() => setOpen(false)}
        id={listId}
        className={styles.opened}
      >
        <Presence>{named.length === 0 ? null : <AgentList agents={props.agents} />}</Presence>
        <Presence>{background === null ? null : <BackgroundList line={background} />}</Presence>
      </Popover>
    </div>
  );
}

/** One form of the sentence laid out still, for measuring which form fits. */
function Sentence(props: { form: readonly SentencePart[] }) {
  const intl = useIntl();
  return (
    <span className={styles.sentence}>
      {props.form.map((part, at) => (
        <span key={part.key}>
          {/* motion: Fixed parts */}
          {at === 0 ? null : (
            <span className={styles.comma}>
              {intl.formatMessage({ id: "conversation.status.comma" })}
            </span>
          )}
          <ClauseWords kind={part.kind}>{part.text}</ClauseWords>
        </span>
      ))}
    </span>
  );
}

/**
 * Who is on the line, such as "Working: Juno, Orin · Needs you, Yuna", or the pause while no one
 * is; read aloud only when who is on it changes, never at each new activity.
 */
function Announcement(props: { agents: readonly LineAgent[]; pause: LinePause | null }) {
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
  if (entries.length === 0) return props.pause === null ? null : props.pause.full;
  const names = new Intl.ListFormat(intl.locale, { type: "unit", style: "short" }).format(entries);
  return <FormattedMessage id="conversation.working.announce" values={{ names }} />;
}
