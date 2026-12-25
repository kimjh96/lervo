import { FormattedMessage, useIntl } from "react-intl";
import { Button, DisclosureCaret, LineButton, Presence, useResizeSpace } from "@lervo/ui";

import type { Notice, NoticeKind } from "../model/notices";
import styles from "./FooterNotices.module.css";

/**
 * Each kind's short sentence. One that does not fit beside its action is not shortened: the action
 * wraps to a second row (`FooterNotices.module.css`, `.line`).
 */
const sentences: Readonly<Record<Exclude<NoticeKind, "attention">, { id: string }>> = {
  startFailed: { id: "connection.notice.startFailed" },
  hubUnreachable: { id: "connection.notice.hubUnreachable" },
  restartFailed: { id: "connection.notice.restartFailed" },
  updated: { id: "connection.notice.updated" },
  knowledgeEmpty: { id: "connection.notice.knowledgeEmpty" },
  attentionUnread: { id: "connection.notice.attentionUnread" },
  restarting: { id: "connection.notice.restarting" },
  reconnecting: { id: "connection.notice.reconnecting" },
  connecting: { id: "connection.notice.connecting" },
  restarted: { id: "connection.notice.restarted" },
};

/** Each problem's short sentence, by its code; a newer core can name one this version lacks. */
const problems: Readonly<Record<string, { id: string }>> = {
  git_index_lock_stale: { id: "connection.notice.attention.git_index_lock_stale" },
  knowledge_save_kept: { id: "connection.notice.attention.knowledge_save_kept" },
  agent_memory_unattributed: { id: "connection.notice.attention.agent_memory_unattributed" },
  launch_records_set_aside: { id: "connection.notice.attention.launch_records_set_aside" },
  workspace_worktree_foreign: { id: "connection.notice.attention.workspace_worktree_foreign" },
  cli_resident_stale: { id: "connection.notice.attention.cli_resident_stale" },
  session_block_unsupported: { id: "connection.notice.attention.session_block_unsupported" },
  turn_judgments_unreadable: { id: "connection.notice.attention.turn_judgments_unreadable" },
  denial_effects_unaudited: { id: "connection.notice.attention.denial_effects_unaudited" },
  conversation_cleanup_degraded: {
    id: "connection.notice.attention.conversation_cleanup_degraded",
  },
  work_records_unavailable: { id: "connection.notice.attention.work_records_unavailable" },
  work_ledger_fold_unkept: { id: "connection.notice.attention.work_ledger_fold_unkept" },
  knowledge_convergence_owner: { id: "connection.notice.attention.knowledge_convergence_owner" },
};

function sentenceOf(notice: Notice): { id: string } {
  if (notice.kind !== "attention") return sentences[notice.kind];
  return problems[notice.item.code] ?? { id: "connection.notice.attention.other" };
}

type Tone = "failed" | "attention" | "accent" | "waiting" | "quiet";

/**
 * The dot's tone: red for a failure, amber when blocked or stale, accent when there is something
 * to do (ADE design patterns, "One line, one shape").
 */
const tones: Readonly<Record<NoticeKind, Tone>> = {
  startFailed: "failed",
  hubUnreachable: "attention",
  restartFailed: "failed",
  updated: "accent",
  knowledgeEmpty: "attention",
  attention: "attention",
  attentionUnread: "attention",
  restarting: "waiting",
  reconnecting: "waiting",
  connecting: "waiting",
  restarted: "quiet",
};

/**
 * The notice's tone. An update whose Restart stops turns that run now is amber, so the owner
 * picks the moment; it turns back to accent when the last of them ends (pli_b5033c07).
 */
function toneOf(notice: Notice): Tone {
  if (notice.kind === "updated" && notice.stops !== null && notice.stops > 0) return "attention";
  return tones[notice.kind];
}

/** The one action a kind offers, if any; a line without one opens with its caret instead. */
function actionOf(notice: Notice): { id: string } | null {
  if (notice.kind === "startFailed" || notice.kind === "restartFailed")
    return { id: "connection.notice.retry" };
  if (notice.kind === "updated") return { id: "connection.notice.restart" };
  return null;
}

/**
 * One sidebar footer notice (owner-confirmed mockup, 2026-11-30): a status dot, a short sentence,
 * at most "+N", then one small action on the secondary fill or a caret. Pressing the line opens what it leaves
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
  // A line whose action wraps to a second row, or back, opens or closes like a disclosure.
  const line = useResizeSpace<HTMLDivElement>();
  const content = (
    <>
      <span className={styles.dot} data-tone={toneOf(notice)} />
      <span className={styles.text}>
        <FormattedMessage {...sentenceOf(notice)} />
      </span>
      {/* A new count crossfades with the old one in place (ADE motion, "Changing in place"). */}
      <Presence as="span" contentKey={String(more)}>
        {more > 0 ? (
          <span
            className={styles.more}
            aria-label={intl.formatMessage({ id: "connection.notice.moreLabel" }, { count: more })}
          >
            <FormattedMessage id="connection.notice.more" values={{ count: more }} />
          </span>
        ) : null}
      </Presence>
      {/* motion: Fixed parts */}
      {action === null && props.onToggle !== undefined ? (
        <span className={styles.caret}>
          <DisclosureCaret open={open} turn="down-up" />
        </span>
      ) : null}
    </>
  );
  return (
    <div
      ref={line}
      className={styles.line}
      data-pressable={props.onToggle === undefined ? undefined : ""}
    >
      {/* motion: Fixed parts */}
      {props.onToggle === undefined ? (
        <p className={styles.summary}>
          <span className={styles.body}>{content}</span>
        </p>
      ) : (
        <div className={styles.summary}>
          <LineButton
            room="flush"
            width="line"
            ring="outset"
            expanded={open}
            onClick={props.onToggle}
          >
            <span className={styles.body}>{content}</span>
          </LineButton>
        </div>
      )}
      {/* motion: Fixed parts */}
      {action === null ? null : (
        <span className={styles.action}>
          <Button variant="secondary" size="sm" onClick={() => props.onAction(notice)}>
            <FormattedMessage {...action} />
          </Button>
        </span>
      )}
    </div>
  );
}
