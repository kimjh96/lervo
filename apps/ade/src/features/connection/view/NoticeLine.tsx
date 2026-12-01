import { type RefObject, useId, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { useResizeSpace } from "../../../ui/space";
import type { Notice, NoticeKind } from "../model/notices";
import styles from "./FooterNotices.module.css";
import { useLineWraps } from "./line-fit";

/**
 * Each kind's short sentence. One that does not fit beside its "+N" and action is never shortened:
 * the action moves to a second row (`useLineWraps`).
 */
const sentences: Readonly<Record<NoticeKind, { id: string }>> = {
  startFailed: { id: "connection.notice.startFailed" },
  hubUnreachable: { id: "connection.notice.hubUnreachable" },
  restartFailed: { id: "connection.notice.restartFailed" },
  updated: { id: "connection.notice.updated" },
  restarting: { id: "connection.notice.restarting" },
  reconnecting: { id: "connection.notice.reconnecting" },
  connecting: { id: "connection.notice.connecting" },
  restarted: { id: "connection.notice.restarted" },
};

/** The dot's tone: amber when blocked or stale, accent when there is something to do. */
const tones: Readonly<Record<NoticeKind, "attention" | "accent" | "waiting" | "quiet">> = {
  startFailed: "attention",
  hubUnreachable: "attention",
  restartFailed: "attention",
  updated: "accent",
  restarting: "waiting",
  reconnecting: "waiting",
  connecting: "waiting",
  restarted: "quiet",
};

/** The one action a kind offers, if any; a line without one opens with its caret instead. */
function actionOf(notice: Notice): { id: string } | null {
  if (notice.kind === "startFailed" || notice.kind === "restartFailed")
    return { id: "connection.notice.retry" };
  if (notice.kind === "updated") return { id: "connection.notice.restart" };
  return null;
}

/**
 * One sidebar footer notice (owner-confirmed mockup, 2026-11-30): a status dot, a short sentence,
 * "+N" right after it, then one small outlined action or a caret. When the sentence and "+N" do
 * not fit beside the action, the action alone moves to a second row, aligned with the sentence,
 * and the line's height opens like a disclosure; "+N" stays after the sentence's last word.
 * Pressing the line opens what it leaves out under it, in place (ADE motion, "Disclosure"); a wait
 * or a passing line has nothing to open. The press target spans the whole line under its content,
 * so the action can move between rows; its name is the sentence and "+N".
 */
export function NoticeLine(props: {
  notice: Notice;
  /** How many other notices the line stands for; 0 shows no "+N". */
  more: number;
  open: boolean;
  /** Opens or closes the footer's details; absent when the line has nothing to open. */
  onToggle?: (() => void) | undefined;
  onAction: (notice: Notice) => void;
}) {
  const intl = useIntl();
  const { notice, more, open } = props;
  const action = actionOf(notice);
  // A DOM ID for the press target's name, not a message ID.
  const textId = `${useId()}-text`;
  // A line whose action moves to a second row, or back, opens or closes like a disclosure.
  const line = useResizeSpace<HTMLDivElement>();
  const dot = useRef<HTMLSpanElement>(null);
  const sentence = useRef<HTMLSpanElement>(null);
  const count = useRef<HTMLSpanElement>(null);
  const control = useRef<HTMLElement>(null);
  const wraps = useLineWraps({ line, dot, sentence, more: count, control });
  const words = <FormattedMessage {...sentences[notice.kind]} />;
  return (
    <div
      ref={line}
      className={styles.line}
      data-pressable={props.onToggle === undefined ? undefined : ""}
      data-wraps={wraps ? "" : undefined}
    >
      {/* motion: Fixed parts */}
      {props.onToggle === undefined ? null : (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-labelledby={textId}
          onClick={props.onToggle}
        />
      )}
      <span className={styles.head}>
        <span ref={dot} className={styles.dot} data-tone={tones[notice.kind]} />
        <span id={textId} className={styles.text}>
          {words}
          <span ref={count} className={styles.count}>
            <Presence as="span">
              {more > 0 ? (
                <span
                  className={styles.more}
                  aria-label={intl.formatMessage(
                    { id: "connection.notice.moreLabel" },
                    { count: more },
                  )}
                >
                  <FormattedMessage id="connection.notice.more" values={{ count: more }} />
                </span>
              ) : null}
            </Presence>
          </span>
        </span>
        <span ref={sentence} className={styles.measure} aria-hidden="true">
          {words}
        </span>
      </span>
      {/* motion: Fixed parts */}
      {action === null ? (
        props.onToggle === undefined ? null : (
          <span ref={control} className={styles.caret} data-open={open ? "" : undefined}>
            <ChevronDownIcon size="sm" />
          </span>
        )
      ) : (
        <button
          ref={control as RefObject<HTMLButtonElement | null>}
          type="button"
          className={styles.action}
          onClick={() => props.onAction(notice)}
        >
          <FormattedMessage {...action} />
        </button>
      )}
    </div>
  );
}
