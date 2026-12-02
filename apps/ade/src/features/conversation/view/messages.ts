import type { ConversationItem } from "@lervo/session-host-contract";
import type { IntlShape, MessageDescriptor } from "react-intl";

import { type Activity, SHOWN_RETRY_WAIT_MS } from "../model/activity";
import type { LineChip } from "../model/working-line";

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

/** Entries on one line, and past the shown ones how many more (Lervo ADE rooms, "The working line"). */
export function grouped(
  intl: Pick<IntlShape, "formatMessage" | "locale">,
  entries: readonly string[],
  more: number,
): string {
  const shown = new Intl.ListFormat(intl.locale, { type: "unit", style: "short" }).format(entries);
  return more === 0
    ? shown
    : intl.formatMessage({ id: "conversation.working.more" }, { shown, more });
}

/**
 * An activity's state as the working line groups it: the tool's name, "Writing", or "Retrying",
 * and otherwise the activity's own word, such as "Thinking".
 */
export function activityGroup(
  intl: Pick<IntlShape, "formatMessage">,
  activity: Activity | { readonly kind: LineMoment },
): string {
  switch (activity.kind) {
    case "tool":
      return activity.name;
    case "writing":
      return intl.formatMessage({ id: "conversation.activity.writingGroup" });
    case "retrying":
      return intl.formatMessage({ id: "conversation.activity.retryingGroup" });
    default:
      return activityText(intl, activity);
  }
}

/**
 * The chip's accessible name: its visible words, then how many in it wait on the owner, which the
 * amber dot shows, then what pressing it does.
 */
export function chipName(intl: IntlShape, chip: LineChip, more: boolean): string {
  const count = chip.agents.length;
  const shown = more
    ? intl.formatMessage({ id: "conversation.working.chipMore" }, { count })
    : intl.formatMessage({ id: "conversation.working.chipCount" }, { count });
  const needs = chip.agents.filter((agent) => agent.needsYou).length;
  return intl.formatMessage({ id: "conversation.working.open" }, { shown, needs });
}
