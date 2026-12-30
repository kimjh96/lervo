// What an agent that only waits is waiting for, in words (Lervo ADE agents, "The sidebar"): a time,
// or a merge by a time. A wait ends within a day, so its time needs no date.
import type { SessionWait } from "@lervo/session-host-contract";
import { useEffect, useState } from "react";
import type { IntlShape, MessageDescriptor } from "react-intl";

import { dueAt } from "../model";

/** The longest a timer sleeps before it looks at the clock again, as after the computer slept. */
const LOOK_AGAIN_MS = 60_000;

type Words = Readonly<Record<"time" | "landed" | "due", MessageDescriptor>>;

/** The whole sentence, on the status line and in a row's accessible name. */
const sentences: Words = {
  time: { id: "conversation.status.waitingUntil" },
  landed: { id: "conversation.status.waitingMerge" },
  due: { id: "conversation.wait.due" },
};

/** The words where an agent's role stands in the sidebar, short enough to show the time whole. */
const besideName: Words = {
  time: { id: "agents.wait.until" },
  landed: { id: "agents.wait.merge" },
  due: { id: "conversation.wait.due" },
};

/** The words beside the record's title in the opened list. */
const besideTitle: Words = {
  time: { id: "conversation.wait.until" },
  landed: { id: "conversation.wait.merge" },
  due: { id: "conversation.wait.due" },
};

function worded(words: Words) {
  return (intl: Pick<IntlShape, "formatMessage" | "formatTime">, wait: SessionWait, now: number) =>
    intl.formatMessage(
      now >= dueAt(wait) ? words.due : words[wait.on === "landed" ? "landed" : "time"],
      {
        time: intl.formatTime(wait.until, { hour: "numeric", minute: "2-digit" }),
      },
    );
}

export const waitSentence = worded(sentences);
export const waitWords = { besideName: worded(besideName), besideTitle: worded(besideTitle) };

/** The time now, read again when the next of `waits` falls due, so its words change by then. */
export function useWaitClock(waits: readonly SessionWait[]): number {
  const [now, setNow] = useState(() => Date.now());
  const next = Math.min(...waits.map(dueAt).filter((at) => at > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(0, next - Date.now()), LOOK_AGAIN_MS),
    );
    return () => clearTimeout(timer);
  }, [next, now]);
  return now;
}
