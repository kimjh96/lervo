import type { ConversationItem } from "@lervo/session-host-contract";
import { useLayoutEffect, useState } from "react";

import { useLateLineLog } from "../../../ports";
import { type LineCame, LateLines, type LinesTold } from "../model/late-lines";
import { useRoomStore } from "../model/room-store";
import { rowOf } from "../model/row-names";
import { useConversationStore } from "../model/store";
import type { WaitingLines } from "../model/waiting-lines";

/**
 * Records each line that came late into the conversation, and how many came in all (`LateLines`).
 * It asks `waiting` once a commit has shown what it did, since a render may run without one.
 * `lanes` holds every line, those that wait too.
 */
export function useLateLineRecord(waiting: WaitingLines, lanes: readonly ConversationItem[]): void {
  const log = useLateLineLog();
  const [lines] = useState(() => new LateLines());
  const ofLead = useConversationStore((store) => store.arrived);
  const ofJoined = useRoomStore((store) => store.arrived);
  useLayoutEffect(() => {
    const steps = waiting.steps();
    if (steps.length === 0) return;
    const cameOf = (row: string): LineCame => {
      // From the end, where nearly every new line stands, so what came before it is not read.
      const item = lanes.findLast((held) => rowOf(held) === row);
      if (item === undefined) return { madeAtMs: null, arrived: false, own: false };
      return {
        madeAtMs: item.createdAtMs,
        arrived: ofLead.has(item.itemId) || ofJoined.has(item.itemId),
        own: item.kind === "user_message",
      };
    };
    tell(log, lines.take(steps, cameOf, moment()));
  });
  useLayoutEffect(() => () => tell(log, lines.end(moment())), [log, lines]);
}

const moment = () => ({ now: performance.now(), clockMs: Date.now() });

function tell(log: ReturnType<typeof useLateLineLog>, { late, counted }: LinesTold): void {
  if (late.length > 0 || counted !== null) log.record(late, counted);
}
