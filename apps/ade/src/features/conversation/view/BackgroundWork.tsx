import type { MouseEvent } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { type BackgroundLine, groupedNames } from "../model/background-line";
import type { BackgroundForm } from "../model/working-line";
import styles from "./BackgroundWork.module.css";
import { grouped } from "./messages";

/**
 * The working line's quiet part while work the agents left runs on after their turns (Lervo ADE
 * rooms, "The working line"), with no dot of its own: the line's one dot stands at its start, and
 * the separator and the tertiary words set this part apart. It says who, and how many tasks of
 * each kind, such as "Haru In background: 1 command, 1 subagent", after the turns on the line or
 * alone. Pressing it opens the list above the line, outside the row, which hides what overflows
 * it. The list offers no actions; stopping the work stays the agent's.
 */
export function BackgroundWork(props: {
  line: BackgroundLine;
  afterTurns: boolean;
  /** How much the part says, as the working line's width allows (Mira's stage 0). */
  form: BackgroundForm;
  open: boolean;
  onToggle: (event: MouseEvent<HTMLElement>) => void;
  /** Laid out only to measure, never read or pressed. */
  measuring?: boolean;
}) {
  const label = (
    <>
      <span className={styles.label}>
        {/* New words crossfade with the old in place; a part laid out only to measure shows its
            words at once. */}
        {/* A part is laid out only to measure for its whole life, or never. */}
        {/* motion: Fixed parts */}
        {props.measuring === true ? (
          <BackgroundLabel line={props.line} form={props.form} />
        ) : (
          <Presence as="span" fill contentKey={labelKey(props.line, props.form)}>
            <span className={styles.words}>
              <BackgroundLabel line={props.line} form={props.form} />
            </span>
          </Presence>
        )}
      </span>
      <span className={styles.caret} data-open={props.open ? "true" : undefined} aria-hidden="true">
        <ChevronDownIcon size="sm" />
      </span>
    </>
  );
  return (
    <span className={styles.part}>
      {/* The separator comes and goes with the turns before it, with its space; a part laid out
          only to measure shows it at once. */}
      {props.measuring === true ? (
        props.afterTurns ? (
          <span className={styles.separator} aria-hidden="true">
            <FormattedMessage id="conversation.background.separator" />
          </span>
        ) : null
      ) : (
        <Presence as="span">
          {props.afterTurns ? (
            <span className={styles.separator} aria-hidden="true">
              <FormattedMessage id="conversation.background.separator" />
            </span>
          ) : null}
        </Presence>
      )}
      {/* motion: Fixed parts */}
      {props.measuring === true ? (
        <span className={styles.toggle}>{label}</span>
      ) : (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={props.open}
          onClick={props.onToggle}
        >
          {label}
        </button>
      )}
    </span>
  );
}

/** What the part's words say, which changes only when they do. */
const labelKey = (line: BackgroundLine, form: BackgroundForm): string =>
  [
    form,
    line.agents.map((agent) => agent.name).join(","),
    line.counts.map(({ kind, count }) => `${kind}${count}`).join(","),
  ].join(";");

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
