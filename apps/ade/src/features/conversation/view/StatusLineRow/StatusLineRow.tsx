import { useId, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { sizes } from "@lervo/design-tokens";
import { LineCover, LineDot, Popover, PopoverScroll, Presence, Text, usePopover } from "@lervo/ui";

import type { BackgroundLine } from "../../model/background-line";
import { formKey, type LineContent } from "../../model/line-content";
import type { LineAgent } from "../../model/working-line";
import { AgentList } from "../AgentList/AgentList";
import { BackgroundList } from "../BackgroundList/BackgroundList";
import { Clauses } from "../Clauses/Clauses";
import { useFittedStage } from "./fitted-stage";
import shared from "../status-sentence.module.css";
import styles from "./StatusLineRow.module.css";
import { StatusSentence } from "../StatusSentence/StatusSentence";

/** The list hangs above the line, within its edges, so it never runs past the line. */
const ABOVE = { side: "above", gap: sizes.space["8"], withinOpener: true } as const;

export function StatusLineRow(props: {
  content: LineContent;
  agents: readonly LineAgent[];
  background: BackgroundLine | null;
}) {
  const { content, background } = props;
  const intl = useIntl();
  const [room, measured, index, , ready] = useFittedStage(
    content.forms.map(formKey).join("||"),
    content.forms.length,
  );
  const form = content.forms[Math.min(index, content.forms.length - 1)] ?? [];
  // The dot takes the tone of the words that show, which the sentence tells as they come in.
  const [tone, setTone] = useState(content.tone);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const line = useRef<HTMLDivElement>(null);
  const press = useRef<HTMLButtonElement>(null);
  const list = usePopover(open, ABOVE);
  // The list closes once the line says no more than it shows, so it never opens again unasked.
  if (open && !content.opens) setOpen(false);
  const named = props.agents.filter((agent) => agent.name !== null);
  // The list hangs from the whole line and rises from it.
  const toggle = () => {
    if (line.current !== null) list.hang(line.current, line.current);
    setOpen((was) => !was);
  };
  return (
    <Text as="div" type="meta" ref={line} className={styles.line}>
      {/* The dot comes and goes with the line alone; the announcement says who is on it. */}
      <span className={styles.who}>
        <LineDot tone={tone} />
      </span>
      <div ref={room} className={styles.room}>
        {/* The sentence renders once its forms are measured, in the same commit, before the first
            frame paints, so its first paint is the form that fits (ADE motion, rule 5). */}
        {/* motion: Fixed parts */}
        {ready ? <Clauses form={form} tone={content.tone} onTone={setTone} /> : null}
        <span ref={measured} className={shared.measure} aria-hidden="true">
          {content.forms.map((each) => (
            <span key={formKey(each)} className={shared.candidate}>
              <StatusSentence form={each} />
            </span>
          ))}
        </span>
      </div>
      {/* motion: Fixed parts */}
      {content.opens ? (
        <LineCover
          ref={press}
          expanded={open}
          controls={listId}
          label={intl.formatMessage(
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
        // While the person reads earlier turns the line fades and goes inert; its list goes with it.
        onAway={() => setOpen(false)}
        id={listId}
        className={styles.opened}
      >
        <PopoverScroll>
          <Presence>{named.length === 0 ? null : <AgentList agents={props.agents} />}</Presence>
          <Presence>{background === null ? null : <BackgroundList line={background} />}</Presence>
        </PopoverScroll>
      </Popover>
    </Text>
  );
}
