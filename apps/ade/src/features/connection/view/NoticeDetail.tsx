import type { ReactNode } from "react";
import { FormattedMessage, FormattedTime } from "react-intl";

import { CORE_FAILED_CODE, type Notice } from "../model/notices";
import styles from "./FooterNotices.module.css";

/**
 * What a footer notice's line leaves out, in two lines or fewer, aligned with its sentence. Only
 * the notices that count have one; the waits and the passing line say all they mean.
 */
export function NoticeDetail(props: { notice: Notice }) {
  const { notice } = props;
  return <p className={styles.detail}>{detailOf(notice)}</p>;
}

function detailOf(notice: Notice) {
  switch (notice.kind) {
    case "startFailed":
      return notice.code === CORE_FAILED_CODE ? (
        <FormattedMessage id="connection.notice.startFailed.core" />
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
          values={{
            code: (chunks: ReactNode) => <code className={styles.command}>{chunks}</code>,
          }}
        />
      );
    default:
      return null;
  }
}
