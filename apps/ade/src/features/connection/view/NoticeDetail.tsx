import { Children, type ReactNode } from "react";
import { FormattedList, FormattedMessage, FormattedTime } from "react-intl";
import { Presence } from "@lervo/ui";

import { type Notice, noticeKey } from "../model/notices";
import styles from "./FooterNotices.module.css";

/**
 * What a footer notice's line leaves out, in two lines or fewer unless it names a
 * path or a command, aligned with its sentence. Only
 * the notices that count have one; the waits and the passing line say all they mean. A detail that
 * changes while it shows, as an update's when turns start or end, crossfades in place and its space
 * follows (ADE motion, "Changing in place"). Its words keep their top edge under the sentence: the
 * footer is pinned to the sidebar's bottom, so the space that opens or closes moves the footer, not
 * the words within it. It opens with the details, so it does not fade in again on its own.
 */
export function NoticeDetail(props: { notice: Notice }) {
  const { notice } = props;
  return (
    <Presence contentKey={detailKey(notice)} enterOnMount={false}>
      <p className={styles.detail}>{detailOf(notice)}</p>
    </Presence>
  );
}

/** Which sentence the detail says: a new one crossfades with the old. */
function detailKey(notice: Notice): string {
  switch (notice.kind) {
    case "updated":
      if (notice.stops === null) return "keepsWorking";
      return notice.stops === 0 ? "nothingStops" : `turnsStop:${notice.stops}`;
    case "startFailed":
    case "restartFailed":
      return `${notice.kind}:${notice.code}`;
    case "attentionUnread":
      return `${notice.kind}:${notice.codes.join()}`;
    default:
      return noticeKey(notice);
  }
}

type Problem = Extract<Notice, { kind: "attention" }>["item"];

/**
 * A path, a program, or a command in a detail. An option stays whole, so `--apply` never ends one
 * line as "--" and starts the next as "apply"; a long path still breaks where the line ends.
 */
const monospace = (chunks: ReactNode) => (
  <code className={styles.command}>
    {Children.toArray(chunks)
      .join("")
      .split(/( )/u)
      .map((part, index) =>
        part.startsWith("-") ? (
          <span key={index} className={styles.option}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
  </code>
);

/** Each problem's next step, by its code; a code this version lacks names the command that tells. */
const steps: Readonly<Record<string, { id: string }>> = {
  git_index_lock_stale: { id: "connection.notice.attention.git_index_lock_stale.detail" },
  knowledge_save_kept: { id: "connection.notice.attention.knowledge_save_kept.detail" },
  agent_memory_unattributed: { id: "connection.notice.attention.agent_memory_unattributed.detail" },
  launch_records_set_aside: { id: "connection.notice.attention.launch_records_set_aside.detail" },
  workspace_worktree_foreign: {
    id: "connection.notice.attention.workspace_worktree_foreign.detail",
  },
  cli_resident_stale: { id: "connection.notice.attention.cli_resident_stale.detail" },
  session_block_unsupported: { id: "connection.notice.attention.session_block_unsupported.detail" },
  turn_judgments_unreadable: { id: "connection.notice.attention.repair.detail" },
  denial_effects_unaudited: { id: "connection.notice.attention.repair.detail" },
  conversation_cleanup_degraded: {
    id: "connection.notice.attention.conversation_cleanup_degraded.detail",
  },
  work_records_unavailable: { id: "connection.notice.attention.work_records_unavailable.detail" },
  work_ledger_fold_unkept: { id: "connection.notice.attention.work_ledger_fold_unkept.detail" },
  knowledge_convergence_owner: {
    id: "connection.notice.attention.knowledge_convergence_owner.detail",
  },
};

function stepOf({ code, command, reason }: Problem): { id: string } {
  // The core names a command for the record only when a newer Lervo may have written it.
  if (code === "turn_judgments_unreadable" && command !== null)
    return { id: "connection.notice.attention.turn_judgments_unreadable.newer.detail" };
  if (code === "cli_resident_stale" && reason === "knowledge_worker")
    return { id: "connection.notice.attention.cli_resident_stale.terminal.detail" };
  return steps[code] ?? { id: "connection.notice.attention.other.detail" };
}

function detailOf(notice: Notice) {
  switch (notice.kind) {
    case "startFailed":
      return notice.of === "core" ? (
        <FormattedMessage id="connection.notice.startFailed.core" values={{ code: notice.code }} />
      ) : (
        <FormattedMessage
          id="connection.notice.startFailed.detail"
          values={{ code: notice.code }}
        />
      );
    case "hubUnreachable":
      return (
        <FormattedMessage
          id="connection.notice.hubUnreachable.detail"
          values={{
            since: <FormattedTime value={notice.since} hour="numeric" minute="2-digit" />,
          }}
        />
      );
    case "restartFailed":
      return (
        <FormattedMessage
          id="connection.notice.restartFailed.detail"
          values={{ code: notice.code }}
        />
      );
    case "updated":
      if (notice.stops === null)
        return <FormattedMessage id="connection.notice.updated.keepsWorking" />;
      return notice.stops === 0 ? (
        <FormattedMessage id="connection.notice.updated.nothingStops" />
      ) : (
        <FormattedMessage
          id="connection.notice.updated.turnsStop"
          values={{ count: notice.stops }}
        />
      );
    case "knowledgeEmpty":
      return (
        <FormattedMessage
          id="connection.notice.knowledgeEmpty.detail"
          values={{ code: monospace }}
        />
      );
    case "attention":
      return (
        <FormattedMessage
          {...stepOf(notice.item)}
          values={{
            mono: monospace,
            code: notice.item.code,
            path: notice.item.path,
            name: notice.item.name,
            command: notice.item.command,
          }}
        />
      );
    case "attentionUnread":
      return (
        <FormattedMessage
          id="connection.notice.attentionUnread.detail"
          values={{ codes: <FormattedList type="unit" value={notice.codes} /> }}
        />
      );
    default:
      return null;
  }
}
