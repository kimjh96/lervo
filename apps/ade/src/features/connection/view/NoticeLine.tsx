import { FormattedMessage, useIntl } from "react-intl";

import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import type { Notice, NoticeKind } from "../model/notices";
import styles from "./FooterNotices.module.css";

/** Each kind's short sentence: about 18 characters beside an action, 22 without. */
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
 * The kinds whose sentence takes the line's first row alone, with "+N" and the action on a second
 * row. Owner rule `rule_53ad90c706c3bb565c226236` words the start failure "Lervo could not start ·
 * Try again", which does not fit the sidebar's one line; until the owner chooses between it and a
 * shorter sentence, it takes two rows instead of an ellipsis (Mira, 2026-12-01).
 */
const TWO_ROWS: ReadonlySet<NoticeKind> = new Set(["startFailed"]);

/**
 * One sidebar footer notice (owner-confirmed mockup, 2026-11-30): a status dot, a short sentence,
 * at most "+N", then one small outlined action or a caret. Pressing the line opens what it leaves
 * out under it, in place (ADE motion, "Disclosure"); a wait or a passing line has nothing to open.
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
  const twoRows = TWO_ROWS.has(notice.kind);
  const count = (
    <Presence as="span">
      {more > 0 ? (
        <span
          className={styles.more}
          aria-label={intl.formatMessage({ id: "connection.notice.moreLabel" }, { count: more })}
        >
          <FormattedMessage id="connection.notice.more" values={{ count: more }} />
        </span>
      ) : null}
    </Presence>
  );
  const actionButton =
    action === null ? null : (
      <button type="button" className={styles.action} onClick={() => props.onAction(notice)}>
        <FormattedMessage {...action} />
      </button>
    );
  const content = (
    <>
      <span className={styles.dot} data-tone={tones[notice.kind]} />
      <span className={styles.text}>
        <FormattedMessage {...sentences[notice.kind]} />
      </span>
      {/* motion: Fixed parts */}
      {twoRows ? null : count}
      {/* motion: Fixed parts */}
      {action === null && props.onToggle !== undefined ? (
        <span className={styles.caret} data-open={open ? "" : undefined}>
          <ChevronDownIcon size="sm" />
        </span>
      ) : null}
    </>
  );
  return (
    <div
      className={styles.line}
      data-pressable={props.onToggle === undefined ? undefined : ""}
      data-rows={twoRows ? "two" : undefined}
    >
      {/* motion: Fixed parts */}
      {props.onToggle === undefined ? (
        <p className={styles.summary}>{content}</p>
      ) : (
        <button
          type="button"
          className={styles.summary}
          aria-expanded={open}
          onClick={props.onToggle}
        >
          {content}
        </button>
      )}
      {/* motion: Fixed parts */}
      {twoRows ? (
        <span className={styles.second}>
          {count}
          {actionButton}
        </span>
      ) : (
        actionButton
      )}
    </div>
  );
}
