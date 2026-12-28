import { Fragment } from "react";
import { Presence } from "@lervo/ui";

import { type FooterLine, type Notice, noticeKey } from "../../model/notices";
import styles from "./NoticeLines.module.css";
import { NoticeDetail } from "../NoticeDetail/LazyNoticeDetail";
import { NoticeLine } from "../NoticeLine/NoticeLine";

export function NoticeLines(props: {
  line: FooterLine;
  open: boolean;
  onToggle: (() => void) | undefined;
  onAction: (notice: Notice) => void;
}) {
  const { line, open, onToggle, onAction } = props;
  const rest = line.counted.filter((notice) => notice !== line.top);
  return (
    <>
      <NoticeLine
        notice={line.top}
        more={open ? 0 : line.more}
        open={open}
        onToggle={onToggle}
        onAction={onAction}
      />
      {/* Opened details open their space and fade in; closed ones fade out and close it (ADE
          motion, "Disclosure"). */}
      <Presence dwell={false}>
        {open ? (
          <div>
            <NoticeDetail notice={line.top} />
            {rest.map((notice) => (
              <Fragment key={noticeKey(notice)}>
                <div className={styles.separator} />
                <NoticeLine notice={notice} more={0} open onToggle={onToggle} onAction={onAction} />
                <NoticeDetail notice={notice} />
              </Fragment>
            ))}
          </div>
        ) : null}
      </Presence>
    </>
  );
}
