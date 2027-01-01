import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { questionThreads } from "../../model/question-fates";
import type { RoomView } from "../../model/room";
import { rowOf } from "../../model/row-names";
import { useRoomStore } from "../../model/room-store";
import type { QuestionsView } from "../questions-context";

/**
 * The questions as the rows and the card share them. The card shows the question the owner chose,
 * by its line or its asker's tab, while it waits, and otherwise the first one asked. The choice is kept
 * by the question's row, which stays its own when the session's index moves its items.
 */
export function useQuestionsView(
  room: Pick<RoomView, "lanes" | "copies" | "speakers">,
  reachesEnd: boolean,
  /** Lets in the lines that wait, a question the reader asks to see among them. */
  letIn: (reaches: boolean) => void,
  scrollTo: (itemId: string) => void,
): QuestionsView {
  const { speakers } = room;
  // What became of each question with choices, and which still wait for the person (Lervo ADE
  // sessions, "Questions").
  const threads = useMemo(
    () => questionThreads(room.lanes, reachesEnd, room.copies),
    [room.lanes, room.copies, reachesEnd],
  );
  const { waiting } = threads;
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const [chosen, setChosen] = useState<string | null>(null);
  const [focus, setFocus] = useState<QuestionsView["focus"]>({ seq: 0, to: "options" });
  // `reveal` and `show` each stay one function while the rows and the questions change.
  const latest = useRef({ scrollTo, waiting });
  useLayoutEffect(() => {
    latest.current = { scrollTo, waiting };
  });
  const reveal = useCallback(
    (itemId: string) => {
      flushSync(() => letIn(true));
      latest.current.scrollTo(itemId);
    },
    [letIn],
  );
  const show = useCallback((itemId: string, to: QuestionsView["focus"]["to"]) => {
    const asked = latest.current.waiting.find((question) => question.itemId === itemId);
    setChosen(asked === undefined ? null : rowOf(asked));
    setFocus((last) => ({ seq: last.seq + 1, to }));
  }, []);
  const shown =
    (waiting.find((question) => rowOf(question) === chosen) ?? waiting[0])?.itemId ?? null;
  return useMemo(
    () => ({
      threads,
      askerOf: (itemId: string) => speakers.get(itemId) ?? leadAgentId,
      shown,
      show,
      reveal,
      focus,
    }),
    [threads, speakers, leadAgentId, shown, show, reveal, focus],
  );
}
