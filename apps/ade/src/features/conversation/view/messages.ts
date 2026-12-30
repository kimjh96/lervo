import type { ConversationItem } from "@lervo/session-host-contract";
import type { IntlShape, MessageDescriptor } from "react-intl";

import { waitSentence } from "../../workspaces";
import { type Activity, SHOWN_RETRY_WAIT_MS } from "../model/activity";
import type { LinePause, LineWords } from "../model/line-content";
import type { RoomPause } from "../model/room-pause";

/** What the working line says of the lead outside its activities: before, around, and after a turn. */
export type LineMoment = "starting" | "stopping" | "reopening" | "sending" | "checking";

/** The working line's text for each activity, with static IDs the catalog check can see. */
const activityMessages = {
  starting: { id: "conversation.activity.starting" },
  stopping: { id: "conversation.activity.stopping" },
  reopening: { id: "conversation.activity.reopening" },
  sending: { id: "conversation.activity.sending" },
  checking: { id: "conversation.activity.checking" },
  thinking: { id: "conversation.activity.thinking" },
  writing: { id: "conversation.activity.writing" },
  tool: { id: "conversation.tool.running" },
  waiting: { id: "conversation.activity.waiting" },
  compacting: { id: "conversation.activity.compacting" },
  retrying: { id: "conversation.activity.retrying" },
  retryingWait: { id: "conversation.activity.retryingWait" },
  working: { id: "conversation.activity.working" },
} as const satisfies Readonly<Record<string, MessageDescriptor>>;

/**
 * The working line's words for `activity`, or for the moments before and after a turn (Lervo ADE
 * rooms, "The working line"): short, because the agent's name already says whose. A retry names
 * its wait only once it is long enough to read, and never counts it down.
 */
export function activityText(
  intl: Pick<IntlShape, "formatMessage">,
  activity: Activity | { readonly kind: LineMoment },
): string {
  switch (activity.kind) {
    case "tool":
      return intl.formatMessage(activityMessages.tool, { name: activity.name });
    case "retrying": {
      const max = activity.maxAttempts ?? "none";
      const delay = activity.delayMs ?? 0;
      return delay >= SHOWN_RETRY_WAIT_MS
        ? intl.formatMessage(activityMessages.retryingWait, {
            attempt: activity.attempt,
            max,
            seconds: Math.round(delay / 1000),
          })
        : intl.formatMessage(activityMessages.retrying, { attempt: activity.attempt, max });
    }
    default:
      return intl.formatMessage(activityMessages[activity.kind]);
  }
}

/** A tool line's text for each status. */
export const toolMessages: Readonly<
  Record<Extract<ConversationItem, { kind: "tool_activity" }>["tool"]["status"], MessageDescriptor>
> = {
  running: { id: "conversation.tool.running" },
  succeeded: { id: "conversation.tool.succeeded" },
  failed: { id: "conversation.tool.failed" },
};

/**
 * The status line's words in the reader's language (Lervo ADE rooms, "The working line"): names
 * joined as the language joins a list, and each clause's state. `now` says which waits are due.
 */
export function lineWords(
  intl: Pick<IntlShape, "formatMessage" | "formatTime" | "locale">,
  now: number,
): LineWords {
  const join = new Intl.ListFormat(intl.locale, { type: "conjunction", style: "long" });
  return {
    list: (names) => join.format(names),
    more: (count) => intl.formatMessage(statusMessages.more, { count }),
    clause: (names, state) => intl.formatMessage(statusMessages.clause, { names, state }),
    needsYou: (count) => intl.formatMessage(statusMessages.needsYou, { count }),
    needCount: (count) => intl.formatMessage(statusMessages.needCount, { count }),
    working: intl.formatMessage(statusMessages.working),
    workingCount: (count) => intl.formatMessage(statusMessages.workingCount, { count }),
    retrying: intl.formatMessage(statusMessages.retrying),
    waiting: (wait) => waitSentence(intl, wait, now),
    moreWaiting: (count) => intl.formatMessage(statusMessages.moreWaiting, { count }),
    waitingCount: (count) => intl.formatMessage(statusMessages.waitingCount, { count }),
  };
}

/** The status line's words, with static IDs the catalog check can see. */
const statusMessages = {
  more: { id: "conversation.status.more" },
  clause: { id: "conversation.status.clause" },
  needsYou: { id: "conversation.status.needsYou" },
  needCount: { id: "conversation.status.needCount" },
  working: { id: "conversation.status.working" },
  workingCount: { id: "conversation.status.workingCount" },
  retrying: { id: "conversation.status.retrying" },
  moreWaiting: { id: "conversation.status.moreWaiting" },
  waitingCount: { id: "conversation.status.waitingCount" },
} as const satisfies Readonly<Record<string, MessageDescriptor>>;

/**
 * The status line's words for a stopped loop, and the short ones where those do not fit, which
 * keep what the owner can do; a core from before loops names no one to decide.
 */
export function linePause(intl: Pick<IntlShape, "formatMessage">, pause: RoomPause): LinePause {
  return pause.decider === null
    ? {
        full: intl.formatMessage({ id: "conversation.paused" }),
        short: intl.formatMessage({ id: "conversation.pausedShort" }),
      }
    : {
        full: intl.formatMessage({ id: "conversation.pausedLoop" }, { decider: pause.decider }),
        short: intl.formatMessage({ id: "conversation.pausedLoopShort" }),
      };
}
