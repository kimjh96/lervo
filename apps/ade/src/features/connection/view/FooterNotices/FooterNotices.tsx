import { useEffect, useMemo, useState } from "react";
import { motion } from "@lervo/design-tokens";
import { Presence } from "@lervo/ui";

import { useApplication, useApplicationCommands, useHostReplacement } from "../../../../ports";
import { retryCore } from "../../model/core";
import {
  counts,
  type FooterLine,
  footerLine,
  footerNotices,
  type Notice,
  noticeAction,
  noticeKey,
  waits,
} from "../../model/notices";
import { restartForUpdates } from "../../model/restart";
import { useConnectionStore } from "../../model/store";
import { settleHostUpdate } from "../../model/update";
import styles from "./FooterNotices.module.css";
import { loadNoticeDetails } from "../NoticeDetail/LazyNoticeDetail";
import { NoticeLines } from "../NoticeLines/NoticeLines";

/**
 * The sidebar footer's notices as one line (owner-confirmed mockup, 2026-11-30): the most urgent
 * notice, and "+N" for the others that count. Pressing the line opens every counted notice in the
 * same line shape with its detail, in place. The footer's space opens and its line fades in when
 * a notice arrives, fades out and closes when the last leaves, and crossfades when the top notice
 * changes (ADE motion, "Coming and going", "Changing in place").
 */
export function FooterNotices(props: {
  /** The core reports the current project's Lervo knowledge missing on this host. */
  knowledgeEmpty: boolean;
  /** How many turns run now in every conversation. */
  turns: number;
}) {
  const { knowledgeEmpty, turns } = props;
  const state = useConnectionStore((store) => store.state);
  const update = useConnectionStore((store) => store.update);
  const appUpdate = useConnectionStore((store) => store.appUpdate);
  const coreFailure = useConnectionStore((store) => store.coreFailure);
  const attention = useConnectionStore((store) => store.attention);
  const commands = useApplicationCommands();
  const application = useApplication();
  const replacement = useHostReplacement();
  const line = useAfterWait(
    useMemo(
      () =>
        footerLine(
          footerNotices({
            state,
            update,
            appUpdate,
            knowledgeEmpty,
            coreFailure,
            attention,
            turns,
          }),
        ),
      [state, update, appUpdate, knowledgeEmpty, coreFailure, attention, turns],
    ),
  );
  useSettledRestart(update.kind === "restarted");
  // Which top notice the details were opened for; a new top notice closes them. Presentation
  // state that performs no I/O stays in the view.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const top = line?.top;
  const openable = top !== undefined && counts(top);
  const open = openable && openFor === noticeKey(top);
  // A line that opens loads its details as it shows; a press opens them once they are in.
  useEffect(() => {
    if (openable) void loadNoticeDetails();
  }, [openable]);
  const toggle = openable
    ? () =>
        open ? setOpenFor(null) : void loadNoticeDetails().then(() => setOpenFor(noticeKey(top)))
    : undefined;
  const act = (notice: Notice) => {
    const action = noticeAction(notice);
    if (action === "retryCore") retryCore(commands);
    else if (action === "reconnect") replacement.reconnect();
    else void restartForUpdates(application, replacement);
  };
  // A failure shows at once; any other line stays for its dwell first (ADE motion, rule 2).
  const failing = top?.kind === "startFailed" || top?.kind === "restartFailed";
  return (
    <Presence align="end" contentKey={top === undefined ? "none" : noticeKey(top)} dwell={!failing}>
      {line === null ? null : (
        <div className={styles.footer} role="status">
          <NoticeLines line={line} open={open} onToggle={toggle} onAction={act} />
        </div>
      )}
    </Presence>
  );
}

/**
 * `line`, except that a wait shows only after `motion.duration.wait`, or after
 * `motion.duration.waitLaunch` for the first connection, since most waits end sooner and a line
 * that flashes for a few frames reads as a fault (ADE design patterns, "Waiting"). One wait that
 * becomes another keeps showing.
 */
function useAfterWait(line: FooterLine | null): FooterLine | null {
  const waiting = line !== null && waits(line.top);
  const delay = line?.top.kind === "connecting" ? motion.waitLaunchMs : motion.waitMs;
  const [ready, setReady] = useState(false);
  if (!waiting && ready) setReady(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setReady(true), delay);
    return () => clearTimeout(timer);
  }, [waiting, delay]);
  return waiting && !ready ? null : line;
}

/** Clears "Restarted" once it has stayed `motion.duration.settle`. */
function useSettledRestart(restarted: boolean): void {
  useEffect(() => {
    if (!restarted) return;
    const timer = setTimeout(settleHostUpdate, motion.settleMs);
    return () => clearTimeout(timer);
  }, [restarted]);
}
